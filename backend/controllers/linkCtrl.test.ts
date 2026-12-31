import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";
// "Link your GitHub" on, against a fake MCID and a fake GitHub (fetch is mocked below).
process.env.MCID_URL = "https://mcid.test/api";
process.env.MCID_API_KEY = "mcid_pk_test.secret";
process.env.MCID_PROJECT_ID = "project-1";
process.env.MCID_SERVER_ID = "100000000000000001";
process.env.PUBLIC_URL = "https://board.test";
process.env.SESSION_SECRET = "s".repeat(32);
process.env.GITHUB_OAUTH_CLIENT_ID = "Iv1.client";
process.env.GITHUB_OAUTH_CLIENT_SECRET = "oauth-secret";

const { safeReturnPath, githubLogin, githubCallback, me } = await import("./linkCtrl.js");
const { seal, unseal } = await import("../lib/signedCookie.js");
const { logger } = await import("../lib/logger.js");

const SECRET = process.env.SESSION_SECRET;
const MEMBER = { id: "300000000000000001", name: "Alice" };

test("safeReturnPath falls back to the Dev tab when missing or invalid", () => {
    for (const value of [undefined, null, 123, "", `/${"a".repeat(500)}`]) {
        assert.equal(safeReturnPath(value), "/?scope=dev");
    }
});

test("safeReturnPath rejects external, protocol-relative, backslash, and control-char paths", () => {
    for (const value of [
        "https://evil.example",
        "relative/path",
        "//evil.example",
        "/\\evil.example",
        "/foo\\bar",
        "/path\nHeader: bad",
    ]) {
        assert.equal(safeReturnPath(value), "/?scope=dev", String(value));
    }
});

test("safeReturnPath preserves valid same-site paths", () => {
    for (const value of [
        "/",
        "/?scope=dev",
        "/leaderboard/MicroClub-USTHB?scope=dev",
        "/leaderboard/MicroClub-USTHB?scope=dev&period=month",
    ]) {
        assert.equal(safeReturnPath(value), value);
    }
});

// --- fakes -----------------------------------------------------------------

interface FakeResponse {
    cookies: Map<string, string>;
    cleared: string[];
    location: string | null;
    statusCode: number;
    body: unknown;
    cookie(name: string, value: string): FakeResponse;
    clearCookie(name: string): FakeResponse;
    redirect(status: number, url: string): void;
    json(body: unknown): void;
}

const fakeResponse = (): FakeResponse => {
    const res: FakeResponse = {
        cookies: new Map(),
        cleared: [],
        location: null,
        statusCode: 200,
        body: undefined,
        cookie(name, value) {
            res.cookies.set(name, value);
            return res;
        },
        clearCookie(name) {
            res.cleared.push(name);
            return res;
        },
        redirect(status, url) {
            res.statusCode = status;
            res.location = url;
        },
        json(body) {
            res.body = body;
        },
    };
    return res;
};

const cookieHeader = (cookies: Record<string, string>): string =>
    Object.entries(cookies)
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join("; ");

const session = (member: Record<string, unknown> = MEMBER): string => seal(member, 60_000, SECRET);

const run = async (
    handler: typeof githubLogin,
    query: Record<string, string>,
    cookies: Record<string, string>,
): Promise<FakeResponse> => {
    const res = fakeResponse();
    const req = { query, headers: { cookie: cookieHeader(cookies) } };
    await handler(req as never, res as never, () => undefined);
    return res;
};

interface Call {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
}

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

/** Answers each request from the first route whose prefix matches its URL, and records it. */
const mockFetch = (routes: Record<string, (call: Call) => Response>): Call[] => {
    const calls: Call[] = [];
    globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
        const url = String(input);
        const call: Call = {
            url,
            method: init.method ?? "GET",
            headers: Object.fromEntries(new Headers(init.headers).entries()),
            body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        };
        calls.push(call);
        const route = Object.keys(routes).find((prefix) => url.startsWith(prefix));
        if (route === undefined) throw new Error(`unexpected request to ${url}`);
        return routes[route](call);
    }) as typeof fetch;
    return calls;
};

