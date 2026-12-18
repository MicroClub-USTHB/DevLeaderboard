/**
 * Runs one leaderboard collection against GitHub and prints what it cost (#69).
 * Nothing is read from or written to MongoDB.
 *
 *   npm run measure:refresh                  all-time, first org in LEADERBOARD_ORGS
 *   npm run measure:refresh -- month         this month instead
 *   npm run measure:refresh -- all SomeOrg   another org
 *   npm run measure:refresh -- month --warm  run twice: once with an empty cache,
 *                                            then again with what the first run stored,
 *                                            and check both runs give the same board
 *
 * It spends the configured credential's quota like a real refresh: an
 * all-time run can take thousands of requests. Counts depend on what the
 * credential can see, so measure with the same one production uses.
 */
import { config } from "../config/config.js";
import type { SnapshotInput } from "../models/leaderboardSnapshot.js";
import { emptyRequestUsage, topEndpoints, trackRequests } from "../services/github/requestUsage.js";
import { createMemoryCache } from "../services/leaderboard/collectorCache.js";
import { syncLeaderboard } from "../services/leaderboard/sync.js";

const args = process.argv.slice(2);
const warm = args.includes("--warm");
const [periodArg = "all", orgArg] = args.filter((arg) => !arg.startsWith("--"));
if (periodArg !== "all" && periodArg !== "month") {
    console.error(`Unknown period "${periodArg}": use "all" or "month".`);
    process.exit(1);
}
const org = orgArg ?? config.Leaderboard.Orgs[0];
if (org === undefined) {
    console.error("No org given and LEADERBOARD_ORGS is empty.");
    process.exit(1);
}

const day = (date: Date): string => date.toISOString().slice(0, 10);
const count = (value: number): string => value.toLocaleString("en-US");

// Shared by both runs, so the second one sees what the first stored.
const cache = createMemoryCache();

const measure = async (label: string): Promise<SnapshotInput> => {
    const usage = emptyRequestUsage();
    let snapshot: SnapshotInput | undefined;
    const startedAt = Date.now();
    const result = await trackRequests(usage, () =>
        syncLeaderboard(org, periodArg, {
            force: true,
            cache,
            find: async () => null,
            save: async (input) => {
                snapshot = input;
            },
        }),
    );
    const seconds = (Date.now() - startedAt) / 1000;

    console.log(`\n${label}: ${result.orgLogin} / ${periodArg}  (${day(result.windowFrom)} to ${day(result.windowTo)})`);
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
    return snapshot!;
};

/** Every count that differs between the two boards, one line each. */
const differences = (before: SnapshotInput, after: SnapshotInput): string[] => {
    const row = (entry: SnapshotInput["contributors"][number]): string =>
        `commits ${entry.commits}, PRs ${entry.pullRequests}, reviews ${entry.reviews}, issues ${entry.issues}`;
    const rows = (snapshot: SnapshotInput) => new Map(snapshot.contributors.map((entry) => [entry.login, row(entry)]));
    const first = rows(before);
    const second = rows(after);
    const lines: string[] = [];
    for (const login of new Set([...first.keys(), ...second.keys()])) {
        const a = first.get(login) ?? "absent";
        const b = second.get(login) ?? "absent";
        if (a !== b) lines.push(`    ${login}: ${a}  ->  ${b}`);
    }
    return lines;
};

const cold = await measure(warm ? "Cold run (empty cache)" : "Run");
if (warm) {
    const second = await measure("Warm run (cache from the cold run)");
    const changed = differences(cold, second);
    console.log(
        changed.length === 0
            ? "\nBoth runs gave the same board."
            : `\nThe boards differ (new activity between the runs, or a cache bug):\n${changed.join("\n")}`,
    );
}
process.exit(0);
