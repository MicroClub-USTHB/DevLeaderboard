import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { LinkConfig } from "../../config/schema.js";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { fetchGithubAccount } = await import("./githubSignIn.js");

const link = {
    PublicUrl: "https://board.test",
    GitHubClientId: "Iv1.client",
    GitHubClientSecret: "oauth-secret",
} as LinkConfig;

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

const answer = (token: unknown, user: unknown, userStatus = 200): void => {
    globalThis.fetch = (async (input: string | URL) =>
        String(input).startsWith("https://github.com/")
            ? new Response(JSON.stringify(token), { status: 200 })
            : new Response(JSON.stringify(user), { status: userStatus })) as typeof fetch;
};

test("fetchGithubAccount returns the login and the numeric id GitHub gives", async () => {
    answer({ access_token: "gho_user" }, { login: "Octo-Cat", id: 583231, name: "ignored" });
    assert.deepEqual(await fetchGithubAccount(link, "code"), { login: "Octo-Cat", id: 583231 });
});

test("fetchGithubAccount fails on a refused code, a refused token or a strange profile", async () => {
    const cases: Array<[unknown, unknown, number]> = [
        [{ error: "bad_verification_code" }, {}, 200],
        [{ access_token: "" }, {}, 200],
        [{ access_token: "gho_user" }, { message: "Bad credentials" }, 401],
        [{ access_token: "gho_user" }, { login: "octo", id: "583231" }, 200],
        [{ access_token: "gho_user" }, { login: "not a login!", id: 1 }, 200],
    ];
    for (const [token, user, status] of cases) {
        answer(token, user, status);
        await assert.rejects(fetchGithubAccount(link, "code"), JSON.stringify([token, user]));
    }
});

test("fetchGithubAccount fails cleanly when GitHub is unreachable", async () => {
    globalThis.fetch = (async () => {
        throw new TypeError("fetch failed");
    }) as typeof fetch;
    await assert.rejects(fetchGithubAccount(link, "code"));
});
