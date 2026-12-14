import type { Request, Response } from "express";
import { ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { config } from "../config/config.js";
import { HttpError } from "../middleware/errorHandler.js";
import { createCallerBudget } from "../lib/callerBudget.js";
import { toHeaderValue } from "../lib/headerValue.js";
import { logger } from "../lib/logger.js";
import { findContributorActivity } from "../models/contributorActivity.js";
import {
    findSnapshot,
    findSnapshotSummaries,
    type LeaderboardSnapshotAttrs,
} from "../models/leaderboardSnapshot.js";
import { GitHubError } from "../services/github/errors.js";
import {
    MAX_CUSTOM_DAYS,
    PERIODS,
    endOfDayUtc,
    parseDateKey,
    type CustomRange,
    type Period,
} from "../services/leaderboard/periods.js";
import { requestRefresh } from "../services/leaderboard/backgroundRefresh.js";
import { buildDevBoard, withDevRankChanges } from "../services/leaderboard/devBoard.js";
import { withMonthFloor } from "../services/leaderboard/monthFloor.js";
import { getDevRoster } from "../services/roster/devRoster.js";
import { syncLeaderboard } from "../services/leaderboard/sync.js";
import type { SyncResult } from "../services/leaderboard/types.js";

/** GitHub logins: alphanumerics and single inner hyphens, max 39 chars. */
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Opening a custom range nobody collected yet starts a full GitHub collection,
 * and reads are public. Each IP can only start a few of those per window.
 */
const newCustomRanges = createCallerBudget(
    config.RateLimit.CustomRangeMax,
    config.RateLimit.CustomRangeWindowMs,
);

const orgParams = z.object({
    org: z
        .string()
        .trim()
        .min(1, "org is required")
        .max(39, "org must be at most 39 characters")
        .regex(GITHUB_LOGIN_PATTERN, "org must be a valid GitHub organization login"),
});

const contributorParams = orgParams.extend({
    login: z
        .string()
        .trim()
        .min(1, "login is required")
        .max(39, "login must be at most 39 characters")
        .regex(GITHUB_LOGIN_PATTERN, "login must be a valid GitHub login"),
});

/**
 * Every read can start a GitHub collection, so only the configured orgs are
 * served: otherwise anyone could spend the quota (and fill Mongo) on any org.
 * An empty LEADERBOARD_ORGS keeps the old behavior and serves every org.
 */
const requireTrackedOrg = (org: string): string => {
    const tracked = config.Leaderboard.Orgs;
    if (tracked.length > 0 && !tracked.some((entry) => entry.toLowerCase() === org.toLowerCase())) {
        throw new HttpError(404, "This organization is not tracked by this leaderboard");
    }
    return org;
};

const parseOrg = (params: unknown): string => requireTrackedOrg(orgParams.parse(params).org);

const dateKey = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date in YYYY-MM-DD format");

const listQuery = z.object({
    period: z.enum(PERIODS).default("month"),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    // `global` is everyone who contributed; `dev` is the Dev department only.
    scope: z.enum(["global", "dev"]).default("global"),
    // GitHub logins are at most 39 characters; empty means "no filter".
    q: z.string().trim().max(39).optional(),
    from: dateKey.optional(),
    to: dateKey.optional(),
});

const refreshQuery = z.object({
    // Omitting it refreshes the scheduled periods (month + all).
    period: z.enum(PERIODS).optional(),
    from: dateKey.optional(),
    to: dateKey.optional(),
    force: z.enum(["0", "1"]).default("0"),
});

const activityQuery = z.object({
    period: z.enum(PERIODS).default("month"),
    from: dateKey.optional(),
    to: dateKey.optional(),
});

interface ParsedRange {
    rangeKey: string;
    customRange?: CustomRange;
}

/**
 * Validates a custom range and normalizes it to UTC day boundaries. Fixed
 * periods ignore any `from`/`to` that happen to be in the URL.
 */
const parseRange = (
    period: Period,
    from: string | undefined,
    to: string | undefined,
    now: Date = new Date(),
): ParsedRange => {
    if (period !== "custom") return { rangeKey: "" };

    if (from === undefined || to === undefined) {
        throw new HttpError(400, "period=custom requires both from and to (YYYY-MM-DD)");
    }

    const fromDate = parseDateKey(from);
    const toDate = parseDateKey(to);
    if (fromDate === null || toDate === null) {
        throw new HttpError(400, "from and to must be valid dates in YYYY-MM-DD format");
    }

    if (fromDate.getTime() > toDate.getTime()) {
        throw new HttpError(400, "from must be on or before to");
    }

    if (toDate.getTime() > now.getTime()) {
        throw new HttpError(400, "to must not be in the future");
    }

    const days = Math.floor((toDate.getTime() - fromDate.getTime()) / DAY_MS) + 1;
    if (days > MAX_CUSTOM_DAYS) {
        throw new HttpError(400, `custom range must be at most ${MAX_CUSTOM_DAYS} days`);
    }

    return {
        rangeKey: `${from}_${to}`,
        customRange: { from: fromDate, to: endOfDayUtc(toDate) },
    };
};

/** 403 is only "rate limited" when the quota is actually exhausted. */
const isRateLimited = (error: GitHubError): boolean =>
    error.status === 429 ||
    (error.status === 403 && (error.rateLimit?.remaining === 0 || /rate limit/i.test(error.message)));

/** Strips the client's prefix so only GitHub's own explanation is forwarded. */
const upstreamDetail = (error: GitHubError): string =>
    error.message
        .replace(/^GitHub GraphQL error:\s*/i, "")
        .replace(/^GitHub API error \d+:\s*/i, "")
        .trim();

const withDetail = (prefix: string, error: GitHubError): string => {
    const detail = upstreamDetail(error);
    return detail.length > 0 ? `${prefix}: ${detail}` : prefix;
};

/**
 * GitHub problems are upstream problems, so they surface as 4xx/502/503 and
 * never as a 500 from our side. The response is already committed as an error
 * by the time this returns, hence the `res` parameter for Retry-After.
 */
const toHttpError = (error: GitHubError, res: Response): HttpError => {
    if (error.status === 404) return new HttpError(404, "Organization not found on GitHub");

    if (isRateLimited(error)) {
        const reset = error.rateLimit?.resetAt;
        if (reset instanceof Date) {
            const seconds = Math.max(1, Math.ceil((reset.getTime() - Date.now()) / 1000));
            res.setHeader("Retry-After", String(seconds));
        }
        return new HttpError(503, "GitHub rate limit reached, try again later");
    }

    if (error.status === 401) {
        return new HttpError(502, "GitHub rejected the server token (invalid or expired)");
    }

    if (error.status === 403 || error.type === "FORBIDDEN" || error.type === "INSUFFICIENT_SCOPES") {
        return new HttpError(502, withDetail("GitHub denied access", error));
    }

    return new HttpError(502, withDetail("GitHub request failed", error));
};

export const getLeaderboard = async (req: Request, res: Response): Promise<void> => {
    const org = parseOrg(req.params);
    const { period, limit, offset, from, to, scope, q } = listQuery.parse(req.query);
    const { rangeKey, customRange } = parseRange(period, from, to);
    // Matching is case-insensitive; ranks and totals below are computed after
    // filtering so a found contributor keeps their real position on the board.
    const query = q?.toLowerCase() ?? "";

    const snapshot = await findSnapshot(org, period, rangeKey);

    // Readers always get what is stored; refreshing happens in the background.
    // Only a custom range with nothing stored is charged to the caller: stored
    // ranges are served as before, and polling a run under way costs nothing.
    let retryAfterMs = 0;
    const chargeCaller = (): boolean => {
        // Same key as the refresh limiter: an IPv6 visitor is their /56, so
        // changing address inside it does not give a new budget.
        const decision = newCustomRanges.tryConsume(ipKeyGenerator(req.ip ?? "unknown"));
        if (!decision.allowed) retryAfterMs = decision.retryAfterMs;
        return decision.allowed;
    };
    const refresh = requestRefresh(
        org,
        period,
        customRange,
        period === "custom" && snapshot === null ? chargeCaller : undefined,
    );

    if (snapshot === null) {
        if (refresh === "denied") {
            res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
            throw new HttpError(429, "Too many new custom ranges, please try again later");
        }

        // Not a failure: the schedule simply has not produced this yet.
        res.status(202).json({
            org: org.toLowerCase(),
            period,
            rangeKey,
            message: "No snapshot yet, it is being built",
        });
        return;
    }

    // All-time is collected about once a day, this month every 15 minutes. The
    // month snapshot is a lower bound for all-time, so it is applied here, from
    // Mongo, instead of collecting all-time more often.
    let month: LeaderboardSnapshotAttrs | null = null;
    if (period === "all") {
        try {
            month = await findSnapshot(org, "month", "");
        } catch (error) {
            // The floor is an enhancement: serve the stored board without it.
            logger.warn("could not read the month snapshot for the all-time floor", {
                org,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    const board = withMonthFloor(snapshot, month, config.Score);

    // Global is everyone who contributed. Dev keeps only the Dev department, and
    // that is decided here, on the server: the filtered entries, totals and ranks
    // are all computed before anything is sent.
    let contributors = board.contributors;
    let audience = "all";
    if (scope === "dev") {
        if (config.Mcid === undefined) {
            throw new HttpError(503, "The Dev department filter is not set up on this server.");
        }
        const roster = await getDevRoster(config.Mcid);
        audience = roster.fingerprint;
        // Every Dev member is listed, including those with no activity in the window.
        // Dev ranks and their movement are derived from the roster at read time,
        // before `q` and pagination so filtering never changes anyone's badge.
        contributors = withDevRankChanges(
            buildDevBoard(contributors, roster.logins),
            snapshot.baseline?.ranks,
        );
    }

    // Kept so the UI can still show the real board size while displaying matches.
    const boardTotal = contributors.length;
    if (query.length > 0) {
        contributors = contributors.filter((contributor) =>
            contributor.login.toLowerCase().includes(query),
        );
    }

    const entries = contributors.slice(offset, offset + limit);
    // Varies with the data, the audience, the projection, the range and the
    // search, so a stale list is never cached. `updatedAt` covers writes that
    // keep `generatedAt` (a member merged in by memberSync shifts ranks). The
    // all-time board also depends on the month snapshot it was raised with.
    const versionOf = (doc: { updatedAt?: Date; generatedAt: Date }): number =>
        doc.updatedAt?.getTime() ?? doc.generatedAt.getTime();
    // Only a raised board depends on the month snapshot; otherwise a month
    // refresh must not bust the cache.
    const monthVersion =
        board.monthFloor !== undefined && month !== null ? `.${versionOf(month)}` : "";
    const version = `${versionOf(snapshot)}${monthVersion}`;
    const etag = `W/"${version}-${scope}-${audience}-${contributors.length}-${limit}-${offset}-${rangeKey}-${query}"`;

    res.set("ETag", toHeaderValue(etag));
    if (req.fresh) {
        res.status(304).end();
        return;
    }

    res.status(200).json({
        org: snapshot.orgLogin,
        period: snapshot.period,
        rangeKey: snapshot.rangeKey,
        generatedAt: snapshot.generatedAt,
        windowFrom: snapshot.windowFrom,
        windowTo: snapshot.windowTo,
        ...(board.monthFloor !== undefined ? { monthFloor: board.monthFloor } : {}),
        scope,
        boardTotal,
        total: contributors.length,
        count: entries.length,
        entries,
    });
};

/**
 * Recent public activity for one contributor, from MongoDB only. The event set
 * is written with the snapshot, so a missing or older set means "not collected
 * yet" rather than an error: the board keeps working while the next refresh
 * fills it in.
 *
 * `all` falls back to the month document because the all-time board is raised
 * with month rows at read time; those people have no all-time activity doc.
 */
export const getContributorActivity = async (req: Request, res: Response): Promise<void> => {
    const { org, login } = contributorParams.parse(req.params);
    const trackedOrg = requireTrackedOrg(org);
    const { period, from, to } = activityQuery.parse(req.query);
    const { rangeKey } = parseRange(period, from, to);

    // The board itself is the permission to read activity: no snapshot means
    // the org/period was never collected, and an unknown login is not a member.
    const requestedSnapshot = await findSnapshot(trackedOrg, period, rangeKey);
    if (requestedSnapshot === null) {
        throw new HttpError(404, "No leaderboard snapshot exists for this period yet");
    }

    let sourcePeriod: Period = period;
    let sourceRangeKey = rangeKey;
    let sourceSnapshot = requestedSnapshot;
    let stored = await findContributorActivity(trackedOrg, sourcePeriod, sourceRangeKey, login);

    // The all-time board is raised with month rows at read time, and its own
    // activity can be older than the snapshot if one write failed. Whenever the
    // all-time document cannot describe the current window, prefer the newer
    // month document; its events are still inside the all-time window.
    let fallbackSnapshot: LeaderboardSnapshotAttrs | null = null;
    if (
        period === "all" &&
        (stored === null ||
            stored.generatedAt.getTime() < requestedSnapshot.generatedAt.getTime())
    ) {
        fallbackSnapshot = await findSnapshot(trackedOrg, "month", "");
        if (fallbackSnapshot !== null) {
            const monthActivity = await findContributorActivity(trackedOrg, "month", "", login);
            if (
                monthActivity !== null &&
                monthActivity.generatedAt.getTime() >= fallbackSnapshot.generatedAt.getTime()
            ) {
                sourcePeriod = "month";
                sourceRangeKey = "";
                sourceSnapshot = fallbackSnapshot;
                stored = monthActivity;
            }
        }
    }

    // The month snapshot also decides membership while the all-time board is
    // still pre-feature: a month-only person is raised onto it at read time
    // even though they have no activity document yet.
    const membershipSnapshots = [requestedSnapshot, sourceSnapshot];
    if (fallbackSnapshot !== null) membershipSnapshots.push(fallbackSnapshot);

    const isOnBoard =
        membershipSnapshots.some((snapshot) =>
            snapshot.contributors.some(
                (contributor) => contributor.login.toLowerCase() === login.toLowerCase(),
            ),
        ) ||
        // Activity documents exist only for final board entries, even when the
        // person currently has no events.
        stored !== null;

    if (!isOnBoard) {
        throw new HttpError(404, "This contributor is not on the leaderboard");
    }

    // A stored set from an older snapshot must not show events from a previous
    // window. The snapshot's completion time is the version both share.
    const available =
        stored !== null &&
        stored.generatedAt.getTime() >= sourceSnapshot.generatedAt.getTime();

    const responsePeriod = available && stored !== null ? stored.period : period;
    const responseRangeKey = available && stored !== null ? stored.rangeKey : rangeKey;

    if (!available || stored === null) {
        res.status(200).json({
            org: trackedOrg.toLowerCase(),
            login: login.toLowerCase(),
            period: responsePeriod,
            rangeKey: responseRangeKey,
            available: false,
            events: [],
        });
        return;
    }

    const etag = `W/"activity-${stored.generatedAt.getTime()}-${stored.login}-${stored.period}-${stored.rangeKey}"`;
    res.set("ETag", toHeaderValue(etag));
    if (req.fresh) {
        res.status(304).end();
        return;
    }

    res.status(200).json({
        org: trackedOrg.toLowerCase(),
        login: stored.login,
        period: stored.period,
        rangeKey: stored.rangeKey,
        available: true,
        generatedAt: stored.generatedAt,
        windowFrom: stored.windowFrom,
        windowTo: stored.windowTo,
        events: stored.events,
    });
};

export const getLeaderboardMeta = async (req: Request, res: Response): Promise<void> => {
    const org = parseOrg(req.params);

    const snapshots = await findSnapshotSummaries(org);
    const orgCreatedAt = snapshots[0]?.orgCreatedAt ?? null;

    res.status(200).json({
        org: org.toLowerCase(),
        orgCreatedAt,
        scoreWeights: config.Score,
        snapshots,
    });
};

export const refreshLeaderboard = async (req: Request, res: Response): Promise<void> => {
    const org = parseOrg(req.params);
    const { period, from, to, force } = refreshQuery.parse(req.query);

    const targets: readonly Period[] = period === undefined ? ["month", "all"] : [period];
    const results: SyncResult[] = [];

    try {
        // Sequential on purpose: each run already batches its own GitHub calls.
        for (const target of targets) {
            const { customRange } = parseRange(target, from, to);
            results.push(await syncLeaderboard(org, target, { force: force === "1", customRange }));
        }
    } catch (error) {
        if (error instanceof GitHubError) throw toHttpError(error, res);
        throw error;
    }

    // Counts would describe the whole organization, which is not public.
    res.status(200).json({
        org: org.toLowerCase(),
        results: results.map(({ entryCount: _entryCount, ...result }) => result),
    });
};
