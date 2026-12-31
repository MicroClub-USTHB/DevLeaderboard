import type { LinkConfig } from "../../config/schema.js";
import { HttpError } from "../../middleware/errorHandler.js";

/**
 * The GitHub sign-in that proves a member owns the account they link. No scopes are
 * asked for: the token only reads the public profile (`GET /user`) and is dropped.
 * It runs on the member's own token, so it costs nothing from the org's GitHub quota.
 */

const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const USER_URL = "https://api.github.com/user";
const TIMEOUT_MS = 10_000;

// GitHub logins: letters, digits and single hyphens, never at either end.
const LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i;

export interface GithubAccount {
    login: string;
    /** GitHub's numeric user id: it stays the same when the login is renamed. */
    id: number;
}

export const githubCallbackUrl = (link: LinkConfig): string =>
    `${link.PublicUrl}/api/auth/github/callback`;

export const githubAuthorizeUrl = (link: LinkConfig, state: string): string => {
    const params = new URLSearchParams({
        client_id: link.GitHubClientId,
        redirect_uri: githubCallbackUrl(link),
        state,
        allow_signup: "false",
    });
    return `${AUTHORIZE_URL}?${params.toString()}`;
};

const failed = (reason: string): HttpError =>
    new HttpError(502, "GitHub could not confirm your account. Please try again.", reason);

const send = async (url: string, init: RequestInit): Promise<Response> => {
    try {
        return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
        throw failed(`${new URL(url).host} is unreachable`);
    }
};

/** Trades the one-time code from GitHub's redirect for the account that signed in. */
export const fetchGithubAccount = async (link: LinkConfig, code: string): Promise<GithubAccount> => {
    const tokenResponse = await send(TOKEN_URL, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
            client_id: link.GitHubClientId,
            client_secret: link.GitHubClientSecret,
            code,
            redirect_uri: githubCallbackUrl(link),
        }),
    });
    // GitHub answers a refused code with 200 and an `error` field.
    const token = (await tokenResponse.json().catch(() => null)) as {
        access_token?: unknown;
        error?: unknown;
    } | null;
    if (!tokenResponse.ok || typeof token?.access_token !== "string" || token.access_token.length === 0) {
        throw failed(
            typeof token?.error === "string"
                ? `GitHub refused the code: ${token.error}`
                : `GitHub answered ${tokenResponse.status} without a token`,
        );
    }

    const userResponse = await send(USER_URL, {
        headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${token.access_token}`,
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "DevLeaderboard",
        },
    });
    if (!userResponse.ok) throw failed(`GitHub answered ${userResponse.status} for the profile`);

    const user = (await userResponse.json().catch(() => null)) as { login?: unknown; id?: unknown } | null;
    if (
        typeof user?.login !== "string" ||
        !LOGIN.test(user.login) ||
        typeof user.id !== "number" ||
        !Number.isSafeInteger(user.id) ||
        user.id <= 0
    ) {
        throw failed("GitHub sent an unexpected profile");
    }
    return { login: user.login, id: user.id };
};
