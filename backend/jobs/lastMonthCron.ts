import { schedule } from "node-cron";
import type { ScheduledTask } from "node-cron";
import { config } from "../config/config.js";
import { logger } from "../lib/logger.js";
import { LAST_SHOWN_DAY, collectLastMonth } from "../services/leaderboard/developerOfTheMonth.js";
import { enqueueCollection } from "./collectionQueue.js";

/**
 * Hourly on the days the developer of the month is shown, from 00:00 UTC on the
 * 1st, the moment last month ends. That first run collects last month; the
 * others find it stored and do nothing, or retry a run that failed.
 */
const SCHEDULE = `0 * 1-${LAST_SHOWN_DAY} * *`;

let task: ScheduledTask | undefined;

/** One failing org never stops the others; the next run tries it again. */
export const collectLastMonthNow = async (orgs: readonly string[]): Promise<void> => {
    // The winner comes from the Dev department, so without it there is nothing to collect for.
    if (config.Mcid === undefined) return;

    await enqueueCollection(async () => {
        for (const org of orgs) {
            try {
                if (await collectLastMonth(org)) logger.info("collected last month", { org });
            } catch (error) {
                logger.error("could not collect last month", { org, err: error });
            }
        }
    });
};

export const startLastMonthCron = (): void => {
    stopLastMonthCron();

    const orgs = config.Leaderboard.Orgs;
    if (config.Mcid === undefined || orgs.length === 0) return;

    task = schedule(SCHEDULE, () => collectLastMonthNow(orgs), {
        timezone: "UTC",
        noOverlap: true,
        unref: true,
    });
};

/** Stops the job; safe to call when nothing is running. */
export const stopLastMonthCron = (): void => {
    task?.stop();
    task = undefined;
};
