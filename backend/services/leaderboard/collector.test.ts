import assert from "node:assert/strict";
import { test } from "node:test";
import type { CollectorClient } from "./collector.js";
import { GitHubError } from "../github/errors.js";
import { createMemoryCache } from "./collectorCache.js";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { collectContributions } = await import("./collector.js");

const NOW = new Date("2026-11-29T12:00:00.000Z");
const OCT = "2026-10-05T10:00:00.000Z";
const NOV = "2026-11-10T10:00:00.000Z";
const MERGED = "2026-11-15T10:00:00.000Z";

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
    parents: string[] = [sha.slice(0, -1) + "0"],
): Record<string, unknown> => ({
    sha,
    author: user(login),
    committer: user(login),
    parents: parents.map((p) => ({ sha: p })),
    commit: {
        message,
        author: { name: login, email: `${login}@example.com`, date: authoredAt },
        committer: { date: authoredAt },
    },
});

const pull = (number: number, mergeSha: string) => ({
    number,
    user: user("alice"),
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: MERGED,
    closed_at: MERGED,
    merged_at: MERGED,
    merge_commit_sha: mergeSha,
});

const fakeClient = (
    baseCommits: Record<string, unknown>[],
    pulls: Record<string, unknown>[],
    pullCommits: Record<number, Record<string, unknown>[]>,
): CollectorClient => {
    const routes = new Map<string, Record<string, unknown>[]>([
        ["/orgs/TestOrg/repos?", [{ full_name: "TestOrg/repo", fork: false, private: false, default_branch: "main" }]],
        ["/repos/TestOrg/repo/contributors?", []],
        ["/orgs/TestOrg/outside_collaborators?", []],
        ["/repos/TestOrg/repo/branches?", [{ name: "main" }]],
        ["/repos/TestOrg/repo/commits?", baseCommits],
        ["/repos/TestOrg/repo/pulls?", pulls],
        ["/repos/TestOrg/repo/issues?", []],
    ]);
    for (const [number, commits] of Object.entries(pullCommits)) {
        routes.set(`/repos/TestOrg/repo/pulls/${number}/commits?`, commits);
        routes.set(`/repos/TestOrg/repo/pulls/${number}/reviews?`, []);
    }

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

const commitsFor = (login: string) => async (
    client: CollectorClient,
): Promise<number> => {
    const result = await collectContributions("TestOrg", "month", NOW, undefined, client);
    return result.contributors.find((entry) => entry.login === login)?.commits ?? 0;
};

test("a squash of a PR started last month credits all of its commits", async () => {
    const originals = [
        commit("o1", "alice", "first", OCT),
        commit("o2", "alice", "second", OCT),
        commit("o3", "alice", "third", OCT),
    ];
    const client = fakeClient(
        [commit("squash", "alice", "Feature (#7)", MERGED)],
        [pull(7, "squash")],
        { 7: originals },
    );
    assert.equal(await commitsFor("alice")(client), 3);
});

test("a rebase of the same PR also credits three commits", async () => {
    const rewritten = [
        commit("r1", "alice", "first", OCT, ["p1"]),
        commit("r2", "alice", "second", OCT, ["r1"]),
        commit("r3", "alice", "third", OCT, ["r2"]),
    ];
    const originals = [
        commit("o1", "alice", "first", OCT),
        commit("o2", "alice", "second", OCT),
        commit("o3", "alice", "third", OCT),
    ];
    const client = fakeClient(rewritten, [pull(8, "r3")], { 8: originals });
    assert.equal(await commitsFor("alice")(client), 3);
});

test("a true merge does not give the merger a free commit", async () => {
    const originals = [
        commit("o1", "alice", "first", NOV),
        commit("o2", "alice", "second", NOV),
        commit("o3", "alice", "third", NOV),
    ];
    const mergeCommit = commit("merge", "bob", "Merge pull request #9 from alice/feature", MERGED, ["o3", "other"]);
    const client = fakeClient(
        [...originals, mergeCommit],
        [pull(9, "merge")],
        { 9: originals },
    );
    assert.equal(await commitsFor("alice")(client), 3);
    assert.equal(await commitsFor("bob")(client), 0);
});

test("a rebased commit titled (#N) does not lose a credit", async () => {
    const rewritten = [
        commit("r1", "alice", "first", OCT, ["p1"]),
        commit("r2", "alice", "second", OCT, ["r1"]),
        commit("r3", "alice", "Fix thing (#42)", OCT, ["r2"]),
    ];
    const originals = [
        commit("o1", "alice", "first", OCT),
        commit("o2", "alice", "second", OCT),
        commit("o3", "alice", "Fix thing (#42)", OCT),
    ];
    const client = fakeClient(rewritten, [pull(42, "r3")], { 42: originals });
    assert.equal(await commitsFor("alice")(client), 3);
});

/** Wraps a client, recording every REST path it is asked for. */
const recording = (client: CollectorClient) => {
    const paths: string[] = [];
    const wrapped: CollectorClient = {
        ...client,
        paginateRest: <T>(path: string) => {
            paths.push(path);
            return client.paginateRest<T>(path);
        },
    };
    return { client: wrapped, paths, count: (part: string) => paths.filter((path) => path.includes(part)).length };
};

const squashScenario = () =>
    fakeClient(
        [commit("squash", "alice", "Feature (#7)", MERGED)],
        [pull(7, "squash")],
        {
            7: [
                commit("o1", "alice", "first", OCT),
                commit("o2", "alice", "second", OCT),
                commit("o3", "alice", "third", OCT),
            ],
        },
    );

const aliceCommits = async (client: CollectorClient, cache: ReturnType<typeof createMemoryCache>) => {
    const result = await collectContributions("TestOrg", "month", NOW, undefined, client, [], cache);
    return result.contributors.find((entry) => entry.login === "alice")?.commits ?? 0;
};

test("a merged PR's commits are read from GitHub once, then from the cache", async () => {
    const cache = createMemoryCache();
    const github = recording(squashScenario());

    assert.equal(await aliceCommits(github.client, cache), 3);
    assert.equal(github.count("/pulls/7/commits"), 1);

    assert.equal(await aliceCommits(github.client, cache), 3);
    assert.equal(github.count("/pulls/7/commits"), 1, "the second run reads the cache");
});

test("a merged PR's commits that could not be read are not cached", async () => {
    const cache = createMemoryCache();
    const base = squashScenario();
    let failures = 1;
    const flaky: CollectorClient = {
        ...base,
        paginateRest: <T>(path: string) => {
            if (path.includes("/pulls/7/commits") && failures > 0) {
                failures -= 1;
                // eslint-disable-next-line require-yield
                return (async function* (): AsyncGenerator<T, void, undefined> {
                    throw new GitHubError("Not Found", 404);
                })();
            }
            return base.paginateRest<T>(path);
        },
    };
    const github = recording(flaky);

    // Without the PR's commits only the squash commit counts.
    assert.equal(await aliceCommits(github.client, cache), 1);
    assert.equal(await aliceCommits(github.client, cache), 3);
    assert.equal(github.count("/pulls/7/commits"), 2, "the failed read is retried next run");
});

test("a merged PR's commits stored in an older shape are read from GitHub again", async () => {
    const cache = createMemoryCache();
    // The shape stored before entries carried a shape version: the bare merge SHA.
    await cache.set("pullCommits", "testorg/repo#7", "squash", [commit("o1", "alice", "first", OCT)]);
    const github = recording(squashScenario());

    assert.equal(await aliceCommits(github.client, cache), 3);
    assert.equal(github.count("/pulls/7/commits"), 1, "the old entry is not read");
});

const list = <T>(items: unknown[]): AsyncGenerator<T, void, undefined> =>
    (async function* () {
        for (const item of items) yield item as T;
    })();

test("a PR's reviews are read again only once the PR has changed", async () => {
    const cache = createMemoryCache();
    const base = squashScenario();
    let updatedAt = MERGED;
    const client: CollectorClient = {
        ...base,
        paginateRest: <T>(path: string) => {
            // A private repository, so reviews are counted from REST.
            if (path.startsWith("/orgs/TestOrg/repos?")) {
                return list<T>([{ full_name: "TestOrg/repo", fork: false, private: true, default_branch: "main" }]);
            }
            if (path.startsWith("/repos/TestOrg/repo/pulls?")) {
                return list<T>([{ ...pull(7, "squash"), updated_at: updatedAt }]);
            }
            if (path.startsWith("/repos/TestOrg/repo/pulls/7/reviews?")) {
                return list<T>([{ user: user("bob"), submitted_at: MERGED }]);
            }
            return base.paginateRest<T>(path);
        },
    };
    const github = recording(client);
    const bobReviews = async () => {
        const result = await collectContributions("TestOrg", "month", NOW, undefined, github.client, [], cache);
        return result.contributors.find((entry) => entry.login === "bob")?.reviews ?? 0;
    };

    assert.equal(await bobReviews(), 1);
    assert.equal(await bobReviews(), 1);
    assert.equal(github.count("/pulls/7/reviews"), 1, "an unchanged PR's reviews come from the cache");

    updatedAt = "2026-11-20T10:00:00.000Z";
    assert.equal(await bobReviews(), 1);
    assert.equal(github.count("/pulls/7/reviews"), 2, "a changed PR's reviews are read again");
});

test("a branch's commits are read again only once its head has moved", async () => {
    const cache = createMemoryCache();
    const base = squashScenario();
    let head = "head-1";
    let baseCommits = [commit("squash", "alice", "Feature (#7)", MERGED)];
    const client: CollectorClient = {
        ...base,
        paginateRest: <T>(path: string) => {
            if (path.startsWith("/repos/TestOrg/repo/branches?")) {
                return list<T>([{ name: "main", commit: { sha: head } }]);
            }
            if (path.startsWith("/repos/TestOrg/repo/commits?")) return list<T>(baseCommits);
            return base.paginateRest<T>(path);
        },
    };
    const github = recording(client);

    assert.equal(await aliceCommits(github.client, cache), 3);
    assert.equal(await aliceCommits(github.client, cache), 3);
    assert.equal(github.count("/repo/commits?"), 1, "an unchanged branch comes from the cache");

    const request = new URLSearchParams(github.paths.find((path) => path.includes("/repo/commits?"))!.split("?")[1]);
    assert.equal(request.get("sha"), "head-1", "the stored list is read at the head it is stored under");
    assert.equal(request.get("until"), null);

    head = "head-2";
    baseCommits = [...baseCommits, commit("n1", "alice", "new work", "2026-11-20T10:00:00.000Z")];
    assert.equal(await aliceCommits(github.client, cache), 4);
    assert.equal(github.count("/repo/commits?"), 2, "a moved head is read again");
});

test("stored branch commits dated after the window end are not counted", async () => {
    const cache = createMemoryCache();
    const base = squashScenario();
    const later = "2026-12-05T10:00:00.000Z"; // after NOW
    const client: CollectorClient = {
        ...base,
        paginateRest: <T>(path: string) => {
            if (path.startsWith("/repos/TestOrg/repo/branches?")) {
                return list<T>([{ name: "main", commit: { sha: "head" } }]);
            }
            if (path.startsWith("/repos/TestOrg/repo/commits?")) {
                return list<T>([
                    commit("squash", "alice", "Feature (#7)", MERGED),
                    commit("f1", "alice", "from the future", later),
                ]);
            }
            return base.paginateRest<T>(path);
        },
    };

    assert.equal(await aliceCommits(client, cache), 3);
    assert.equal(await aliceCommits(client, cache), 3);
});

test("a custom range keeps reading branches from GitHub with its end date", async () => {
    const cache = createMemoryCache();
    const base = squashScenario();
    const client: CollectorClient = {
        ...base,
        paginateRest: <T>(path: string) => {
            if (path.startsWith("/repos/TestOrg/repo/branches?")) {
                return list<T>([{ name: "main", commit: { sha: "head" } }]);
            }
            return base.paginateRest<T>(path);
        },
    };
    const github = recording(client);
    const range = { from: new Date("2026-11-01T00:00:00.000Z"), to: new Date("2026-11-20T00:00:00.000Z") };

    await collectContributions("TestOrg", "custom", NOW, range, github.client, [], cache);
    await collectContributions("TestOrg", "custom", NOW, range, github.client, [], cache);

    assert.equal(github.count("/repo/commits?"), 2);
    const request = new URLSearchParams(github.paths.find((path) => path.includes("/repo/commits?"))!.split("?")[1]);
    assert.equal(request.get("sha"), "main");
    assert.equal(request.get("until"), range.to.toISOString());
});

/** GraphQL that times out on contribution queries for more than `maxUsers` users. */
const timingOut = (base: CollectorClient, maxUsers: number) => {
    let contributionQueries = 0;
    const client: CollectorClient = {
        ...base,
        graphql: async <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
            if (query.includes("contributionsCollection")) {
                contributionQueries += 1;
                const users = Object.keys(variables).filter((key) => /^l\d+$/.test(key)).length;
                if (users > maxUsers) throw new GitHubError("GitHub API error 504", 504);
            }
            return base.graphql<T>(query, variables);
        },
    };
    return { client, queries: () => contributionQueries };
};

