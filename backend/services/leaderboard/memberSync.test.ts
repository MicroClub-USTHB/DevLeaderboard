import assert from "node:assert/strict";
import { test } from "node:test";
import type { LeaderboardSnapshotAttrs, SnapshotInput } from "../../models/leaderboardSnapshot.js";
import type { CollectorClient } from "./collector.js";
import type { RawContributor, SnapshotContributor } from "./types.js";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { withLinkedMember } = await import("./memberSync.js");
const { collectMember } = await import("./collector.js");
const { buildDevBoard, withDevRankChanges } = await import("./devBoard.js");
const { syncLeaderboard } = await import("./sync.js");
const { startOfMonthUtc } = await import("./periods.js");

const row = (key: string, login: string, commits: number, rank: number): SnapshotContributor => ({
    key,
    login,
    avatarUrl: "",
    commits,
    pullRequests: 0,
    reviews: 0,
    issues: 0,
    score: commits * 5,
    rank,
});

const member = (key: string, login: string, commits: number): RawContributor => ({
    key,
    login,
    avatarUrl: "",
    commits,
    pullRequests: 0,
    reviews: 0,
    issues: 0,
});

const flags = (rows: readonly SnapshotContributor[]): Array<[string, boolean | undefined]> =>
    rows.map((entry) => [entry.login, entry.approximate]);

test("a linked member is merged in with an approximate mark, the scanned rows are not marked", () => {
    const stored = [row("u1", "alice", 9, 1), row("u2", "bob", 1, 2)];

    const merged = withLinkedMember(stored, member("u3", "carol", 4), undefined);

    assert.ok(merged !== null);
    assert.deepEqual(flags(merged), [
        ["alice", undefined],
        ["carol", true],
        ["bob", undefined],
    ]);
    // Rank and score still follow the numbers, exactly as before the mark existed.
    assert.deepEqual(
        merged.map((entry) => [entry.rank, entry.commits]),
        [
            [1, 9],
            [2, 4],
            [3, 1],
        ],
    );
    // JSON drops undefined, so only the linked row carries the field over the API.
    assert.deepEqual(
        JSON.parse(JSON.stringify(merged)).map((entry: object) => "approximate" in entry),
        [false, true, false],
    );
});

test("a second link keeps the mark on the member who linked first", () => {
    const afterFirst = withLinkedMember([row("u1", "alice", 9, 1)], member("u3", "carol", 4), undefined);
    assert.ok(afterFirst !== null);

    const afterSecond = withLinkedMember(afterFirst, member("u4", "dave", 2), undefined);

    assert.ok(afterSecond !== null);
    assert.deepEqual(flags(afterSecond), [
        ["alice", undefined],
        ["carol", true],
        ["dave", true],
    ]);
});

test("a member with no activity is not added", () => {
    const stored = [row("u1", "alice", 9, 1)];
    assert.equal(withLinkedMember(stored, member("u3", "carol", 0), undefined), null);
});

test("the Dev board keeps the mark and never puts it on roster-only rows", () => {
    const merged = withLinkedMember([row("u1", "alice", 9, 1)], member("u3", "carol", 4), undefined);
    assert.ok(merged !== null);

    const board = withDevRankChanges(buildDevBoard(merged, new Set(["carol", "erin"])), undefined);

    assert.deepEqual(flags(board), [
        ["carol", true],
        ["erin", undefined],
    ]);
});

test("the next full refresh writes every row without the mark", async () => {
    const now = new Date("2026-11-29T12:00:00.000Z");
    const existing: LeaderboardSnapshotAttrs = {
        orgLogin: "approxrefresh",
        period: "month",
        rangeKey: "",
        orgCreatedAt: new Date("2020-01-01T00:00:00.000Z"),
        windowFrom: startOfMonthUtc(now),
        windowTo: now,
        generatedAt: now,
        contributors: [row("u1", "alice", 9, 1), { ...row("u3", "carol", 4, 2), approximate: true }],
        warnings: [],
    };

    let saved: SnapshotInput | undefined;
    await syncLeaderboard("ApproxRefresh", "month", {
        now,
        force: true,
        find: async () => existing,
        collect: async () => ({
            contributors: [member("u1", "alice", 9), member("u3", "carol", 30)],
            warnings: [],
            window: { from: startOfMonthUtc(now), to: now },
            orgCreatedAt: existing.orgCreatedAt,
        }),
        save: async (value) => {
            saved = value;
        },
    });

    assert.ok(saved !== undefined);
    assert.deepEqual(flags(saved.contributors), [
        ["carol", undefined],
        ["alice", undefined],
    ]);
});

test("collecting one linked member costs one GraphQL request per year of window plus one, and no REST", async () => {
    let graphqlCalls = 0;
    let restCalls = 0;
    const client: CollectorClient = {
        graphql: async <T>(query: string): Promise<T> => {
            graphqlCalls += 1;
            if (!query.includes("contributionsCollection")) {
                return {
                    organization: { id: "org-1", login: "TestOrg", createdAt: "2020-01-01T00:00:00.000Z" },
                } as T;
            }
            return {
                u0: {
                    id: "u3",
                    login: "carol",
                    avatarUrl: "",
                    contributionsCollection: {
                        totalCommitContributions: 2,
                        totalPullRequestContributions: 1,
                        totalPullRequestReviewContributions: 0,
                        totalIssueContributions: 0,
                    },
                },
            } as T;
        },
        paginateRest: async function* <T>(): AsyncGenerator<T, void, undefined> {
            restCalls += 1;
        },
    };

    const month = await collectMember(
        "TestOrg",
        "carol",
        { from: new Date("2026-11-01T00:00:00.000Z"), to: new Date("2026-11-29T12:00:00.000Z") },
        client,
    );
    assert.deepEqual([graphqlCalls, restCalls], [2, 0]);
    assert.equal(month?.commits, 2);

    graphqlCalls = 0;
    const threeYears = await collectMember(
        "TestOrg",
        "carol",
        { from: new Date("2024-01-01T00:00:00.000Z"), to: new Date("2026-11-29T12:00:00.000Z") },
        client,
    );
    assert.deepEqual([graphqlCalls, restCalls], [4, 0]);
    assert.equal(threeYears?.commits, 6);
});
