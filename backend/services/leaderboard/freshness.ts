import { endOfDayUtc, parseDateKey, startOfMonthUtc, type Period } from "./periods.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** A finished historical range cannot change, so it is never refreshed on reads. */
const CUSTOM_SETTLE_MS = 30 * MINUTE_MS;

/** A collection can run for a while, so window lag needs more slack than age. */
const COLLECTION_GRACE_MS = 30 * MINUTE_MS;

/**
 * How long a snapshot can be served before a non-forced refresh recomputes it.
 * Kept here so every caller (cron, reads, manual refresh) agrees on freshness.
 */
export const FRESHNESS_MS: Readonly<Record<Period, number>> = {
    month: 15 * MINUTE_MS,
    all: 24 * HOUR_MS,
    custom: 24 * HOUR_MS,
};

export interface Target {
    orgLogin: string;
    period: Period;
    rangeKey: string;
}

/** Only the snapshot fields freshness depends on, so this stays pure and testable. */
export interface SnapshotFreshness {
    period?: Period;
    rangeKey: string;
    generatedAt: Date;
    windowFrom: Date;
    windowTo: Date;
}

export type FreshnessState = "missing" | "fresh" | "stale" | "immutable";

export interface FreshnessDecision {
    state: FreshnessState;
    reason:
        | "no-snapshot"
        | "range-key-mismatch"
        | "period-mismatch"
        | "immutable-range"
        | "month-rollover"
        | "age"
        | "window-lag"
        | "within-ttl";
    ageMs: number | null;
    windowLagMs: number | null;
}

const decision = (
    state: FreshnessState,
    reason: FreshnessDecision["reason"],
    ageMs: number | null = null,
    windowLagMs: number | null = null,
): FreshnessDecision => ({ state, reason, ageMs, windowLagMs });

/**
 * True only for a complete site custom range whose end date is far enough in
 * the past to be final. Internal `tz:` report keys and truncated or legacy
 * snapshots are excluded so a partial range cannot be frozen forever.
 */
const isSettledCustomRange = (
    rangeKey: string,
    windowFrom: Date,
    windowTo: Date,
    now: Date,
): boolean => {
    if (rangeKey.startsWith("tz:")) return false;

    const separator = rangeKey.lastIndexOf("_");
    if (separator <= 0) return false;

    const from = parseDateKey(rangeKey.slice(0, separator));
    const to = parseDateKey(rangeKey.slice(separator + 1));
    if (from === null || to === null) return false;

    const end = endOfDayUtc(to);
    if (windowFrom.getTime() !== from.getTime() || windowTo.getTime() !== end.getTime()) {
        return false;
    }

    return now.getTime() > end.getTime() + CUSTOM_SETTLE_MS;
};

/**
 * Classifies a cached snapshot for a target at a given instant.
 *
 * This is intentionally pure: no I/O, no clock reads, no config. It checks the
 * TTL, the end of the covered window, the month anchor, and whether a custom
 * range is final. `generatedAt` is the collection completion time, while
 * `windowTo` is the instant data was collected up to, so the two can differ. A
 * replayed `now` earlier than either timestamp yields a negative age and is
 * treated as fresh, which keeps historical report replays from recollecting.
 */
export const classify = (
    snapshot: SnapshotFreshness | null,
    target: Target,
    now: Date,
): FreshnessDecision => {
    if (snapshot === null) return decision("missing", "no-snapshot");
    if (snapshot.rangeKey !== target.rangeKey) {
        return decision("stale", "range-key-mismatch");
    }
    if (snapshot.period !== undefined && snapshot.period !== target.period) {
        return decision("stale", "period-mismatch");
    }

    const ageMs = now.getTime() - snapshot.generatedAt.getTime();
    const windowLagMs = now.getTime() - snapshot.windowTo.getTime();

    if (
        target.period === "custom" &&
        isSettledCustomRange(target.rangeKey, snapshot.windowFrom, snapshot.windowTo, now)
    ) {
        return decision("immutable", "immutable-range", ageMs, windowLagMs);
    }

    if (
        target.period === "month" &&
        snapshot.windowFrom.getTime() !== startOfMonthUtc(now).getTime()
    ) {
        return decision("stale", "month-rollover", ageMs, windowLagMs);
    }

    const ttl = FRESHNESS_MS[target.period];
    if (ageMs >= ttl) return decision("stale", "age", ageMs, windowLagMs);
    if (windowLagMs >= ttl + COLLECTION_GRACE_MS) {
        return decision("stale", "window-lag", ageMs, windowLagMs);
    }

    return decision("fresh", "within-ttl", ageMs, windowLagMs);
};
