import { createHash } from "node:crypto";
import type { McidConfig } from "../../config/schema.js";
import { logger } from "../../lib/logger.js";
import { HttpError } from "../../middleware/errorHandler.js";

/**
 * Who holds a set of Discord roles, according to MCID: the GitHub usernames
 * that members holding one of those roles linked to their account. Used for the
 * Dev department (Dev filter) and the alumni (alumni filter).
 */
export interface RoleRoster {
    /** Lowercase GitHub logins. */
    logins: ReadonlySet<string>;
    /** Changes whenever the set changes, so cached responses never go stale. */
    fingerprint: string;
    fetchedAt: number;
}

/** Kept for existing callers: the Dev roster is a role roster. */
export type DevRoster = RoleRoster;

const TIMEOUT_MS = 10_000;
/** After a failed refresh, serve the old list and retry no sooner than this. */
const RETRY_AFTER_FAILURE_MS = 30_000;

const fetchRoster = async (mcid: McidConfig, roleIds: readonly string[]): Promise<RoleRoster> => {
    const query = new URLSearchParams({ provider: "github", roleIds: roleIds.join(",") });

    const response = await fetch(`${mcid.Url}/identities?${query.toString()}`, {
        headers: { "X-API-Key": mcid.ApiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`MCID answered ${response.status}`);

    const body = (await response.json()) as { identities?: Array<{ handle?: unknown }> };
    const logins = new Set<string>();
    for (const identity of body.identities ?? []) {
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

interface RosterCache {
    get: (mcid: McidConfig) => Promise<RoleRoster>;
    invalidate: () => void;
}

/**
 * One cached roster. MCID is asked once per TTL however many people open the
 * page. If MCID is down the last good list keeps being served; with no list at
 * all it fails closed (503) and never falls back to everyone.
 */
const createRosterCache = (
    label: string,
    roleIdsOf: (mcid: McidConfig) => readonly string[],
): RosterCache => {
    let cached: RoleRoster | null = null;
    let lastFailureAt = 0;
    let inFlight: Promise<RoleRoster> | null = null;
    const unavailable = (): HttpError =>
        new HttpError(503, `The ${label} list is unavailable right now.`);

    const get = async (mcid: McidConfig): Promise<RoleRoster> => {
        const ttl = mcid.CacheTtlMs;
        const now = Date.now();

        if (cached !== null && now - cached.fetchedAt < ttl) return cached;
        if (cached === null && now - lastFailureAt < RETRY_AFTER_FAILURE_MS && lastFailureAt > 0) {
            throw unavailable();
        }

        inFlight ??= fetchRoster(mcid, roleIdsOf(mcid))
            .then((roster) => {
                cached = roster;
                lastFailureAt = 0;
                return roster;
            })
            .finally(() => {
                inFlight = null;
            });

        try {
            return await inFlight;
        } catch (error) {
            lastFailureAt = Date.now();
            logger.error(`could not refresh the ${label} roster from MCID`, { err: error });

            if (cached !== null) {
                // Keep the stale list, and wait a little before asking again.
                cached = { ...cached, fetchedAt: Date.now() - ttl + RETRY_AFTER_FAILURE_MS };
                return cached;
            }
            throw unavailable();
        }
    };

    const invalidate = (): void => {
        if (cached !== null) cached = { ...cached, fetchedAt: 0 };
        lastFailureAt = 0;
    };

    return { get, invalidate };
};

const devRoster = createRosterCache("Dev department", (mcid) => mcid.DevRoleIds);
const alumniRoster = createRosterCache("alumni", (mcid) => mcid.AlumniRoleIds);

/** Makes the next read ask MCID again (a member just linked an account). */
export const invalidateDevRoster = (): void => {
    devRoster.invalidate();
    alumniRoster.invalidate();
};

/** The current Dev roster. */
export const getDevRoster = (mcid: McidConfig): Promise<RoleRoster> => devRoster.get(mcid);

/** The current alumni: members holding the Discord role named "Alumni". */
export const getAlumniRoster = (mcid: McidConfig): Promise<RoleRoster> => alumniRoster.get(mcid);
