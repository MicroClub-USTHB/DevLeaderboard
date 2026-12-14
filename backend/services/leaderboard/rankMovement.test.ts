import assert from "node:assert/strict";
import { test } from "node:test";
import type { LeaderboardSnapshotAttrs, SnapshotInput } from "../../models/leaderboardSnapshot.js";
import type { LeaderboardEntry } from "./types.js";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { syncLeaderboard } = await import("./sync.js");
const { withBaselineRankChanges } = await import("./memberSync.js");
const { startOfMonthUtc } = await import("./periods.js");

const NOW = new Date("2026-11-29T12:00:00.000Z");

const collectResult = (contributors: Array<{ key: string; login: string; commits?: number }>) => ({
    contributors: contributors.map((c) => ({
        key: c.key,
        login: c.login,
        avatarUrl: `https://example.com/${c.login}.png`,
        commits: c.commits ?? 1,
        pullRequests: 0,
        reviews: 0,
        issues: 0,
    })),
    activity: new Map(),
    warnings: [],
    window: { from: startOfMonthUtc(NOW), to: NOW },
    orgCreatedAt: new Date("2020-01-01T00:00:00.000Z"),
});

const savedSnapshot = async (
    org: string,
    find: () => Promise<LeaderboardSnapshotAttrs | null>,
    contributors: Array<{ key: string; login: string; commits?: number }>,
): Promise<SnapshotInput> => {
    let saved: SnapshotInput | undefined;
    await syncLeaderboard(org, "month", {
        now: NOW,
        force: true,
        find,
        collect: async () => collectResult(contributors),
        save: async (value) => {
            saved = value;
        },
        saveActivity: async () => {},
    });
    assert.ok(saved !== undefined);
    return saved;
};

test("syncLeaderboard creates a baseline on the first snapshot and omits rankChange", async () => {
    const saved = await savedSnapshot(
        "RankFirst",
        async () => null,
        [
            { key: "u1", login: "alice", commits: 5 },
            { key: "u2", login: "bob", commits: 1 },
        ],
    );

    assert.ok(saved.baseline !== undefined);
    assert.deepEqual(saved.baseline.ranks, { u1: 1, u2: 2 });
    assert.ok(saved.baseline.capturedAt.getTime() > 0);
    assert.equal(saved.contributors[0]?.rankChange, undefined);
    assert.equal(saved.contributors[1]?.rankChange, undefined);
});

test("syncLeaderboard keeps a fresh baseline and computes rankChange from it", async () => {
    const capturedAt = new Date(Date.now() - 60 * 60_000);
    const existing: LeaderboardSnapshotAttrs = {
        orgLogin: "rankfresh",
        period: "month",
        rangeKey: "",
        orgCreatedAt: new Date("2020-01-01T00:00:00.000Z"),
        windowFrom: startOfMonthUtc(NOW),
        windowTo: NOW,
        generatedAt: NOW,
        contributors: [
            {
                key: "u1",
                login: "alice",
                avatarUrl: "",
                commits: 1,
                pullRequests: 0,
                reviews: 0,
                issues: 0,
                score: 1,
                rank: 1,
            },
            {
                key: "u2",
                login: "bob",
                avatarUrl: "",
                commits: 1,
                pullRequests: 0,
                reviews: 0,
                issues: 0,
                score: 1,
                rank: 2,
            },
        ],
        baseline: { capturedAt, ranks: { u1: 1, u2: 2 } },
        warnings: [],
    };

    const saved = await savedSnapshot("RankFresh", async () => existing, [
        { key: "u2", login: "bob", commits: 5 },
        { key: "u1", login: "alice", commits: 1 },
    ]);

    assert.equal(saved.baseline?.capturedAt.getTime(), capturedAt.getTime());
    assert.deepEqual(saved.baseline?.ranks, { u1: 1, u2: 2 });
    const bob = saved.contributors.find((c) => c.key === "u2");
    const alice = saved.contributors.find((c) => c.key === "u1");
    assert.equal(bob?.rank, 1);
    assert.equal(bob?.rankChange, 1);
    assert.equal(alice?.rank, 2);
    assert.equal(alice?.rankChange, -1);
});

test("syncLeaderboard rotates an expired baseline and marks new contributors", async () => {
    const existing: LeaderboardSnapshotAttrs = {
        orgLogin: "rankrotate",
        period: "month",
        rangeKey: "",
        orgCreatedAt: new Date("2020-01-01T00:00:00.000Z"),
        windowFrom: startOfMonthUtc(NOW),
        windowTo: NOW,
        generatedAt: NOW,
        contributors: [
            {
                key: "u1",
                login: "alice",
                avatarUrl: "",
                commits: 5,
                pullRequests: 0,
                reviews: 0,
                issues: 0,
                score: 5,
                rank: 1,
            },
            {
                key: "u2",
                login: "bob",
                avatarUrl: "",
                commits: 1,
                pullRequests: 0,
                reviews: 0,
                issues: 0,
                score: 1,
                rank: 2,
            },
        ],
        baseline: {
            capturedAt: new Date(Date.now() - 25 * 60 * 60_000),
            ranks: { u1: 2, u2: 1 },
        },
        warnings: [],
    };

    const saved = await savedSnapshot("RankRotate", async () => existing, [
        { key: "u2", login: "bob", commits: 5 },
        { key: "u1", login: "alice", commits: 1 },
        { key: "u3", login: "carol", commits: 1 },
    ]);

    assert.deepEqual(saved.baseline?.ranks, { u1: 1, u2: 2 });
    assert.ok((saved.baseline?.capturedAt.getTime() ?? 0) > Date.now() - 60_000);
    const bob = saved.contributors.find((c) => c.key === "u2");
    const alice = saved.contributors.find((c) => c.key === "u1");
    const carol = saved.contributors.find((c) => c.key === "u3");
    assert.equal(bob?.rankChange, 1);
    assert.equal(alice?.rankChange, -1);
    assert.equal(carol?.rankChange, null);
});

test("withBaselineRankChanges recomputes movement from the stored baseline", () => {
    const entries: LeaderboardEntry[] = [
        {
            key: "u2",
            login: "bob",
            avatarUrl: "",
            commits: 5,
            pullRequests: 0,
            reviews: 0,
            issues: 0,
            score: 5,
            rank: 1,
        },
        {
            key: "u1",
            login: "alice",
            avatarUrl: "",
            commits: 1,
            pullRequests: 0,
            reviews: 0,
            issues: 0,
            score: 1,
            rank: 2,
        },
        {
            key: "u3",
            login: "carol",
            avatarUrl: "",
            commits: 1,
            pullRequests: 0,
            reviews: 0,
            issues: 0,
            score: 1,
            rank: 3,
        },
    ];

    const changed = withBaselineRankChanges(entries, { u1: 1, u2: 2 });
    assert.deepEqual(
        changed.map((entry) => ({ key: entry.key, rankChange: entry.rankChange })),
        [
            { key: "u2", rankChange: 1 },
            { key: "u1", rankChange: -1 },
            { key: "u3", rankChange: null },
        ],
    );

    const noBaseline = withBaselineRankChanges(entries, undefined);
    assert.deepEqual(
        noBaseline.map((entry) => entry.rankChange),
        [undefined, undefined, undefined],
    );
});
