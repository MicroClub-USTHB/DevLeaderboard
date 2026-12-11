import type { LeaderboardSnapshotAttrs } from "../../models/leaderboardSnapshot.js";
import { aggregate } from "./aggregator.js";
import { withBaselineRankChanges } from "./memberSync.js";
import type { RawContributor, ScoreWeights, SnapshotContributor } from "./types.js";

type Board = Pick<
    LeaderboardSnapshotAttrs,
    "windowFrom" | "windowTo" | "generatedAt" | "contributors" | "baseline"
>;

/** Which month snapshot raised the all-time board, so the client can say so. */
export interface MonthFloor {
    generatedAt: Date;
    windowTo: Date;
}

export interface FlooredBoard {
    contributors: SnapshotContributor[];
    /** Present only when at least one row was raised or added. */
    monthFloor?: MonthFloor;
}

const METRICS = ["commits", "pullRequests", "reviews", "issues"] as const;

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

    let raised = false;
    for (const recent of month.contributors) {
        const row = raw.get(recent.key);
        if (row === undefined) {
            const { key, login, avatarUrl, commits, pullRequests, reviews, issues } = recent;
            raw.set(key, { key, login, avatarUrl, commits, pullRequests, reviews, issues });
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
        contributors: withBaselineRankChanges(entries, all.baseline?.ranks).map((entry) => ({
            ...stored.get(entry.key),
            ...entry,
        })),
        monthFloor: { generatedAt: month.generatedAt, windowTo: month.windowTo },
    };
};
