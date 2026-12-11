import assert from "node:assert/strict";
import { test } from "node:test";
import type { SnapshotContributor } from "./types.js";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { withMonthFloor } = await import("./monthFloor.js");
const { aggregate } = await import("./aggregator.js");
const { buildDevBoard, withDevRankChanges } = await import("./devBoard.js");
const { classify } = await import("./freshness.js");

const WEIGHTS = { Commit: 1, PullRequest: 10, Review: 3, Issue: 2 };
const METRICS = ["commits", "pullRequests", "reviews", "issues"] as const;

const ORG_CREATED = new Date("2020-01-01T00:00:00.000Z");
const MONTH_START = new Date("2026-11-01T00:00:00.000Z");
// The issue's own timeline: all-time built a day before the month snapshot.
const ALL_AT = new Date("2026-11-26T16:30:06.000Z");
const MONTH_AT = new Date("2026-11-27T15:37:24.000Z");

type Counts = Partial<Record<(typeof METRICS)[number], number>>;

/** Rows scored and ranked by the real aggregator, like a stored snapshot. */
const rows = (people: Record<string, Counts>): SnapshotContributor[] =>
    aggregate(
        Object.entries(people).map(([login, counts]) => ({
            key: `id-${login}`,
            login,
            avatarUrl: "",
            commits: 0,
            pullRequests: 0,
            reviews: 0,
            issues: 0,
            ...counts,
        })),
        WEIGHTS,
    );

const allTime = (people: Record<string, Counts>, extra: object = {}) => ({
    windowFrom: ORG_CREATED,
    windowTo: ALL_AT,
    generatedAt: ALL_AT,
    contributors: rows(people),
    ...extra,
});

const thisMonth = (people: Record<string, Counts>, extra: object = {}) => ({
    windowFrom: MONTH_START,
    windowTo: MONTH_AT,
    generatedAt: MONTH_AT,
    contributors: rows(people),
    ...extra,
});

const byLogin = (contributors: readonly SnapshotContributor[], login: string): SnapshotContributor => {
    const found = contributors.find((entry) => entry.login === login);
    assert.ok(found, `${login} should be on the board`);
    return found;
};

test("the freshness rules alone still let all-time end a day before month", () => {
    const now = new Date(MONTH_AT.getTime() + 60_000);
    const snapshot = { rangeKey: "", generatedAt: ALL_AT, windowFrom: ORG_CREATED, windowTo: ALL_AT };
    const target = { orgLogin: "org", period: "all" as const, rangeKey: "" };

    // 23 hours behind the month snapshot and still served without a refresh.
    assert.equal(classify({ ...snapshot, period: "all" }, target, now).state, "fresh");
    assert.ok(MONTH_AT.getTime() - ALL_AT.getTime() > 23 * 60 * 60_000);
});

test("issue #14: activity seen only by the month snapshot reaches all-time", () => {
    const all = allTime({ leash06: { pullRequests: 6 }, other: { commits: 50 } });
    const month = thisMonth({ leash06: { commits: 3, issues: 1 } });

    const board = withMonthFloor(all, month, WEIGHTS);
    const row = byLogin(board.contributors, "leash06");

    assert.equal(row.commits, 3);
    assert.equal(row.issues, 1);
    assert.equal(row.pullRequests, 6);
    assert.equal(row.score, 3 * 1 + 6 * 10 + 1 * 2);
    assert.deepEqual(board.monthFloor, {
        generatedAt: MONTH_AT,
        windowTo: MONTH_AT,
        updatedAt: MONTH_AT,
    });
});

for (const metric of METRICS) {
    test(`all-time ${metric} is never below this month's`, () => {
        const all = allTime({ ana: { [metric]: 2 }, ben: { [metric]: 9 } });
        const month = thisMonth({ ana: { [metric]: 5 }, ben: { [metric]: 4 } });

        const { contributors } = withMonthFloor(all, month, WEIGHTS);

        assert.equal(byLogin(contributors, "ana")[metric], 5);
        // Already above the month count: left alone, never lowered.
        assert.equal(byLogin(contributors, "ben")[metric], 9);
        for (const entry of month.contributors) {
            for (const each of METRICS) {
                assert.ok(byLogin(contributors, entry.login)[each] >= entry[each]);
            }
        }
    });
}

