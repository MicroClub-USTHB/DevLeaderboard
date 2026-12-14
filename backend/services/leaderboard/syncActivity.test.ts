import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContributorActivityInput } from "../../models/contributorActivity.js";
import type { ActivityEvent, RawContributor } from "./types.js";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { syncLeaderboard } = await import("./sync.js");
const { startOfMonthUtc } = await import("./periods.js");

const NOW = new Date("2026-12-14T12:00:00.000Z");
const EVENT_DATE = new Date("2026-12-10T10:00:00.000Z");

const member = (
    key: string,
    login: string,
    counts: Partial<RawContributor> = {},
): RawContributor => ({
    key,
    login,
    avatarUrl: "",
    commits: 0,
    pullRequests: 0,
    reviews: 0,
    issues: 0,
    ...counts,
});

const event: ActivityEvent = {
    type: "commit",
    action: "committed",
    repo: "TestOrg/MCID",
    title: "feat: add login",
    url: "https://github.com/TestOrg/MCID/commit/abc",
    occurredAt: EVENT_DATE,
};

const collectResult = () => ({
    contributors: [
        member("u1", "alice", { commits: 1 }),
        member("u2", "bob", { issues: 1 }),
    ],
    activity: new Map([["alice", [event]]]),
    warnings: [],
    window: { from: startOfMonthUtc(NOW), to: NOW },
    orgCreatedAt: new Date("2020-01-01T00:00:00.000Z"),
});

test("sync writes one activity entry per board member, including empty ones", async () => {
    let savedActivity: ContributorActivityInput | undefined;

    await syncLeaderboard("ActivityOrg", "month", {
        now: NOW,
        force: true,
        find: async () => null,
        collect: async () => collectResult(),
        save: async () => {},
        saveActivity: async (value) => {
            savedActivity = value;
        },
    });

    assert.ok(savedActivity !== undefined);
    assert.equal(savedActivity.orgLogin, "activityorg");
    assert.equal(savedActivity.period, "month");
    assert.equal(savedActivity.rangeKey, "");
    assert.deepEqual(
        savedActivity.contributors.map((entry) => entry.login),
        ["alice", "bob"],
    );
    assert.deepEqual(savedActivity.contributors[0]?.events, [event]);
    // A document for a person with no public events distinguishes "nothing to
    // show" from "activity was never collected".
    assert.deepEqual(savedActivity.contributors[1]?.events, []);
});

test("an activity write failure does not fail the snapshot refresh", async () => {
    let savedSnapshot = false;

    await syncLeaderboard("ActivityFail", "month", {
        now: NOW,
        force: true,
        find: async () => null,
        collect: async () => collectResult(),
        save: async () => {
            savedSnapshot = true;
        },
        saveActivity: async () => {
            throw new Error("mongo down");
        },
    });

    assert.equal(savedSnapshot, true);
});