const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const GITHUB_OK = {
    "https://github.com/login/oauth/access_token": () => json({ access_token: "gho_user", token_type: "bearer" }),
    "https://api.github.com/user": () => json({ login: "Octo-Cat", id: 583231 }),
};

/** A state cookie as githubLogin sets it, for the callback tests. */
const startedState = async (returnTo = "/?scope=dev"): Promise<{ state: string; cookie: string }> => {
    const res = await run(githubLogin, { return: returnTo }, { lb_session: session() });
    const cookie = res.cookies.get("lb_gh_state");
    assert.ok(cookie, "githubLogin sets lb_gh_state");
    const state = new URL(res.location ?? "").searchParams.get("state");
    assert.ok(state);
    return { state, cookie };
};

// --- GitHub sign-in --------------------------------------------------------

test("githubLogin sends a signed-in member to GitHub with a single-use state", async () => {
    const res = await run(githubLogin, { return: "/?scope=dev&period=month" }, { lb_session: session() });

    assert.equal(res.statusCode, 302);
    const target = new URL(res.location ?? "");
    assert.equal(target.origin + target.pathname, "https://github.com/login/oauth/authorize");
    assert.equal(target.searchParams.get("client_id"), "Iv1.client");
    assert.equal(target.searchParams.get("redirect_uri"), "https://board.test/api/auth/github/callback");
    assert.equal(target.searchParams.has("scope"), false, "no scopes: only the public profile is read");

    const stored = unseal<{ state: string; returnTo: string; memberId: string }>(
        res.cookies.get("lb_gh_state"),
        SECRET,
    );
    assert.equal(stored?.state, target.searchParams.get("state"));
    assert.equal(stored?.returnTo, "/?scope=dev&period=month");
    assert.equal(stored?.memberId, MEMBER.id);
});

test("githubLogin without an MCID session goes back with an error", async () => {
    const res = await run(githubLogin, { return: "/?scope=dev" }, {});
    assert.equal(res.location, "https://board.test/?scope=dev&link_error=signed_out");
    assert.equal(res.cookies.size, 0);
});

test("githubCallback saves the login GitHub returns as a verified link", async () => {
    const { state, cookie } = await startedState("/?scope=dev&period=month");
    const calls = mockFetch({
        ...GITHUB_OK,
        "https://mcid.test/api/servers/": () =>
            json({ memberId: MEMBER.id, provider: "github", handle: "octo-cat", verified: true }),
    });

    const res = await run(githubCallback, { code: "oauth-code", state }, { lb_session: session(), lb_gh_state: cookie });

    assert.equal(res.location, "https://board.test/?scope=dev&period=month&link=github");
    assert.ok(res.cleared.includes("lb_gh_state"), "the state is single-use");

    const [exchange, user, save] = calls;
    assert.equal(exchange.method, "POST");
    assert.deepEqual(exchange.body, {
        client_id: "Iv1.client",
        client_secret: "oauth-secret",
        code: "oauth-code",
        redirect_uri: "https://board.test/api/auth/github/callback",
    });
    assert.equal(user.headers.authorization, "Bearer gho_user");

    assert.equal(save.method, "PUT");
    assert.equal(
        save.url,
        `https://mcid.test/api/servers/100000000000000001/members/${MEMBER.id}/identities/github`,
    );
    assert.equal(save.headers["x-api-key"], "mcid_pk_test.secret");
    assert.deepEqual(save.body, { handle: "Octo-Cat", externalId: "583231" });
});

test("githubCallback refuses a state that was not started here", async () => {
    const { cookie } = await startedState();
    const calls = mockFetch({});

    const res = await run(githubCallback, { code: "c", state: "other" }, { lb_session: session(), lb_gh_state: cookie });
    assert.equal(res.location, "https://board.test/?scope=dev&link_error=invalid_state");

    const missing = await run(githubCallback, { code: "c", state: "x" }, { lb_session: session() });
    assert.equal(missing.location, "https://board.test/?scope=dev&link_error=invalid_state");
    assert.equal(calls.length, 0);
});

