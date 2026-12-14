import { config } from "../../config/config.js";
import {
    replaceContributorActivity,
    type ContributorActivityInput,
} from "../../models/contributorActivity.js";
import {
    findSnapshot,
    upsertSnapshot,
    type LeaderboardSnapshotAttrs,
    type SnapshotInput,
} from "../../models/leaderboardSnapshot.js";
import { logger } from "../../lib/logger.js";
import { aggregate } from "./aggregator.js";
import { collectContributions, type CollectorClient } from "./collector.js";
import { classify, type Target } from "./freshness.js";
import { rangeKeyFor, type CustomRange, type Period } from "./periods.js";
import type {
    CollectResult,
    LeaderboardBaseline,
    SnapshotContributor,
    SyncResult,
} from "./types.js";

const BASELINE_MS = 24 * 60 * 60_000;

type CollectFn = (
    orgLogin: string,
    period: Period,
    now: Date,
    customRange?: CustomRange,
    client?: CollectorClient,
    extraRepos?: readonly string[],
) => Promise<CollectResult>;

/**
 * `LEADERBOARD_EXTRA_REPOS` is written as `org=owner/repo`. Only entries that
 * belong to the requested organization are passed to the collector.
 */
const extraReposFor = (orgLogin: string): string[] => {
    const target = orgLogin.toLowerCase();
    const repos: string[] = [];

    for (const entry of config.Leaderboard.ExtraRepos) {
        const separator = entry.indexOf("=");
        if (separator <= 0) continue;

        const org = entry.slice(0, separator).trim().toLowerCase();
        const repo = entry.slice(separator + 1).trim();
        if (org === target && repo.length > 0) repos.push(repo);
    }

    return repos;
};

type FindFn = (
    orgLogin: string,
    period: Period,
    rangeKey: string,
) => Promise<LeaderboardSnapshotAttrs | null>;

interface SyncOptions {
    /** Injection points for tests; production uses the real collector and store. */
    collect?: CollectFn;
    save?: (snapshot: SnapshotInput) => Promise<void>;
    saveActivity?: (activity: ContributorActivityInput) => Promise<void>;
    find?: FindFn;
    now?: Date;
    /** Bypass the freshness window for an explicit refresh caller. */
    force?: boolean;
    customRange?: CustomRange;
    /**
     * Stores a custom range under this key instead of its UTC dates. For ranges
     * that do not start and end on UTC days (a day in another timezone), so they
     * never collide with a range the site asks for.
     */
    rangeKey?: string;
}

// One run per target at a time. Forced runs live in their own map: a forced
// caller must never be downgraded onto a non-forced run, but a non-forced caller
// is happy to wait for an already running forced refresh.
const inFlight = new Map<string, Promise<SyncResult>>();
const forcedInFlight = new Map<string, Promise<SyncResult>>();

const keyFor = (target: Target): string =>
    `${target.orgLogin.toLowerCase()}:${target.period}:${target.rangeKey}`;

/** Ranks keyed by contributor id, the identity `aggregate` merges by. */
const ranksOf = (contributors: readonly SnapshotContributor[]): Record<string, number> =>
    Object.fromEntries(contributors.map((entry) => [entry.key, entry.rank]));

const toResult = (snapshot: LeaderboardSnapshotAttrs, skipped: boolean): SyncResult => ({
    orgLogin: snapshot.orgLogin,
    period: snapshot.period,
    rangeKey: snapshot.rangeKey,
    generatedAt: snapshot.generatedAt,
    windowFrom: snapshot.windowFrom,
    windowTo: snapshot.windowTo,
    entryCount: snapshot.contributors.length,
    warnings: snapshot.warnings,
    skipped,
});

