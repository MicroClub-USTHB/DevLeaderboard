import type { ActivityEvent, ActivityType } from "./types.js";

/**
 * How many events of each type are kept per contributor. The drawer shows the
 * latest activity; keeping all of an all-time scan would grow without bound and
 * bury the newest work. Per type keeps commits from crowding out a rare issue.
 */
export const MAX_ACTIVITY_PER_TYPE = 10;

export interface ActivityCollector {
    /**
     * Records one event. `dedupeKey` identifies the same act seen twice (a
     * commit reachable from several branches, a PR visited from two scan
     * passes). Events outside the caller's window are the caller's concern.
     */
    record(login: string, dedupeKey: string, event: ActivityEvent): void;
    /** Sorted newest first, keyed by lowercased login. */
    finish(): Map<string, ActivityEvent[]>;
}

/**
 * Bounded, deduplicated, ordered event store. Pure in-memory state so the
 * collector can record from concurrent repository scans without Mongo writes
 * per event.
 */
export const createActivityCollector = (): ActivityCollector => {
    const seen = new Set<string>();
    const byLogin = new Map<string, ActivityEvent[]>();

    const replaceOldest = (events: ActivityEvent[], type: ActivityType, event: ActivityEvent): boolean => {
        let oldestIndex = -1;
        let oldestTime = Number.POSITIVE_INFINITY;

        for (let index = 0; index < events.length; index += 1) {
            const candidate = events[index];
            if (candidate.type !== type) continue;
            const time = candidate.occurredAt.getTime();
            if (time < oldestTime) {
                oldestTime = time;
                oldestIndex = index;
            }
        }

        if (oldestIndex < 0 || event.occurredAt.getTime() <= oldestTime) return false;
        events.splice(oldestIndex, 1);
        return true;
    };

    return {
        record(login, dedupeKey, event) {
            if (seen.has(dedupeKey)) return;
            seen.add(dedupeKey);

            const key = login.toLowerCase();
            const events = byLogin.get(key) ?? [];
            const ofType = events.filter((candidate) => candidate.type === event.type);

            if (ofType.length >= MAX_ACTIVITY_PER_TYPE && !replaceOldest(events, event.type, event)) {
                return;
            }

            events.push(event);
            byLogin.set(key, events);
        },

        finish() {
            for (const [login, events] of byLogin) {
                events.sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime());
                byLogin.set(login, events);
            }
            return byLogin;
        },
    };
};
