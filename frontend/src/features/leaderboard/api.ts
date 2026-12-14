import { useQuery } from "@tanstack/react-query";
import { request } from "@/shared/api/client";
import {
    hasSnapshot,
    type ContributorActivity,
    type LeaderboardMeta,
    type LeaderboardResult,
    type LeaderboardSnapshot,
    type Period,
    type Scope,
} from "@/shared/api/types";

export interface LeaderboardParams {
    org: string;
    period: Period;
    scope: Scope;
    limit: number;
    /** Ranked contributors to skip, for server-side pagination. */
    offset: number;
    /** Case-insensitive substring match on contributor logins. */
    q?: string;
    /** Only meaningful for `period: "custom"`. */
    from?: string;
    to?: string;
}

/** 429/5xx must not silently replace a good cached snapshot with an error. */
const shouldRetry = (failureCount: number, error: unknown): boolean => {
    const status =
        error instanceof Error && "status" in error ? (error as { status: number }).status : 0;
    // Network failures (0) and 5xx are worth one retry; 4xx are deterministic.
    if (status === 0 || status >= 500) return failureCount < 1;
    return false;
};

/** A custom range is its own cache entry; fixed periods share one per org. */
const rangeKeyOf = (params: LeaderboardParams): string =>
    params.period === "custom" && params.from !== undefined && params.to !== undefined
        ? `${params.from}_${params.to}`
        : "";

const leaderboardKey = (params: LeaderboardParams): readonly unknown[] => [
    "leaderboard",
    params.org.toLowerCase(),
    params.period,
    params.scope,
    rangeKeyOf(params),
    params.q ?? "",
    params.limit,
    params.offset,
];

const buildQuery = (params: LeaderboardParams): string => {
    const query = new URLSearchParams({
        period: params.period,
        limit: String(params.limit),
        offset: String(params.offset),
    });

    if (params.scope !== "global") query.set("scope", params.scope);
    if (params.q !== undefined && params.q.length > 0) query.set("q", params.q);

    if (params.period === "custom" && params.from !== undefined && params.to !== undefined) {
        query.set("from", params.from);
        query.set("to", params.to);
    }

    return query.toString();
};

/**
 * Snapshot for one org+period — served from Mongo, never from GitHub.
 *
 * A 202 means the server has no snapshot yet, so the query polls until the
 * first refresh (triggered by the page) writes one.
 */
export const useLeaderboard = (params: LeaderboardParams, enabled = true) =>
    useQuery<LeaderboardResult>({
        queryKey: leaderboardKey(params),
        enabled,
        queryFn: () =>
            request<LeaderboardResult>(
                `/leaderboard/${encodeURIComponent(params.org)}?${buildQuery(params)}`,
                { etag: true },
            ),
        retry: shouldRetry,
        staleTime: 15_000,
        refetchInterval: (query) => {
            const data = query.state.data;
            return data !== undefined && !hasSnapshot(data) ? 4_000 : false;
        },
    });

/** The API's `limit` cap: the "Show all" view reads the board in pages this big. */
const MAX_LIMIT = 100;
/** Safety stop for "Show all" (10 000 rows): never loops on a misbehaving server. */
const MAX_FULL_PAGES = 100;

const fetchPage = (params: LeaderboardParams, offset: number): Promise<LeaderboardResult> =>
    request<LeaderboardResult>(
        `/leaderboard/${encodeURIComponent(params.org)}?${buildQuery({ ...params, limit: MAX_LIMIT, offset })}`,
        { etag: true },
    );

/** Pages from different snapshots cannot be joined without repeating or skipping ranks. */
const sameSnapshot = (first: LeaderboardSnapshot, page: LeaderboardSnapshot): boolean =>
    first.generatedAt === page.generatedAt &&
    first.monthFloor?.generatedAt === page.monthFloor?.generatedAt &&
    first.monthFloor?.updatedAt === page.monthFloor?.updatedAt &&
    first.total === page.total &&
    first.boardTotal === page.boardTotal &&
    first.windowFrom === page.windowFrom &&
    first.windowTo === page.windowTo;

/**
 * Every page of the board joined into one result. The pages must come from the
 * same snapshot: if a refresh lands between two requests, the read starts over
 * so ranks never repeat or skip.
 */
const fetchFullBoard = async (params: LeaderboardParams): Promise<LeaderboardResult> => {
    for (let attempt = 0; ; attempt += 1) {
        const first = await fetchPage(params, 0);
        if (!hasSnapshot(first)) return first;

        const pageCount = Math.min(Math.ceil(first.total / MAX_LIMIT), MAX_FULL_PAGES);
        const rest = await Promise.all(
            Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) =>
                fetchPage(params, (index + 1) * MAX_LIMIT),
            ),
        );

        const consistent = rest.every((page) => hasSnapshot(page) && sameSnapshot(first, page));
        if (!consistent) {
            if (attempt < 2) continue;
            throw new Error("The leaderboard changed while loading. Please try again.");
        }

        const entries = [first, ...rest].flatMap((page) => (hasSnapshot(page) ? page.entries : []));
        return { ...first, count: entries.length, entries };
    }
};

/**
 * The whole board at once, for the "Show all" view. Same cache rules and
 * polling as `useLeaderboard`; `limit`/`offset` in `params` are ignored.
 */
export const useFullLeaderboard = (params: LeaderboardParams, enabled = true) =>
    useQuery<LeaderboardResult>({
        queryKey: [...leaderboardKey({ ...params, limit: 0, offset: 0 }), "all"],
        enabled,
        queryFn: () => fetchFullBoard(params),
        retry: shouldRetry,
        staleTime: 15_000,
        refetchInterval: (query) => {
            const data = query.state.data;
            return data !== undefined && !hasSnapshot(data) ? 4_000 : false;
        },
    });

/** Weights and snapshot freshness for the meta panel. */
export const useLeaderboardMeta = (org: string) =>
    useQuery<LeaderboardMeta>({
        queryKey: ["leaderboard-meta", org.toLowerCase()],
        queryFn: () => request<LeaderboardMeta>(`/leaderboard/${encodeURIComponent(org)}/meta`),
        staleTime: 30_000,
        retry: shouldRetry,
    });

export interface ContributorActivityParams {
    org: string;
    login: string;
    period: Period;
    /** Only meaningful for `period: "custom"`. */
    from?: string;
    to?: string;
}

const activityRangeKey = (params: ContributorActivityParams): string =>
    params.period === "custom" && params.from !== undefined && params.to !== undefined
        ? `${params.from}_${params.to}`
        : "";

const buildActivityQuery = (params: ContributorActivityParams): string => {
    const query = new URLSearchParams({ period: params.period });
    if (params.period === "custom" && params.from !== undefined && params.to !== undefined) {
        query.set("from", params.from);
        query.set("to", params.to);
    }
    return query.toString();
};

/**
 * Recent public activity for one contributor in the selected window. Served
 * from MongoDB with the snapshot, so opening a drawer spends no GitHub quota.
 */
export const useContributorActivity = (
    params: ContributorActivityParams,
    enabled = true,
) =>
    useQuery<ContributorActivity>({
        queryKey: [
            "leaderboard-activity",
            params.org.toLowerCase(),
            params.login.toLowerCase(),
            params.period,
            activityRangeKey(params),
        ],
        enabled: enabled && params.login.length > 0,
        queryFn: () =>
            request<ContributorActivity>(
                `/leaderboard/${encodeURIComponent(params.org)}/contributors/${encodeURIComponent(params.login)}/activity?${buildActivityQuery(params)}`,
                { etag: true },
            ),
        staleTime: 60_000,
        retry: shouldRetry,
    });