test("githubCallback refuses when the MCID session changed member since the start", async () => {
    const { state, cookie } = await startedState();
    const calls = mockFetch({});

    const other = await run(
        githubCallback,
        { code: "c", state },
        { lb_session: session({ id: "300000000000000002", name: "Bob" }), lb_gh_state: cookie },
    );
    assert.equal(other.location, "https://board.test/?scope=dev&link_error=signed_out");

    const signedOut = await run(githubCallback, { code: "c", state }, { lb_gh_state: cookie });
    assert.equal(signedOut.location, "https://board.test/?scope=dev&link_error=signed_out");
    assert.equal(calls.length, 0);
});

test("githubCallback reports a cancelled GitHub sign-in", async () => {
    const { state, cookie } = await startedState();
    const res = await run(
        githubCallback,
        { error: "access_denied", state },
        { lb_session: session(), lb_gh_state: cookie },
    );
    assert.equal(res.location, "https://board.test/?scope=dev&link_error=github_denied");
});

test("githubCallback reports a code GitHub refuses", async () => {
    const { state, cookie } = await startedState();
    const calls = mockFetch({
        "https://github.com/login/oauth/access_token": () => json({ error: "bad_verification_code" }),
    });

    const res = await run(githubCallback, { code: "old", state }, { lb_session: session(), lb_gh_state: cookie });
    assert.equal(res.location, "https://board.test/?scope=dev&link_error=github_failed");
    assert.equal(calls.length, 1, "nothing is sent to MCID");
});

test("githubCallback reports an account another member already verified", async () => {
    const { state, cookie } = await startedState();
    mockFetch({
        ...GITHUB_OK,
        "https://mcid.test/api/servers/": () => json({ message: "taken" }, 409),
    });

    const res = await run(githubCallback, { code: "c", state }, { lb_session: session(), lb_gh_state: cookie });
    assert.equal(res.location, "https://board.test/?scope=dev&link_error=github_taken");
});

test("githubCallback reports a member MCID does not find in the club server", async () => {
    const { state, cookie } = await startedState();
    mockFetch({
        ...GITHUB_OK,
        "https://mcid.test/api/servers/": () => json({ message: "not found" }, 404),
    });

    const res = await run(githubCallback, { code: "c", state }, { lb_session: session(), lb_gh_state: cookie });
    assert.equal(res.location, "https://board.test/?scope=dev&link_error=not_in_server");
});

const loggedFailure = async (routes: Record<string, (call: Call) => Response>): Promise<unknown[]> => {
    const { state, cookie } = await startedState();
    mockFetch(routes);
    const warn = mock.method(logger, "warn", () => undefined);
    try {
        await run(githubCallback, { code: "c", state }, { lb_session: session(), lb_gh_state: cookie });
        return warn.mock.calls.map((call) => call.arguments);
    } finally {
        warn.mock.restore();
    }
};

test("githubCallback logs why GitHub did not confirm the account", async () => {
    const logged = await loggedFailure({
        "https://github.com/login/oauth/access_token": () => json({ error: "incorrect_client_credentials" }),
    });
    assert.deepEqual(logged, [["GitHub sign-in failed", { reason: "GitHub refused the code: incorrect_client_credentials" }]]);
});

test("githubCallback logs the status MCID answered when the link is not saved", async () => {
    const logged = await loggedFailure({
        ...GITHUB_OK,
        "https://mcid.test/api/servers/": () => json({ message: "missing scope" }, 403),
    });
    assert.deepEqual(logged, [["could not save the verified GitHub link in MCID", { reason: "MCID answered 403" }]]);
});

test("me says whether the linked GitHub account is verified", async () => {
    mockFetch({
        "https://mcid.test/api/identities": () =>
            json({
                identities: [
                    { memberId: "300000000000000002", handle: "bob", verified: true },
                    { memberId: MEMBER.id, handle: "octo-cat", verified: false },
                ],
            }),
    });

    const res = await run(me as typeof githubLogin, {}, { lb_session: session() });
    assert.deepEqual(res.body, {
        enabled: true,
        member: { name: "Alice" },
        github: { login: "octo-cat", verified: false },
    });
});