test("someone only on the month board is added to all-time", () => {
    const all = allTime({ ana: { commits: 10 } });
    const month = thisMonth({ newcomer: { commits: 2, reviews: 1 } });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    assert.deepEqual(
        contributors.map((entry) => [entry.login, entry.rank, entry.score]),
        [["ana", 1, 10], ["newcomer", 2, 5]],
    );
});

test("ranks follow the aggregator's order and tie rules after raising", () => {
    const all = allTime({ ana: { commits: 20 }, ben: { commits: 12 }, cy: { commits: 8, issues: 2 } });
    // ben passes ana; cy ties ben on score and loses on commits.
    const month = thisMonth({ ben: { commits: 22 }, cy: { commits: 8, issues: 7 } });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    assert.deepEqual(
        contributors.map((entry) => [entry.login, entry.score, entry.rank]),
        [["ben", 22, 1], ["cy", 22, 2], ["ana", 20, 3]],
    );
});

test("movement is measured against the all-time baseline, new people are null", () => {
    const all = allTime(
        { ana: { commits: 20 }, ben: { commits: 12 } },
        { baseline: { capturedAt: ALL_AT, ranks: { "id-ana": 1, "id-ben": 2 } } },
    );
    const month = thisMonth({ ben: { commits: 30 }, newcomer: { commits: 1 } });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    assert.equal(byLogin(contributors, "ben").rankChange, 1);
    assert.equal(byLogin(contributors, "ana").rankChange, -1);
    assert.equal(byLogin(contributors, "newcomer").rankChange, null);
});

test("without a baseline no row gets a movement badge", () => {
    const all = allTime({ ana: { commits: 1 } });
    const month = thisMonth({ ana: { commits: 4 } }, {
        contributors: rows({ ana: { commits: 4 } }).map((entry) => ({ ...entry, rankChange: 3 })),
    });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    assert.equal("rankChange" in byLogin(contributors, "ana"), false);
});

test("a board that already covers the month is returned untouched", () => {
    const all = allTime({ ana: { commits: 20, issues: 1 }, ben: { commits: 12 } });
    const month = thisMonth({ ana: { commits: 20, issues: 1 }, ben: { commits: 3 } });

    const board = withMonthFloor(all, month, WEIGHTS);

    assert.equal(board.contributors, all.contributors);
    assert.equal(board.monthFloor, undefined);
});

test("no month snapshot leaves all-time as stored", () => {
    const all = allTime({ ana: { commits: 20 } });

    assert.equal(withMonthFloor(all, null, WEIGHTS).contributors, all.contributors);
});

test("month rollover: a month window that starts after the all-time scan still counts", () => {
    const all = allTime({ ana: { commits: 20 } });
    const month = thisMonth(
        { ana: { commits: 25 }, ben: { commits: 1 } },
        { windowFrom: new Date("2026-12-01T00:00:00.000Z"), windowTo: new Date("2026-12-01T09:00:00.000Z") },
    );

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    // A bound, not a sum: 25 is what one collection really counted.
    assert.equal(byLogin(contributors, "ana").commits, 25);
    assert.equal(byLogin(contributors, "ben").commits, 1);
});

test("activity that left the month snapshot never lowers all-time", () => {
    // A repository left the org: month dropped to 0, all-time still has its last scan.
    const all = allTime({ ana: { commits: 20, pullRequests: 2 } });
    const month = thisMonth({ ben: { commits: 1 } });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    assert.equal(byLogin(contributors, "ana").commits, 20);
    assert.equal(byLogin(contributors, "ana").pullRequests, 2);
});

test("a window that is not inside all-time is ignored", () => {
    const all = allTime({ ana: { commits: 1 } });
    const month = thisMonth({ ana: { commits: 9 } }, { windowFrom: new Date("2019-12-01T00:00:00.000Z") });

    assert.equal(withMonthFloor(all, month, WEIGHTS).contributors, all.contributors);
});

test("extra fields on a stored row survive, a bot row is dropped", () => {
    const stored = rows({ ana: { commits: 1 } }).map((entry) => ({ ...entry, approximate: true }));
    const all = allTime({}, { contributors: stored });
    const month = thisMonth({ ana: { commits: 4 }, "renovate-bot": { commits: 99 } }, {
        contributors: [
            ...rows({ ana: { commits: 4 } }),
            { ...rows({ x: { commits: 99 } })[0]!, key: "id-bot", login: "renovate-bot" },
        ],
    });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    assert.equal(contributors.length, 1);
    assert.equal((contributors[0] as SnapshotContributor & { approximate?: boolean }).approximate, true);
    assert.equal(contributors[0]!.commits, 4);
});

