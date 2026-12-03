import type { SnapshotContributor } from "./types.js";

/** GitHub serves any account's avatar at `/<login>.png`, so inactive members need no lookup. */
const avatarFor = (login: string): string => `https://github.com/${login}.png?size=96`;

/** Key namespace for roster-only rows; no GitHub node ID can start with this. */
const ROSTER_KEY_PREFIX = "roster:";

/**
 * The Dev department board: every roster member, active or not.
 *
 * A snapshot only holds people who did something in its window (the aggregator drops
 * zero-activity accounts so the global board stays readable). For the Dev department the
 * whole point is to see who did nothing, so roster members missing from the snapshot are
 * added with zero everything and ranked after everyone who contributed, in login order
 * (the same tie-break the aggregator uses). Ranks run 1..n over the full list.
 *
 * Pure: the same snapshot and roster always give the same board.
 */
export const buildDevBoard = (
    contributors: readonly SnapshotContributor[],
    rosterLogins: ReadonlySet<string>,
): SnapshotContributor[] => {
    const active = contributors.filter((contributor) =>
        rosterLogins.has(contributor.login.toLowerCase()),
    );
    const seen = new Set(active.map((contributor) => contributor.login.toLowerCase()));

    const inactive: SnapshotContributor[] = [...rosterLogins]
        .filter((login) => !seen.has(login))
        .sort()
        .map((login) => ({
            // Not a GitHub node ID (we never looked this account up); only needs to be unique.
            key: `${ROSTER_KEY_PREFIX}${login}`,
            login,
            avatarUrl: avatarFor(login),
            commits: 0,
            pullRequests: 0,
            reviews: 0,
            issues: 0,
            score: 0,
            rank: 0,
        }));

    return [...active, ...inactive].map((contributor, index) => ({
        ...contributor,
        rank: index + 1,
    }));
};

/**
 * Movement for the Dev board, measured against the snapshot's global baseline.
 * Only baseline members who are still on this Dev board count: their global
 * ranks are re-numbered 1..n so the delta is Dev-vs-Dev, not global. Active
 * members missing from the baseline are new; roster-only rows (no activity in
 * this window) get no badge. With no baseline every row omits `rankChange`,
 * as on the global board.
 *
 * Pure: the inputs are never mutated, and the stored global movement is never
 * carried over. Call this on the full board, before `q` and pagination.
 */
export const withDevRankChanges = (
    entries: readonly SnapshotContributor[],
    baselineRanks: Record<string, number> | undefined,
): SnapshotContributor[] => {
    const withoutGlobalChange = entries.map(({ rankChange: _rankChange, ...entry }) => entry);
    if (baselineRanks === undefined) return withoutGlobalChange;

    const currentKeys = new Set(entries.map((entry) => entry.key));
    const baselineDevKeys = Object.entries(baselineRanks)
        .filter(([key]) => currentKeys.has(key))
        .sort(([keyA, rankA], [keyB, rankB]) => rankA - rankB || keyA.localeCompare(keyB));
    const baselineDevRanks = new Map(baselineDevKeys.map(([key], index) => [key, index + 1]));

    return withoutGlobalChange.map((entry) => {
        // A roster-only row was added because it did nothing this window; it is
        // not a newcomer, so it must not show "new".
        if (entry.key.startsWith(ROSTER_KEY_PREFIX)) return entry;

        const baselineDevRank = baselineDevRanks.get(entry.key);
        return {
            ...entry,
            rankChange: baselineDevRank === undefined ? null : baselineDevRank - entry.rank,
        };
    });
};
