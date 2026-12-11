/** The result of asking for one unit of a caller's budget. */
export type BudgetDecision = { allowed: true } | { allowed: false; retryAfterMs: number };

export interface CallerBudget {
    /** Spends one unit for this caller, or says how long to wait. */
    tryConsume(caller: string): BudgetDecision;
}

interface Bucket {
    used: number;
    resetAt: number;
}

/** Past this many callers, expired buckets are dropped before adding a new one. */
const PRUNE_ABOVE = 10_000;

/**
 * A fixed-window budget per caller, kept in memory.
 *
 * It is for work that is expensive to start, where counting requests would be
 * wrong: the caller decides when a unit is spent. `now` is injectable so the
 * window can be tested without waiting.
 */
export const createCallerBudget = (
    limit: number,
    windowMs: number,
    now: () => number = Date.now,
): CallerBudget => {
    const buckets = new Map<string, Bucket>();

    const prune = (at: number): void => {
        for (const [caller, bucket] of buckets) {
            if (bucket.resetAt <= at) buckets.delete(caller);
        }
    };

    return {
        tryConsume(caller) {
            const at = now();
            const bucket = buckets.get(caller);

            if (bucket === undefined || bucket.resetAt <= at) {
                if (buckets.size >= PRUNE_ABOVE) prune(at);
                buckets.set(caller, { used: 1, resetAt: at + windowMs });
                return { allowed: true };
            }

            if (bucket.used >= limit) {
                return { allowed: false, retryAfterMs: bucket.resetAt - at };
            }

            bucket.used += 1;
            return { allowed: true };
        },
    };
};
