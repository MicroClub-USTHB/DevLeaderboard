import { logger } from "../../lib/logger.js";
import { GitHubError } from "../github/errors.js";
import type { CustomRange, Period } from "./periods.js";
import { rangeKeyFor } from "./periods.js";
import { syncLeaderboard } from "./sync.js";

/** After a failed run, leave the target alone for this long (protects quota). */
const FAILURE_COOLDOWN_MS = 5 * 60_000;
/** A rate-limit failure waits for GitHub's reset instead, but never longer than this. */
const MAX_RATE_LIMIT_COOLDOWN_MS = 60 * 60_000;
/** Upper bound on simultaneous GitHub collections started from reads. */
const MAX_CONCURRENT = 2;
/** Custom ranges get fewer slots, so month and all-time are never locked out. */
const MAX_CONCURRENT_CUSTOM = 1;

/** Epoch ms until which a failed target is left alone. */
const retryAfter = new Map<string, number>();
const running = new Set<string>();
let runningCustom = 0;

/**
 * What happened to a refresh request: a run was `started`, one is already
 * `running` for this target, it has to wait (`waiting`: no free slot, or a
 * cooldown after a failure), or the caller's `mayStart` check `denied` it.
 */
export type RefreshRequest = "started" | "running" | "waiting" | "denied";

/** Rate limited: retry when the quota is back. Anything else: the flat cooldown. */
const cooldownFor = (error: unknown): number => {
    if (error instanceof GitHubError) {
        const resetAt = error.rateLimit?.resetAt;
        const limited = error.status === 429 || (error.status === 403 && error.rateLimit?.remaining === 0);
        if (limited && resetAt instanceof Date) {
            const wait = resetAt.getTime() - Date.now() + 5_000;
            return Math.min(Math.max(wait, FAILURE_COOLDOWN_MS), MAX_RATE_LIMIT_COOLDOWN_MS);
        }
    }
    return FAILURE_COOLDOWN_MS;
};

/**
 * Keeps snapshots current without ever blocking a read.
 *
 * Called on every leaderboard read. `syncLeaderboard` already skips work while
 * the stored snapshot is fresh, so this is cheap when nothing is due. When a
 * snapshot is missing or stale, one background run is started; readers keep
 * getting the stored data (or a 202) until it lands. Runs are deduplicated,
 * capped, and paused after a failure so a broken token or an exhausted quota
 * cannot be hammered by page loads.
 *
 * `mayStart` is asked only when a new run is about to start, so a caller can
 * charge for new runs without charging for polls of one that is under way.
 */
export const requestRefresh = (
    orgLogin: string,
    period: Period,
    customRange?: CustomRange,
    mayStart: () => boolean = () => true,
): RefreshRequest => {
    const key = `${orgLogin.toLowerCase()}:${period}:${rangeKeyFor(period, customRange)}`;
    const isCustom = period === "custom";

    if (running.has(key)) return "running";
    if (running.size >= MAX_CONCURRENT) return "waiting";
    if (isCustom && runningCustom >= MAX_CONCURRENT_CUSTOM) return "waiting";

    const blockedUntil = retryAfter.get(key);
    if (blockedUntil !== undefined && Date.now() < blockedUntil) return "waiting";

    if (!mayStart()) return "denied";

    running.add(key);
    if (isCustom) runningCustom += 1;
    void syncLeaderboard(orgLogin, period, { customRange })
        .then(() => {
            retryAfter.delete(key);
        })
        .catch((error: unknown) => {
            retryAfter.set(key, Date.now() + cooldownFor(error));
            logger.error("background refresh failed", { key, err: error });
        })
        .finally(() => {
            running.delete(key);
            if (isCustom) runningCustom -= 1;
        });

    return "started";
};
