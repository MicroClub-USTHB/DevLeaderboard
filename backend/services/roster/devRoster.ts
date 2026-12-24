import { createHash } from "node:crypto";
import type { McidConfig } from "../../config/schema.js";
import { logger } from "../../lib/logger.js";
import { HttpError } from "../../middleware/errorHandler.js";

/**
 * Who is in the Dev department, according to MCID: the GitHub usernames that
 * members holding a Dev role linked to their account and proved they own.
 */
export interface DevRoster {
    /** Lowercase GitHub logins. */
    logins: ReadonlySet<string>;
    /** Changes whenever the set changes, so cached responses never go stale. */
    fingerprint: string;
    fetchedAt: number;
}

const TIMEOUT_MS = 10_000;
/** After a failed refresh, serve the old list and retry no sooner than this. */
const RETRY_AFTER_FAILURE_MS = 30_000;
/** Bounds the retry loop so repeated invalidations can never spin forever. */
const MAX_ATTEMPTS = 3;

let cached: DevRoster | null = null;
let lastFailureAt = 0;
let inFlight: Promise<DevRoster> | null = null;
/** Incremented on every invalidation; fetches from an older epoch are discarded. */
let generation = 0;
/** Epoch the cached list was fetched in, so a pre-link list is never served as current. */
let cachedGeneration = 0;

const fetchRoster = async (mcid: McidConfig): Promise<DevRoster> => {
    const { Url, ApiKey, DevRoleIds } = mcid;
    const query = new URLSearchParams({ provider: "github", roleIds: DevRoleIds.join(",") });

    const response = await fetch(`${Url}/identities?${query.toString()}`, {
        headers: { "X-API-Key": ApiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`MCID answered ${response.status}`);

    const body = (await response.json()) as {
        identities?: Array<{ handle?: unknown; verified?: unknown }>;
    };
    const logins = new Set<string>();
    for (const identity of body.identities ?? []) {
        // A typed username proves nothing (it may be someone else's): only a link made
        // through a GitHub sign-in counts.
        if (identity.verified !== true) continue;
        if (typeof identity.handle === "string" && identity.handle.length > 0) {
            logins.add(identity.handle.toLowerCase());
        }
    }

    const fingerprint = createHash("sha1")
        .update([...logins].sort().join(","))
        .digest("hex")
        .slice(0, 12);
    return { logins, fingerprint, fetchedAt: Date.now() };
};

/** Makes the next read ask MCID again (a member just linked an account). */
export const invalidateDevRoster = (): void => {
    generation += 1;
    if (cached !== null) cached = { ...cached, fetchedAt: 0 };
    lastFailureAt = 0;
    // A fetch already in the air predates the link; its result is no longer usable.
    inFlight = null;
};

/**
 * The current Dev roster. Cached, so MCID is asked once per TTL however many
 * people open the page. If MCID is down the last good list keeps being served;
 * with no list at all it fails closed (503) and never falls back to everyone.
 */
export const getDevRoster = async (mcid: McidConfig): Promise<DevRoster> => {
    const ttl = mcid.CacheTtlMs;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const now = Date.now();

        if (cached !== null && now - cached.fetchedAt < ttl) return cached;
        if (cached === null && now - lastFailureAt < RETRY_AFTER_FAILURE_MS && lastFailureAt > 0) {
            throw new HttpError(503, "The Dev department list is unavailable right now.");
        }

        const startedGeneration = generation;
        let task = inFlight;
        if (task === null) {
            const fetchGeneration = generation;
            const created = fetchRoster(mcid)
                .then((roster) => {
                    // An invalidation landed while MCID was answering: this list
                    // predates the link, so never cache it as the current one.
                    if (generation === fetchGeneration) {
                        cached = roster;
                        cachedGeneration = generation;
                        lastFailureAt = 0;
                    }
                    return roster;
                })
                .finally(() => {
                    // Invalidation may have replaced this task with a newer one.
                    if (inFlight === created) inFlight = null;
                });
            inFlight = created;
            task = created;
        }

        let roster: DevRoster;
        try {
            roster = await task;
        } catch (error) {
            logger.error("could not refresh the dev roster from MCID", { err: error });

            if (generation !== startedGeneration && attempt < MAX_ATTEMPTS - 1) {
                // This failure predates the link, so its cooldown must not stop
                // the fresh attempt below from asking MCID again.
                continue;
            }

            lastFailureAt = Date.now();
            if (cached !== null && cachedGeneration === generation) {
                // Keep the stale list, and wait a little before asking again.
                cached = { ...cached, fetchedAt: Date.now() - ttl + RETRY_AFTER_FAILURE_MS };
                return cached;
            }
            // A failed refresh after a link must not revive the pre-link list.
            throw new HttpError(503, "The Dev department list is unavailable right now.");
        }

        // Invalidated mid-flight: the answer came from before the link, so ask again.
        if (generation === startedGeneration) return roster;
    }

    // Only reachable after repeated invalidations; fail closed instead of
    // returning a roster known to be from an older generation.
    throw new HttpError(503, "The Dev department list is unavailable right now.");
};
