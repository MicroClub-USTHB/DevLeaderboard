import { config } from "../../config/config.js";
import { findSnapshot } from "../../models/leaderboardSnapshot.js";
import { getDevRoster } from "../roster/devRoster.js";
import { buildDevBoard } from "./devBoard.js";
import {
    formatDateKey,
    rangeKeyFor,
    startOfMonthUtc,
    type CustomRange,
} from "./periods.js";
import { syncLeaderboard } from "./sync.js";
import type { SnapshotContributor } from "./types.js";

/** Last month's winner is shown from the 1st to this day of the month, in UTC. */
export const LAST_SHOWN_DAY = 5;

export interface DeveloperOfTheMonth {
    login: string;
    avatarUrl: string;
    score: number;
    /** First and last day of the month that was won, as `YYYY-MM-DD`. */
    from: string;
    to: string;
}

export const isShownOn = (now: Date): boolean => now.getUTCDate() <= LAST_SHOWN_DAY;

/** The whole calendar month before `now`, as the custom range the site would ask for. */
export const lastMonthRange = (now: Date): CustomRange => {
    const to = new Date(startOfMonthUtc(now).getTime() - 1);
    return { from: startOfMonthUtc(to), to };
};

/** False for a copy made before the month was over, when someone opened that range early. */
const reachesEndOf = (range: CustomRange, snapshot: { windowTo: Date }): boolean =>
    snapshot.windowTo.getTime() === range.to.getTime();

interface ReadDeps {
    find?: typeof findSnapshot;
    /** Lowercase GitHub logins of the Dev department. */
    getLogins: () => Promise<ReadonlySet<string>>;
}

/**
 * First of the Dev board for last month, or null when there is nothing to show:
 * past the display days, the month not collected to its end yet, or nobody
 * active. Reads what is stored, never GitHub. It is worked out from the same
 * snapshot as last month's Dev ranking, so the two always agree.
 */
export const findDeveloperOfTheMonth = async (
    orgLogin: string,
    now: Date,
    { find = findSnapshot, getLogins }: ReadDeps,
): Promise<DeveloperOfTheMonth | null> => {
    if (!isShownOn(now)) return null;

    const range = lastMonthRange(now);
    const snapshot = await find(orgLogin, "custom", rangeKeyFor("custom", range));
    if (snapshot === null || !reachesEndOf(range, snapshot)) return null;

    const first: SnapshotContributor | undefined = buildDevBoard(
        snapshot.contributors,
        await getLogins(),
    )[0];
    // The Dev board also lists members who did nothing.
    if (first === undefined || first.score === 0) return null;

    return {
        login: first.login,
        avatarUrl: first.avatarUrl,
        score: first.score,
        from: formatDateKey(range.from),
        to: formatDateKey(range.to),
    };
};

/** `findDeveloperOfTheMonth` with the MCID roster; null when the Dev department is not set up. */
export const getDeveloperOfTheMonth = async (
    orgLogin: string,
    now: Date = new Date(),
): Promise<DeveloperOfTheMonth | null> => {
    const mcid = config.Mcid;
    if (mcid === undefined) return null;
    return findDeveloperOfTheMonth(orgLogin, now, {
        getLogins: async () => (await getDevRoster(mcid)).logins,
    });
};

interface CollectDeps {
    find?: typeof findSnapshot;
    sync?: typeof syncLeaderboard;
}

/**
 * Makes sure last month is stored up to its last instant. Costs one GitHub
 * collection a month: once the whole month is stored, this only reads MongoDB.
 * Returns true when it collected.
 */
export const collectLastMonth = async (
    orgLogin: string,
    now: Date = new Date(),
    { find = findSnapshot, sync = syncLeaderboard }: CollectDeps = {},
): Promise<boolean> => {
    if (!isShownOn(now)) return false;

    const customRange = lastMonthRange(now);
    const rangeKey = rangeKeyFor("custom", customRange);
    const snapshot = await find(orgLogin, "custom", rangeKey);
    if (snapshot !== null && reachesEndOf(customRange, snapshot)) return false;

    // Forced: a copy collected on the last day still counts as fresh for 24
    // hours, although it misses the end of the month.
    await sync(orgLogin, "custom", { customRange, force: true, now });
    return true;
};