const runSync = async (
    orgLogin: string,
    period: Period,
    options: SyncOptions,
): Promise<SyncResult> => {
    const now = options.now ?? new Date();
    const rangeKey = options.rangeKey ?? rangeKeyFor(period, options.customRange);
    const find = options.find ?? findSnapshot;
    const target: Target = { orgLogin: orgLogin.toLowerCase(), period, rangeKey };
    const force = options.force === true;

    // The stored doc is needed even for a forced refresh: it holds the ranks
    // used to rotate the baseline.
    const existing = await find(orgLogin, period, rangeKey);

    // A forced caller always collects. Everyone else serves a fresh or final
    // snapshot from Mongo, or waits for a forced run that is already under way.
    if (!force) {
        const freshness = classify(existing, target, now);
        if (
            existing !== null &&
            (freshness.state === "fresh" || freshness.state === "immutable")
        ) {
            logger.debug("leaderboard cache hit", {
                orgLogin: target.orgLogin,
                period,
                rangeKey,
                reason: freshness.reason,
                ageMs: freshness.ageMs,
                windowLagMs: freshness.windowLagMs,
            });
            return toResult(existing, true);
        }
    }

    const collect = options.collect ?? collectContributions;
    const save = options.save ?? upsertSnapshot;
    const saveActivity = options.saveActivity ?? replaceContributorActivity;

    const { contributors, activity, warnings, window, orgCreatedAt } = await collect(
        orgLogin,
        period,
        now,
        options.customRange,
        undefined,
        extraReposFor(orgLogin),
    );
    const entries = aggregate(contributors, config.Score);
    const currentRanks = ranksOf(entries);

    // `now` bounds the collected data. This timestamp is taken when collection
    // finishes, just before the Mongo write, so freshness is measured from the
    // end of the expensive part rather than its start.
    const completedAt = new Date();

    // Custom ranges have no stable day-to-day comparison, and Dev ranks come
    // from the MCID roster at read time, so neither gets a baseline.
    let baseline: LeaderboardBaseline | undefined;
    let deltaRanks: Record<string, number> | undefined;
    if (period !== "custom") {
        const previous = existing?.baseline;
        if (previous === undefined) {
            // No usable baseline yet: start the window here, show no movement.
            baseline = { capturedAt: completedAt, ranks: currentRanks };
        } else if (completedAt.getTime() - previous.capturedAt.getTime() >= BASELINE_MS) {
            // Expired: rotate to the ranks of the pre-refresh doc and measure
            // movement against this newly stored baseline.
            baseline = {
                capturedAt: completedAt,
                ranks: ranksOf(existing!.contributors),
            };
            deltaRanks = baseline.ranks;
        } else {
            baseline = previous;
            deltaRanks = previous.ranks;
        }
    }

    const snapshot: SnapshotInput = {
        orgLogin: orgLogin.toLowerCase(),
        period,
        rangeKey,
        orgCreatedAt,
        windowFrom: window.from,
        windowTo: window.to,
        generatedAt: completedAt,
        contributors: entries.map((entry) => {
            const previousRank = deltaRanks?.[entry.key];
            return {
                key: entry.key,
                login: entry.login,
                avatarUrl: entry.avatarUrl,
                commits: entry.commits,
                pullRequests: entry.pullRequests,
                reviews: entry.reviews,
                issues: entry.issues,
                score: entry.score,
                rank: entry.rank,
                ...(deltaRanks !== undefined
                    ? { rankChange: previousRank === undefined ? null : previousRank - entry.rank }
                    : {}),
            };
        }),
        baseline,
        warnings,
    };

    await save(snapshot);

    // Activity details are supplementary: the board must still refresh when
    // this write fails. The endpoint reports `available: false` until the next
    // successful run, so a reader never sees another window's events.
    try {
        await saveActivity({
            orgLogin: target.orgLogin,
            period,
            rangeKey,
            generatedAt: completedAt,
            windowFrom: window.from,
            windowTo: window.to,
            contributors: entries.map((entry) => ({
                login: entry.login,
                events: activity.get(entry.login.toLowerCase()) ?? [],
            })),
        });
    } catch (error) {
        logger.warn("could not store contributor activity", {
            orgLogin: target.orgLogin,
            period,
            rangeKey,
            error: error instanceof Error ? error.message : String(error),
        });
    }

    logger.debug("leaderboard snapshot written", {
        orgLogin: target.orgLogin,
        period,
        rangeKey,
        force,
        skipped: false,
        durationMs: completedAt.getTime() - now.getTime(),
        entryCount: entries.length,
    });

    return toResult(snapshot, false);
};

export const syncLeaderboard = async (
    orgLogin: string,
    period: Period,
    options: SyncOptions = {},
): Promise<SyncResult> => {
    const key = keyFor({
        orgLogin: orgLogin.toLowerCase(),
        period,
        rangeKey: options.rangeKey ?? rangeKeyFor(period, options.customRange),
    });

    // An explicit refresh gets its own run. Ordinary callers may join a forced
    // run because its result is at least as fresh as they need.
    const force = options.force === true;
    const map = force ? forcedInFlight : inFlight;
    if (!force) {
        const forced = forcedInFlight.get(key);
        if (forced !== undefined) return forced;
    }

    const existing = map.get(key);
    if (existing !== undefined) return existing;

    const task = runSync(orgLogin, period, options).finally(() => {
        map.delete(key);
    });

    map.set(key, task);
    return task;
};
