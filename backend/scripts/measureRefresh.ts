/**
 * Runs one leaderboard collection against GitHub and prints what it cost (#69).
 * Nothing is read from or written to MongoDB.
 *
 *   npm run measure:refresh                  all-time, first org in LEADERBOARD_ORGS
 *   npm run measure:refresh -- month         this month instead
 *   npm run measure:refresh -- all SomeOrg   another org
 *
 * It spends the configured credential's quota like a real refresh: an
 * all-time run can take thousands of requests. Counts depend on what the
 * credential can see, so measure with the same one production uses.
 */
import { config } from "../config/config.js";
import { emptyRequestUsage, topEndpoints, trackRequests } from "../services/github/requestUsage.js";
import { syncLeaderboard } from "../services/leaderboard/sync.js";

const [periodArg = "all", orgArg] = process.argv.slice(2);
if (periodArg !== "all" && periodArg !== "month") {
    console.error(`Unknown period "${periodArg}": use "all" or "month".`);
    process.exit(1);
}
const org = orgArg ?? config.Leaderboard.Orgs[0];
if (org === undefined) {
    console.error("No org given and LEADERBOARD_ORGS is empty.");
    process.exit(1);
}

const usage = emptyRequestUsage();
const startedAt = Date.now();
const result = await trackRequests(usage, () =>
    syncLeaderboard(org, periodArg, {
        force: true,
        find: async () => null,
        save: async () => undefined,
    }),
);
const seconds = (Date.now() - startedAt) / 1000;

const day = (date: Date): string => date.toISOString().slice(0, 10);
const count = (value: number): string => value.toLocaleString("en-US");

console.log(`\n${result.orgLogin} / ${periodArg}  (${day(result.windowFrom)} to ${day(result.windowTo)})`);
console.log(`  duration      ${seconds.toFixed(1)} s`);
console.log(
    `  requests      ${count(usage.total)}  (REST ${count(usage.rest)}, GraphQL ${count(usage.graphql)})`,
);
console.log(`  contributors  ${count(result.entryCount)}`);
console.log(`  warnings      ${count(result.warnings.length)}`);
console.log("  by endpoint");
for (const [endpoint, requests] of topEndpoints(usage)) {
    console.log(`    ${count(requests).padStart(7)}  ${endpoint}`);
}
process.exit(0);