const twoAuthors = () =>
    fakeClient([commit("a1", "alice", "alice's work", NOV), commit("b1", "bob", "bob's work", NOV)], [], {});

test("a contribution batch GitHub cannot answer in time is retried one user at a time", async () => {
    const github = timingOut(twoAuthors(), 1);
    const result = await collectContributions("TestOrg", "month", NOW, undefined, github.client);

    assert.deepEqual(result.contributors.map((entry) => [entry.login, entry.commits]).sort(), [
        ["alice", 1],
        ["bob", 1],
    ]);
    assert.equal(github.queries(), 3, "the batch, then each user alone");
});

test("a single user GitHub still cannot answer in time fails the collection", async () => {
    const github = timingOut(twoAuthors(), 0);
    await assert.rejects(
        collectContributions("TestOrg", "month", NOW, undefined, github.client),
        (error: unknown) => error instanceof GitHubError && error.status === 504,
    );
});

test("finished yearly chunks of all-time are queried once, the running one every time", async () => {
    const cache = createMemoryCache();
    const base = squashScenario();
    let contributionQueries = 0;
    const client: CollectorClient = {
        ...base,
        graphql: async <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
            if (!query.includes("contributionsCollection")) return base.graphql<T>(query, variables);
            contributionQueries += 1;
            const result: Record<string, unknown> = {};
            for (const [key, login] of Object.entries(variables).filter(([name]) => /^l\d+$/.test(name))) {
                result[key.replace("l", "u")] = {
                    id: `node_${login}`,
                    login,
                    avatarUrl: "",
                    contributionsCollection: {
                        totalCommitContributions: 0,
                        totalPullRequestContributions: 1,
                        totalPullRequestReviewContributions: 0,
                        totalIssueContributions: 0,
                    },
                };
            }
            return result as T;
        },
    };
    const alicePullRequests = async () => {
        const result = await collectContributions("TestOrg", "all", NOW, undefined, client, [], cache);
        return result.contributors.find((entry) => entry.login === "alice")?.pullRequests ?? 0;
    };

    // The org was created on 2020-01-01: seven yearly chunks up to NOW, one PR each.
    assert.equal(await alicePullRequests(), 7);
    assert.equal(contributionQueries, 7);

    assert.equal(await alicePullRequests(), 7);
    assert.equal(contributionQueries, 8, "only the running chunk is queried again");
});

