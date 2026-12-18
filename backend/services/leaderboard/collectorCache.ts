/**
 * GitHub data the collector keeps between refreshes so it is not downloaded
 * again while it cannot have changed (#69). Only raw GitHub data is stored,
 * never counts: every refresh still rebuilds the board from scratch, it just
 * reads stored data where GitHub's own "has this changed?" signal says it may.
 */

/**
 * - `pullCommits`: a merged PR's commits, versioned by its merge commit SHA.
 *   They are frozen once the PR is merged.
 * - `pullReviews`: all of a PR's reviews, versioned by the PR's `updated_at`,
 *   which every new review moves.
 * - `branchCommits`: a branch's commits since the window start, versioned by
 *   the branch's head SHA, which every new commit or force-push moves.
 * - `contributions`: one user's GraphQL contribution counts for a finished
 *   chunk of the all-time window, whose dates are fixed.
 *
 * Every version also starts with the version of the stored shape, so a change
 * to what the collector stores makes older entries miss instead of being misread.
 */
export type CacheKind = "pullCommits" | "pullReviews" | "branchCommits" | "contributions";

export interface CollectorCache {
    /** What was stored under `key`, if it was stored for the same `version`. */
    get: <T>(kind: CacheKind, key: string, version: string) => Promise<T | undefined>;
    /** Stores `value` under `key`, replacing whatever was there. */
    set: <T>(kind: CacheKind, key: string, version: string, value: T) => Promise<void>;
}

/** Stores nothing: every read goes to GitHub. The collector's default. */
export const noCache: CollectorCache = {
    get: async () => undefined,
    set: async () => undefined,
};

/** Keeps entries for the life of the process. For tests and the measure script. */
export const createMemoryCache = (): CollectorCache => {
    const entries = new Map<string, { version: string; value: unknown }>();
    const id = (kind: CacheKind, key: string): string => `${kind}\u0000${key}`;

    return {
        get: async <T>(kind: CacheKind, key: string, version: string): Promise<T | undefined> => {
            const entry = entries.get(id(kind, key));
            return entry !== undefined && entry.version === version ? (entry.value as T) : undefined;
        },
        set: async <T>(kind: CacheKind, key: string, version: string, value: T): Promise<void> => {
            entries.set(id(kind, key), { version, value: structuredClone(value) });
        },
    };
};
