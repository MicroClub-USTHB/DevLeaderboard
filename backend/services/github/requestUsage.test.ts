import assert from "node:assert/strict";
import { test } from "node:test";
import { createGitHubClient } from "./client.js";
import { drain } from "./pagination.js";
import { emptyRequestUsage, endpointOf, recordRequest, topEndpoints, trackRequests } from "./requestUsage.js";

const API = "https://api.github.com";

const json = (body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });

/** Two pages of commits, one page of branches, and GraphQL; `failFirst` fails the first commits request once. */
const fakeFetch = (failFirst = false): typeof fetch => {
    let failed = !failFirst;
    return (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === `${API}/graphql`) return json({ data: { ok: true } });
        if (url.includes("/commits") && !failed) {
            failed = true;
            return new Response("", { status: 502 });
        }
        if (url.includes("/commits") && !url.includes("page=2")) {
            return json([{ sha: "a" }], { link: `<${API}/repos/Org/app/commits?page=2>; rel="next"` });
        }
        if (url.includes("/commits")) return json([{ sha: "b" }]);
        return json([{ name: "main" }]);
    }) as typeof fetch;
};

const client = (failFirst = false) =>
    createGitHubClient({ token: "t", fetchImpl: fakeFetch(failFirst), sleep: async () => undefined });

test("endpointOf groups calls by kind, not by repository or number", () => {
    assert.equal(
        endpointOf("GET", "/repos/MicroClub-USTHB/DevLeaderboard/pulls/40/reviews?per_page=100"),
        "GET /repos/:owner/:repo/pulls/:number/reviews",
    );
    assert.equal(
        endpointOf("GET", "/repositories/123456/commits?sha=main&page=2"),
        "GET /repos/:owner/:repo/commits",
    );
    assert.equal(endpointOf("GET", "/orgs/MicroClub-USTHB/repos?type=all"), "GET /orgs/:login/repos");
    assert.equal(endpointOf("POST", "/graphql"), "POST /graphql");
});

test("counts every page and every GraphQL call made inside trackRequests", async () => {
    const github = client();
    const usage = emptyRequestUsage();

    await trackRequests(usage, async () => {
        await drain(github.paginateRest("/repos/Org/app/commits?per_page=100"));
        await drain(github.paginateRest("/repos/Org/app/branches?per_page=100"));
        await github.graphql("query { viewer { login } }");
    });

    assert.equal(usage.total, 4);
    assert.equal(usage.rest, 3);
    assert.equal(usage.graphql, 1);
    assert.deepEqual(topEndpoints(usage), [
        ["GET /repos/:owner/:repo/commits", 2],
        ["GET /repos/:owner/:repo/branches", 1],
        ["POST /graphql", 1],
    ]);
});

test("counts a retried request twice, since both attempts spend quota", async () => {
    const usage = emptyRequestUsage();
    await trackRequests(usage, () => drain(client(true).paginateRest("/repos/Org/app/commits")));

    assert.equal(usage.byEndpoint["GET /repos/:owner/:repo/commits"], 3);
});

test("keeps the requests sent before a failure", async () => {
    const usage = emptyRequestUsage();
    await assert.rejects(
        trackRequests(usage, async () => {
            await client().graphql("query { viewer { login } }");
            throw new Error("collector failed");
        }),
    );

    assert.equal(usage.total, 1);
});

test("runs that share the client at the same time keep separate counts", async () => {
    const github = client();
    const first = emptyRequestUsage();
    const second = emptyRequestUsage();

    await Promise.all([
        trackRequests(first, () => drain(github.paginateRest("/repos/Org/app/commits"))),
        trackRequests(second, () => github.graphql("query { viewer { login } }")),
    ]);

    assert.equal(first.total, 2);
    assert.equal(second.total, 1);
});

test("an outer measurement also sees what an inner one counts", async () => {
    const outer = emptyRequestUsage();
    const inner = emptyRequestUsage();

    await trackRequests(outer, async () => {
        await client().graphql("query { a }");
        await trackRequests(inner, () => client().graphql("query { b }"));
    });

    assert.equal(outer.total, 2);
    assert.equal(inner.total, 1);
});

test("recording outside trackRequests does nothing", () => {
    assert.doesNotThrow(() => recordRequest("GET", "/orgs/Org/repos"));
});