/** One GitHub account (fixed ids) under the login it has at the time. */
const account = (login: string, id: number) => ({ login, id, node_id: `node_${id}`, avatar_url: "" });

const authoredBy = (record: Record<string, unknown>, who: ReturnType<typeof account>) => ({
    ...record,
    author: who,
    committer: who,
});

/** Every login on the board with its counts, for comparing whole boards. */
const boardOf = async (client: CollectorClient, cache: ReturnType<typeof createMemoryCache>) =>
    (await collectContributions("TestOrg", "month", NOW, undefined, client, [], cache)).contributors
        .filter((entry) => entry.commits + entry.pullRequests + entry.reviews + entry.issues > 0)
        .map((entry) => `${entry.login}: commits=${entry.commits} prs=${entry.pullRequests} reviews=${entry.reviews}`)
        .sort();

test("a merged PR's stored commits are credited to the author's current login", async () => {
    const renamable = (login: string) => {
        const who = account(login, 41);
        return fakeClient(
            [authoredBy(commit("squash", login, "Feature (#7)", MERGED), who)],
            [{ ...pull(7, "squash"), user: who }],
            {
                7: [
                    authoredBy(commit("o1", login, "first", OCT), who),
                    authoredBy(commit("o2", login, "second", OCT), who),
                    authoredBy(commit("o3", login, "third", OCT), who),
                ],
            },
        );
    };
    const cache = createMemoryCache();

    assert.deepEqual(await boardOf(renamable("alice"), cache), ["alice: commits=3 prs=1 reviews=0"]);
    // alice renames her account to alicia; the PR's commits come from the cache.
    assert.deepEqual(await boardOf(renamable("alicia"), cache), ["alicia: commits=3 prs=1 reviews=0"]);
});

