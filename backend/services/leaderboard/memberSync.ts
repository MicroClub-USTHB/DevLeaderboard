import { config } from "../../config/config.js";
import { logger } from "../../lib/logger.js";
import { findSnapshot, upsertSnapshot } from "../../models/leaderboardSnapshot.js";
import { aggregate, isBotLogin } from "./aggregator.js";
import { collectMember } from "./collector.js";
import type { Period } from "./periods.js";
import type { LeaderboardEntry, RawContributor, SnapshotContributor } from "./types.js";

/** Only the fixed periods are kept up to date this way; custom ranges are built on demand. */
const PERIODS: readonly Period[] = ["month", "all"];

const APPROXIMATE_NOTE =
    "Members who linked their GitHub after the last full refresh are counted from their contribution graph only and may be a little lower until the next refresh.";

const inFlight = new Map<string, Promise<void>>();

export const withBaselineRankChanges = (
    entries: readonly LeaderboardEntry[],
    baselineRanks: Record<string, number> | undefined,
): SnapshotContributor[] =>
    entries.map((entry) => {
        const previousRank = baselineRanks?.[entry.key];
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
            ...(baselineRanks !== undefined
                ? { rankChange: previousRank === undefined ? null : previousRank - entry.rank }
                : {}),
        };
    });

/**
 * Adds a just-linked member to a stored board and marks their row `approximate`,
 * because their counts do not come from the repository scan. Rows marked by an
 * earlier link keep the mark. Returns null when there is nothing to add.
 */
export const withLinkedMember = (
    contributors: readonly SnapshotContributor[],
    member: RawContributor,
    baselineRanks: Record<string, number> | undefined,
): SnapshotContributor[] | null => {
    const existing: RawContributor[] = contributors.map((entry) => ({
        key: entry.key,
        login: entry.login,
        avatarUrl: entry.avatarUrl,
        commits: entry.commits,
        pullRequests: entry.pullRequests,
        reviews: entry.reviews,
        issues: entry.issues,
    }));
    const entries = aggregate([...existing, member], config.Score);

    // aggregate() drops people with no activity; then there is nothing to add.
    if (entries.length === contributors.length) return null;

    const approximate = new Set([
        member.key,
        ...contributors.filter((entry) => entry.approximate === true).map((entry) => entry.key),
    ]);
    return withBaselineRankChanges(entries, baselineRanks).map((entry) =>
        approximate.has(entry.key) ? { ...entry, approximate: true } : entry,
    );
};

const addToOrg = async (orgLogin: string, login: string): Promise<void> => {
    for (const period of PERIODS) {
        const snapshot = await findSnapshot(orgLogin, period, "");
        // Nothing stored yet: the first full build will include this person anyway.
        if (snapshot === null) continue;
        if (snapshot.contributors.some((entry) => entry.login.toLowerCase() === login)) continue;

        const member = await collectMember(orgLogin, login, {
            from: snapshot.windowFrom,
            to: snapshot.windowTo,
        });
        if (member === null) continue;

        const contributors = withLinkedMember(snapshot.contributors, member, snapshot.baseline?.ranks);
        if (contributors === null) continue;

        await upsertSnapshot({
            orgLogin: snapshot.orgLogin,
            period: snapshot.period,
            rangeKey: snapshot.rangeKey,
            orgCreatedAt: snapshot.orgCreatedAt,
            windowFrom: snapshot.windowFrom,
            windowTo: snapshot.windowTo,
            // Unchanged on purpose: it still describes when the full scan ran.
            generatedAt: snapshot.generatedAt,
            contributors,
            warnings: snapshot.warnings.includes(APPROXIMATE_NOTE)
                ? snapshot.warnings
                : [...snapshot.warnings, APPROXIMATE_NOTE],
        });
        logger.info("added a linked member to the stored snapshot", { org: orgLogin, period, login });
    }
};

/**
 * A member just verified their GitHub account. If the stored snapshots do not include them
 * yet, fetch only their own activity and merge it in, marked as approximate until the next
 * full refresh. Never starts a full collection, and never throws (a failure only means they
 * appear after the next scheduled refresh).
 */
export const addMemberToSnapshots = (username: string): Promise<void> => {
    const login = username.trim().toLowerCase();
    if (login.length === 0 || isBotLogin(login)) return Promise.resolve();

    const running = inFlight.get(login);
    if (running !== undefined) return running;

    const task = (async () => {
        for (const orgLogin of config.Leaderboard.Orgs) {
            try {
                await addToOrg(orgLogin, login);
            } catch (error) {
                logger.error("could not add a linked member to the snapshot", { org: orgLogin, login, err: error });
            }
        }
    })().finally(() => {
        inFlight.delete(login);
    });

    inFlight.set(login, task);
    return task;
};