test("the same login under two keys is one person, not two", () => {
    const all = allTime({ ana: { commits: 1 } });
    const month = thisMonth({ ana: { commits: 4 } });
    // A REST read and a GraphQL read can disagree on the key for one account.
    month.contributors = month.contributors.map((entry) => ({ ...entry, key: "rest-ana" }));

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    assert.equal(contributors.length, 1);
    assert.equal(contributors[0]!.key, "id-ana");
    assert.equal(contributors[0]!.commits, 4);
});

test("a stored movement badge is never carried over without a baseline", () => {
    const stored = rows({ ana: { commits: 1 } }).map((entry) => ({ ...entry, rankChange: 3 }));
    const all = allTime({}, { contributors: stored });
    const month = thisMonth({ ana: { commits: 4 } });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    assert.equal("rankChange" in byLogin(contributors, "ana"), false);
});

test("an ambiguous login is never guessed", () => {
    // Two all-time rows share a login: there is no safe one to raise.
    const all = allTime({}, {
        contributors: [
            { ...rows({ ana: { commits: 5 } })[0]!, key: "id-ana-1" },
            { ...rows({ ana: { commits: 3 } })[0]!, key: "id-ana-2" },
        ],
    });
    const month = thisMonth({ ana: { commits: 9 } });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);

    // Neither all-time row was raised: the month row is added under its own key.
    assert.equal(contributors.filter((entry) => entry.login === "ana").length, 3);
    assert.equal(contributors.find((entry) => entry.key === "id-ana-1")!.commits, 5);
    assert.equal(contributors.find((entry) => entry.key === "id-ana-2")!.commits, 3);
    assert.equal(contributors.find((entry) => entry.key === "id-ana")!.commits, 9);
});

test("the month document's last write is reported, not just its collection time", () => {
    const written = new Date(MONTH_AT.getTime() + 60 * 60_000);
    const all = allTime({ ana: { commits: 1 } });
    const month = thisMonth({ ana: { commits: 4 } }, { updatedAt: written });

    const board = withMonthFloor(all, month, WEIGHTS);

    assert.deepEqual(board.monthFloor, {
        generatedAt: MONTH_AT,
        windowTo: MONTH_AT,
        updatedAt: written,
    });
});

test("a month-only bot does not report a floor", () => {
    const bot = { ...rows({ x: { commits: 4 } })[0]!, key: "id-bot", login: "renovate-bot" };
    const all = allTime({ ana: { commits: 1 } });
    const month = thisMonth({}, { contributors: [bot] });

    const board = withMonthFloor(all, month, WEIGHTS);

    assert.equal(board.monthFloor, undefined);
    assert.equal(board.contributors, all.contributors);
});

test("the Dev board and its movement are built from the raised rows", () => {
    const baseline = { capturedAt: ALL_AT, ranks: { "id-ana": 1, "id-outsider": 2, "id-ben": 3 } };
    const all = allTime(
        { ana: { commits: 20 }, ben: { commits: 12 }, outsider: { commits: 15 } },
        { baseline },
    );
    const month = thisMonth({ ben: { commits: 30 }, cy: { commits: 2 } });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);
    const dev = withDevRankChanges(
        buildDevBoard(contributors, new Set(["ana", "ben", "cy", "idle"])),
        baseline.ranks,
    );

    assert.deepEqual(
        dev.map((entry) => [entry.login, entry.commits, entry.rank, entry.rankChange]),
        [["ben", 30, 1, 1], ["ana", 20, 2, -1], ["cy", 2, 3, null], ["idle", 0, 4, undefined]],
    );
});

test("every page is cut from one ranked list", () => {
    const people: Record<string, Counts> = {};
    for (let index = 0; index < 25; index += 1) people[`user${index}`] = { commits: 100 - index };
    const all = allTime(people);
    const month = thisMonth({ user24: { commits: 500 }, late: { commits: 90 } });

    const { contributors } = withMonthFloor(all, month, WEIGHTS);
    const pages = [0, 10, 20].flatMap((offset) => contributors.slice(offset, offset + 10));

    assert.equal(pages.length, 26);
    assert.deepEqual(pages.map((entry) => entry.rank), Array.from({ length: 26 }, (_, index) => index + 1));
    assert.equal(new Set(pages.map((entry) => entry.key)).size, 26);
    assert.equal(pages[0]!.login, "user24");
});