test("stored branch commits and reviews are credited to the account's current login", async () => {
    const renamable = (login: string) => {
        const who = account(login, 42);
        const base = fakeClient([], [pull(7, "squash")], { 7: [] });
        const client: CollectorClient = {
            ...base,
            graphql: async <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
                const result = await base.graphql<T>(query, variables);
                if (!query.includes("membersWithRole")) return result;
                // The member list is read fresh every run and names the current login.
                const org = (result as { organization: Record<string, unknown> }).organization;
                return {
                    organization: {
                        ...org,
                        membersWithRole: {
                            nodes: [{ id: who.node_id, login, avatarUrl: "" }],
                            pageInfo: { hasNextPage: false, endCursor: null },
                        },
                    },
                } as T;
            },
            paginateRest: <T>(path: string) => {
                // A private repository, so reviews are counted from REST.
                if (path.startsWith("/orgs/TestOrg/repos?")) {
                    return list<T>([{ full_name: "TestOrg/repo", fork: false, private: true, default_branch: "main" }]);
                }
                if (path.startsWith("/repos/TestOrg/repo/branches?")) {
                    return list<T>([{ name: "main", commit: { sha: "head-1" } }]);
                }
                if (path.startsWith("/repos/TestOrg/repo/commits?")) {
                    return list<T>([authoredBy(commit("w1", login, "work", NOV), who)]);
                }
                if (path.startsWith("/repos/TestOrg/repo/pulls/7/reviews?")) {
                    return list<T>([{ user: who, submitted_at: MERGED }]);
                }
                return base.paginateRest<T>(path);
            },
        };
        return client;
    };
    const cache = createMemoryCache();

    assert.deepEqual(await boardOf(renamable("bob"), cache), [
        "alice: commits=0 prs=1 reviews=0",
        "bob: commits=1 prs=0 reviews=1",
    ]);
    // bob renames his account to robert; his commits and review come from the cache.
    assert.deepEqual(await boardOf(renamable("robert"), cache), [
        "alice: commits=0 prs=1 reviews=0",
        "robert: commits=1 prs=0 reviews=1",
    ]);
});
