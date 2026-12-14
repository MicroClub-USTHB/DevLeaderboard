import assert from "node:assert/strict";
import { test } from "node:test";
import type { CollectorClient } from "./collector.js";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { collectContributions } = await import("./collector.js");

const NOW = new Date("2026-11-29T12:00:00.000Z");

const user = (login: string) => ({
    login,
    id: login.length,
    node_id: `node_${login}`,
    avatar_url: "",
});

const commit = (
    sha: string,
    login: string,
    message: string,
    authoredAt: string,
): Record<string, unknown> => ({
    sha,
    html_url: `https://github.com/TestOrg/MCID/commit/${sha}`,
    author: user(login),
    committer: user(login),
    parents: [{ sha: `${sha}-parent` }],
    commit: {
        message,
        author: { name: login, email: `${login}@example.com`, date: authoredAt },
        committer: { date: authoredAt },
    },
});

const fakeClient = (): CollectorClient => {
    const routes: Array<[string, Record<string, unknown>[]]> = [
        [
            "/orgs/TestOrg/repos?",
            [
                {
                    full_name: "TestOrg/MCID",
                    fork: false,
                    private: false,
                    default_branch: "main",
                },
                {
                    full_name: "TestOrg/secret",
                    fork: false,
                    private: true,
                    default_branch: "main",
                },
            ],
        ],
        ["/repos/TestOrg/MCID/contributors?", []],
        ["/repos/TestOrg/secret/contributors?", []],
        ["/orgs/TestOrg/outside_collaborators?", []],
        ["/repos/TestOrg/MCID/branches?", [{ name: "main" }]],
        ["/repos/TestOrg/secret/branches?", [{ name: "main" }]],
        [
            "/repos/TestOrg/MCID/commits?",
            [
                commit("c2", "alice", "fix: handle expired tokens", "2026-11-03T10:00:00.000Z"),
                commit("c1", "alice", "feat: add login", "2026-11-02T10:00:00.000Z"),
            ],
        ],
        [
            "/repos/TestOrg/secret/commits?",
            [
                commit("s1", "alice", "private: do not show this", "2026-11-04T10:00:00.000Z"),
            ],
        ],
        [
            "/repos/TestOrg/MCID/pulls?",
            [
                {
                    number: 7,
                    title: "Add OAuth device flow",
                    html_url: "https://github.com/TestOrg/MCID/pull/7",
                    user: user("alice"),
                    created_at: "2026-11-04T10:00:00.000Z",
                    updated_at: "2026-11-05T10:00:00.000Z",
                    closed_at: "2026-11-05T10:00:00.000Z",
                    merged_at: "2026-11-05T10:00:00.000Z",
                    merge_commit_sha: "merge-7",
                },
            ],
        ],
        ["/repos/TestOrg/MCID/pulls/7/commits?", []],
        [
            "/repos/TestOrg/MCID/pulls/7/reviews?",
            [
                {
                    id: 900,
                    user: user("bob"),
                    state: "APPROVED",
                    html_url: "https://github.com/TestOrg/MCID/pull/7#pullrequestreview-900",
                    submitted_at: "2026-11-05T11:00:00.000Z",
                },
            ],
        ],
        ["/repos/TestOrg/secret/pulls?", []],
        [
            "/repos/TestOrg/MCID/issues?",
            [
                {
                    number: 3,
                    title: "Login crashes on expired token",
                    html_url: "https://github.com/TestOrg/MCID/issues/3",
                    user: user("bob"),
                    created_at: "2026-11-06T10:00:00.000Z",
                    updated_at: "2026-11-08T10:00:00.000Z",
                    closed_at: "2026-11-08T10:00:00.000Z",
                    closed_by: user("alice"),
                },
            ],
        ],
        ["/repos/TestOrg/secret/issues?", []],
    ];

    return {
        graphql: async <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
            if (query.includes("membersWithRole")) {
                return {
                    organization: {
                        id: "org-1",
                        login: "TestOrg",
                        createdAt: "2020-01-01T00:00:00.000Z",
                        membersWithRole: {
                            nodes: [],
                            pageInfo: { hasNextPage: false, endCursor: null },
                        },
                    },
                } as T;
            }

            const result: Record<string, unknown> = {};
            Object.entries(variables)
                .filter(([key]) => /^l\d+$/.test(key))
                .forEach(([key, login]) => {
                    result[key.replace("l", "u")] = {
                        id: `node_${login}`,
                        login,
                        avatarUrl: "",
                        contributionsCollection: {
                            totalCommitContributions: 0,
                            totalPullRequestContributions: 0,
                            totalPullRequestReviewContributions: 0,
                            totalIssueContributions: 0,
                        },
                    };
                });
            return result as T;
        },
        paginateRest: async function* <T>(path: string): AsyncGenerator<T, void, undefined> {
            for (const [prefix, items] of routes) {
                if (path.startsWith(prefix)) {
                    for (const item of items) yield item as T;
                    return;
                }
            }
        },
    };
};

test("public commits, PRs, reviews and issues become recent activity", async () => {
    const result = await collectContributions("TestOrg", "month", NOW, undefined, fakeClient());

    const alice = result.activity.get("alice") ?? [];
    assert.deepEqual(
        alice.map((event) => `${event.type}:${event.action}`),
        [
            "issue:closed",
            "pull_request:merged",
            "pull_request:opened",
            "commit:committed",
            "commit:committed",
        ],
    );
    assert.equal(alice[0]?.title, "Login crashes on expired token");
    assert.equal(alice[1]?.title, "Add OAuth device flow");
    assert.equal(alice[3]?.title, "fix: handle expired tokens");

    const bob = result.activity.get("bob") ?? [];
    assert.deepEqual(
        bob.map((event) => `${event.type}:${event.action}`),
        ["issue:opened", "review:approved"],
    );
    assert.equal(bob[1]?.title, "Add OAuth device flow");
});

test("private repositories never leak names or titles into activity", async () => {
    const result = await collectContributions("TestOrg", "month", NOW, undefined, fakeClient());
    const alice = result.activity.get("alice") ?? [];

    assert.equal(
        alice.some((event) => event.repo === "TestOrg/secret"),
        false,
    );
    assert.equal(
        alice.some((event) => event.title.includes("private")),
        false,
    );
});

test("a repeated scan path records one event per act", async () => {
    const result = await collectContributions("TestOrg", "month", NOW, undefined, fakeClient());
    const alice = result.activity.get("alice") ?? [];
    const commitEvents = alice.filter((event) => event.type === "commit");

    assert.equal(commitEvents.length, 2);
    assert.equal(new Set(commitEvents.map((event) => event.url)).size, 2);
});
