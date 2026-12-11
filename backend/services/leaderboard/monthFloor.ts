import type { LeaderboardSnapshotAttrs } from "../../models/leaderboardSnapshot.js";
import { aggregate, isBotLogin } from "./aggregator.js";
import { withBaselineRankChanges } from "./memberSync.js";
import type { RawContributor, ScoreWeights, SnapshotContributor } from "./types.js";

type Board = Pick<
    LeaderboardSnapshotAttrs,
    "windowFrom" | "windowTo" | "generatedAt" | "updatedAt" | "contributors" | "baseline"
>;

/** Which month snapshot raised the all-time board, so the client can say so. */
export interface MonthFloor {
    generatedAt: Date;
    windowTo: Date;
    /** Last write to the month document: moves even when `generatedAt` does not. */
    updatedAt: Date;
}

export interface FlooredBoard {
    contributors: SnapshotContributor[];
    /** Present only when at least one row was raised or added. */
    monthFloor?: MonthFloor;
}

const METRICS = ["commits", "pullRequests", "reviews", "issues"] as const;

/** A row `aggregate` would keep: an identified person, not automation, with some activity. */
const isCounted = (row: RawContributor): boolean =>
    row.key.length > 0 &&
    row.login.length > 0 &&
    !isBotLogin(row.login) &&
    row.commits + row.pullRequests + row.reviews + row.issues > 0;

/**
 * The all-time board, never below this month's board.
 *
 * All-time is collected about once a day and this month every 15 minutes, so
 * the month snapshot can hold activity the all-time one has not seen yet.
 * Everything in the month window is also inside the all-time window, so a
 * month count is a safe lower bound for the all-time count of the same person.
 * Each metric is raised to that bound, people missing from all-time are added,
 * and scores, ranks and movement are worked out again with the usual helpers.
 *
 * Nothing is ever lowered and nothing is invented: every number shown was
 * counted by one of the two full collections. Pure, and no GitHub call.
 */
export const withMonthFloor = (
    all: Board,
    month: Board | null,
    weights: ScoreWeights,
): FlooredBoard => {
    // A month window that starts before the all-time one is not a subset of it.
    if (month === null || month.windowFrom.getTime() < all.windowFrom.getTime()) {
        return { contributors: all.contributors };
    }

    const stored = new Map(all.contributors.map((entry) => [entry.key, entry]));
    const raw = new Map<string, RawContributor>(
        all.contributors.map(({ key, login, avatarUrl, commits, pullRequests, reviews, issues }) => [
            key,
            { key, login, avatarUrl, commits, pullRequests, reviews, issues },
        ]),
    );
    // The collector itself merges by login, because a REST read and a GraphQL
    // read do not agree on a key for every contributor. So the same person can
    // carry different keys in the two snapshots. A login shared by two rows is
    // ambiguous and is never guessed.
    const byLogin = new Map<string, RawContributor | null>();
    for (const row of raw.values()) {
        const login = row.login.toLowerCase();
        byLogin.set(login, byLogin.has(login) ? null : row);
    }

    let raised = false;
    for (const recent of month.contributors) {
        const login = recent.login.toLowerCase();
        let row = raw.get(recent.key);
        if (row === undefined) {
            const sameLogin = byLogin.get(login);
            if (sameLogin !== undefined && sameLogin !== null) row = sameLogin;
        }
        if (row === undefined) {
            // aggregate() would drop it, so the board would not change.
            if (!isCounted(recent)) continue;
            const added: RawContributor = {
                key: recent.key,
                login: recent.login,
                avatarUrl: recent.avatarUrl,
                commits: recent.commits,
                pullRequests: recent.pullRequests,
                reviews: recent.reviews,
                issues: recent.issues,
            };
            raw.set(added.key, added);
            if (!byLogin.has(login)) byLogin.set(login, added);
            raised = true;
            continue;
        }
        for (const metric of METRICS) {
            if (recent[metric] > row[metric]) {
                row[metric] = recent[metric];
                raised = true;
            }
        }
    }

    // The usual case: all-time already covers the month, serve it untouched.
    if (!raised) return { contributors: all.contributors };

    const entries = aggregate([...raw.values()], weights);
    return {
        // Stored rows keep any extra field they carry; only the numbers change.
        contributors: withBaselineRankChanges(entries, all.baseline?.ranks).map((entry) => {
            const merged = { ...stored.get(entry.key), ...entry };
            // Movement is recomputed above, so a stored badge is never carried over.
            if (entry.rankChange === undefined) delete merged.rankChange;
            return merged;
        }),
        monthFloor: {
            generatedAt: month.generatedAt,
            windowTo: month.windowTo,
            updatedAt: month.updatedAt ?? month.generatedAt,
        },
    };
};
