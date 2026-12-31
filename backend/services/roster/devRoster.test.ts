import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { getDevRoster } = await import("./devRoster.js");

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

test("the Dev roster counts only GitHub links MCID marks as verified", async () => {
    let asked = "";
    globalThis.fetch = (async (input: string | URL) => {
        asked = String(input);
        return new Response(
            JSON.stringify({
                identities: [
                    { memberId: "1", handle: "Verified-One", verified: true },
                    // Typed in the old form, never proven: someone else's account, maybe.
                    { memberId: "2", handle: "typed-only", verified: false },
                    { memberId: "3", handle: "no-flag" },
                ],
            }),
            { status: 200 },
        );
    }) as typeof fetch;

    const roster = await getDevRoster({
        Url: "https://mcid.test/api",
        ApiKey: "key",
        DevRoleIds: ["700000000000000001"],
        CacheTtlMs: 60_000,
    });

    assert.match(asked, /\/identities\?provider=github&roleIds=700000000000000001$/);
    assert.deepEqual([...roster.logins], ["verified-one"]);
});
