import type { LinkConfig } from "../../config/schema.js";
import { HttpError } from "../../middleware/errorHandler.js";
import type { GithubAccount } from "./githubSignIn.js";

export interface Member extends Record<string, unknown> {
    id: string;
    name: string;
}

interface RawMember {
    id: string;
    username: string;
    globalName: string | null;
    displayName: string | null;
    preferredName: string | null;
}

const TIMEOUT_MS = 10_000;

const call = async (
    link: LinkConfig,
    path: string,
    init: { method?: "GET" | "POST" | "PUT"; body?: string; headers?: Record<string, string> } = {},
): Promise<Response> => {
    try {
        return await fetch(`${link.Url}${path}`, {
            method: init.method ?? "GET",
            body: init.body,
            headers: { "X-API-Key": link.ApiKey, ...init.headers },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        throw new HttpError(
            502,
            "MCID is unreachable right now. Please try again in a moment.",
            "MCID is unreachable",
        );
    }
};

export const callbackUrl = (link: LinkConfig): string => `${link.PublicUrl}/api/auth/callback`;

export const authorizeUrl = (link: LinkConfig, state: string): string => {
    const params = new URLSearchParams({
        client_id: link.ProjectId,
        redirect_uri: callbackUrl(link),
        server_id: link.ServerId,
        state,
    });
    return `${link.Url}/auth/sso/authorize?${params.toString()}`;
};

/** Trades the one-time code from the redirect for the member who signed in. */
export const exchangeCode = async (link: LinkConfig, code: string): Promise<Member> => {
    const response = await call(link, "/auth/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            clientId: link.ProjectId,
            code,
            redirectUri: callbackUrl(link),
        }),
    });

    if (!response.ok) throw new HttpError(401, "Sign-in expired. Please sign in again.");

    const { member } = (await response.json()) as { member: RawMember };
    return {
        id: member.id,
        name: member.preferredName ?? member.displayName ?? member.globalName ?? member.username,
    };
};

/**
 * Saves the GitHub account the member just signed in with as a verified link. MCID
 * replaces another member's unverified link to the same login, and refuses (409) an
 * account someone else already verified. Needs the verify_identities scope.
 */
export const saveVerifiedGithub = async (
    link: LinkConfig,
    memberId: string,
    account: GithubAccount,
): Promise<void> => {
    const path =
        `/servers/${encodeURIComponent(link.ServerId)}` +
        `/members/${encodeURIComponent(memberId)}/identities/github`;
    const response = await call(link, path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: account.login, externalId: String(account.id) }),
    });
    if (response.ok) return;

    const reason = `MCID answered ${response.status}`;
    switch (response.status) {
        case 409:
            throw new HttpError(409, "That GitHub account is already verified by another member.", reason);
        case 404:
            throw new HttpError(404, "MCID did not find you in the club server.", reason);
        case 429:
            throw new HttpError(429, "Too many attempts. Please wait a moment and try again.", reason);
        default:
            throw new HttpError(502, "Linking is unavailable right now. Please try again later.", reason);
    }
};

export interface LinkedGithub {
    login: string;
    /** False for a username typed in the old form: it no longer counts on the Dev list. */
    verified: boolean;
}

/** The GitHub account this member already linked, if any. Never throws. */
export const findLinkedGithub = async (
    link: LinkConfig,
    memberId: string,
): Promise<LinkedGithub | null> => {
    try {
        const response = await call(link, "/identities?provider=github");
        if (!response.ok) return null;

        const { identities } = (await response.json()) as {
            identities: Array<{ memberId: string; handle: string; verified?: boolean }>;
        };
        const identity = identities.find((entry) => entry.memberId === memberId);
        return identity === undefined
            ? null
            : { login: identity.handle, verified: identity.verified === true };
    } catch {
        return null;
    }
};
