import assert from "node:assert/strict";
import { test } from "node:test";
import type { LeaderboardSnapshotAttrs, SnapshotInput } from "../../models/leaderboardSnapshot.js";
import type { SnapshotContributor } from "./types.js";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { collectLastMonth, findDeveloperOfTheMonth, lastMonthRange } = await import(
    "./developerOfTheMonth.js"
);

const { syncLeaderboard } = await import("./sync.js");
const { resolveWindow } = await import("./periods.js");

const JAN_1 = new Date("2027-01-01T00:35:00.000Z");
const DEC_END = new Date("2026-12-31T23:59:59.999Z");

const row = (login: string, score: number, rank: number): SnapshotContributor => ({
    key: login,
    login,
    avatarUrl: `https://example.com/${login}.png`,
    commits: score / 5,
    pullRequests: 0,
    reviews: 0,
    issues: 0,
    score,
    rank,
});

const december = (
    contributors: SnapshotContributor[],
    windowTo: Date = DEC_END,
): LeaderboardSnapshotAttrs => ({
    orgLogin: "club",
    period: "custom",
    rangeKey: "2026-12-01_2026-12-31",
    orgCreatedAt: new Date("2018-01-01T00:00:00.000Z"),
    windowFrom: new Date("2026-12-01T00:00:00.000Z"),
    windowTo,
    generatedAt: windowTo,
    contributors,
    warnings: [],
});

const read = (snapshot: LeaderboardSnapshotAttrs | null, logins: string[], now = JAN_1) =>
    findDeveloperOfTheMonth("club", now, {
        find: async (_org, _period, rangeKey) =>
            snapshot?.rangeKey === rangeKey ? snapshot : null,
        getLogins: async () => new Set(logins),
    });

test("last month covers whole months, across a year and a leap February", () => {
    assert.deepEqual(lastMonthRange(JAN_1), {
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: DEC_END,
    });
    assert.equal(
        lastMonthRange(new Date("2028-03-05T10:00:00.000Z")).to.toISOString(),
        "2028-02-29T23:59:59.999Z",
    );
});

test("the winner is the first Dev member, not the first of the global board", async () => {
    const snapshot = december([row("Outsider", 500, 1), row("Alice", 300, 2), row("bob", 100, 3)]);

    assert.deepEqual(await read(snapshot, ["bob", "alice"]), {
        login: "Alice",
        avatarUrl: "https://example.com/Alice.png",
        score: 300,
        from: "2026-12-01",
        to: "2026-12-31",
    });
});

test("the winner is shown from the 1st to the 5th only", async () => {
    const snapshot = december([row("alice", 300, 1)]);
    const on = (now: string) => read(snapshot, ["alice"], new Date(now));

    assert.equal((await on("2027-01-01T00:00:00.000Z"))?.login, "alice");
    assert.equal((await on("2027-01-05T23:59:59.999Z"))?.login, "alice");
    assert.equal(await on("2027-01-06T00:00:00.000Z"), null);
    assert.equal(await on("2026-12-31T23:59:59.999Z"), null);
});

test("nobody is shown before the month is fully collected, or when no Dev member was active", async () => {
    const partial = december([row("alice", 300, 1)], new Date("2026-12-31T18:00:00.000Z"));

    assert.equal(await read(null, ["alice"]), null);
    assert.equal(await read(partial, ["alice"]), null);
    assert.equal(await read(december([row("outsider", 300, 1)]), ["alice"]), null);
});

test("last month is collected once, and again only if the stored copy is cut short", async () => {
    const runs: unknown[] = [];
    const collect = (snapshot: LeaderboardSnapshotAttrs | null, now = JAN_1) =>
        collectLastMonth("club", now, {
            find: async () => snapshot,
            sync: async (_org, period, options) => {
                runs.push([period, options?.force, options?.customRange]);
                return {} as never;
            },
        });
    const forced = ["custom", true, lastMonthRange(JAN_1)];

    assert.equal(await collect(null), true);
    assert.equal(await collect(december([], new Date("2026-12-31T18:00:00.000Z"))), true);
    assert.deepEqual(runs, [forced, forced]);

    assert.equal(await collect(december([])), false);
    assert.equal(await collect(null, new Date("2027-01-06T00:00:00.000Z")), false);
    assert.equal(runs.length, 2);
});

test("a run at midnight on the 1st covers the whole month and is not repeated", async () => {
    const midnight = new Date("2027-01-01T00:00:00.000Z");
    const customRange = lastMonthRange(midnight);
    const { to } = resolveWindow("custom", midnight, { customRange });
    assert.deepEqual(to, DEC_END);

    let runs = 0;
    const collect = (snapshot: LeaderboardSnapshotAttrs | null, now: Date) =>
        collectLastMonth("club", now, {
            find: async () => snapshot,
            sync: async () => {
                runs += 1;
                return {} as never;
            },
        });
    assert.equal(await collect(null, midnight), true);
    // The refresh job asks again in the same second, then the hourly run does.
    assert.equal(await collect(december([], to), midnight), false);
    assert.equal(await collect(december([], to), new Date("2027-01-01T01:00:00.000Z")), false);
    assert.equal(runs, 1);
});

test("what the job stores is what the site then shows, even over a copy from the 31st", async () => {
    const midnight = new Date("2027-01-01T00:00:00.000Z");
    let stored: LeaderboardSnapshotAttrs | SnapshotInput = december(
        [row("bob", 500, 1)],
        new Date("2026-12-31T20:00:00.000Z"),
    );
    const find = async (_org: string, _period: string, rangeKey: string) =>
        rangeKey === stored.rangeKey ? stored : null;
    const show = () =>
        findDeveloperOfTheMonth("club", midnight, {
            find,
            getLogins: async () => new Set(["alice", "bob"]),
        });
    assert.equal(await show(), null);

    await collectLastMonth("club", midnight, {
        find,
        sync: (org, period, options) =>
            syncLeaderboard(org, period, {
                ...options,
                find,
                save: async (snapshot) => {
                    stored = snapshot;
                },
                collect: async (_org, collected, now, customRange) => ({
                    contributors: [
                        { ...row("bob", 500, 0), commits: 100 },
                        { ...row("alice", 600, 0), commits: 120 },
                    ],
                    warnings: [],
                    window: resolveWindow(collected, now, { customRange }),
                    orgCreatedAt: new Date("2018-01-01T00:00:00.000Z"),
                }),
            }),
    });

    assert.equal((await show())?.login, "alice");
    assert.equal((await show())?.score, 600);
});
