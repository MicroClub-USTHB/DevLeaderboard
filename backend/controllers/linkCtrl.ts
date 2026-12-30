import { randomBytes } from "node:crypto";
import type { CookieOptions, Request, RequestHandler, Response } from "express";
import { config } from "../config/config.js";
import type { LinkConfig } from "../config/schema.js";
import { logger } from "../lib/logger.js";
import { readCookie, seal, unseal } from "../lib/signedCookie.js";
import { HttpError } from "../middleware/errorHandler.js";
import { fetchGithubAccount, githubAuthorizeUrl } from "../services/link/githubSignIn.js";
import {
    authorizeUrl,
    exchangeCode,
    findLinkedGithub,
    saveVerifiedGithub,
    type Member,
} from "../services/link/mcidLink.js";
import { addMemberToSnapshots } from "../services/leaderboard/memberSync.js";
import { invalidateDevRoster } from "../services/roster/devRoster.js";

const STATE_COOKIE = "lb_state";
const GITHUB_STATE_COOKIE = "lb_gh_state";
const SESSION_COOKIE = "lb_session";
const STATE_TTL_MS = 10 * 60_000;
// Keep the browser session aligned with MCID's 30-day SSO session; /link/me
// below slides it forward on every visit so active members stay signed in.
const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;

const failureReason = (error: unknown): string =>
    (error instanceof HttpError ? error.reason : undefined) ?? String(error);

const requireLink = (): LinkConfig => {
    if (config.Link === undefined) {
        throw new HttpError(503, "Linking your GitHub is not set up on this server.");
    }
    return config.Link;
};

const cookieOptions = (link: LinkConfig, maxAgeMs: number): CookieOptions => ({
    httpOnly: true,
    sameSite: "lax",
    secure: link.PublicUrl.startsWith("https://"),
    path: "/",
    maxAge: maxAgeMs,
});

// The Dev tab, where the link panel lives: where sign-in lands when the return path is
// missing or lost (the state cookie expired), so the panel can show the error.
const DEV_TAB = "/?scope=dev";

/** Only a same-site path may be returned to; anything else falls back to the Dev tab. */
export const safeReturnPath = (value: unknown): string => {
    if (typeof value !== "string") return DEV_TAB;
    if (value.length === 0 || value.length > 500) return DEV_TAB;
    if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return DEV_TAB;
    if (/[\u0000-\u001f]/.test(value)) return DEV_TAB;
    return value;
};

const backTo = (link: LinkConfig, returnTo: string, extra: Record<string, string>): string => {
    const url = new URL(returnTo, link.PublicUrl);
    for (const [key, value] of Object.entries(extra)) url.searchParams.set(key, value);
    return url.toString();
};

const readSession = (req: Request, link: LinkConfig): Member | null =>
    unseal<Member>(readCookie(req.headers.cookie, SESSION_COOKIE), link.SessionSecret);

const setSessionCookie = (res: Response, link: LinkConfig, member: Member): void => {
    res.cookie(
        SESSION_COOKIE,
        seal({ ...member }, SESSION_TTL_MS, link.SessionSecret),
        cookieOptions(link, SESSION_TTL_MS),
    );
};

export const login: RequestHandler = (req, res) => {
    const link = requireLink();
    const state = randomBytes(24).toString("base64url");
    const returnTo = safeReturnPath(req.query.return);

    res.cookie(
        STATE_COOKIE,
        seal({ state, returnTo }, STATE_TTL_MS, link.SessionSecret),
        cookieOptions(link, STATE_TTL_MS),
    );
    res.redirect(302, authorizeUrl(link, state));
};

export const callback: RequestHandler = async (req, res) => {
    const link = requireLink();
    const stored = unseal<{ state: string; returnTo: string }>(
        readCookie(req.headers.cookie, STATE_COOKIE),
        link.SessionSecret,
    );
    // The state is single-use whatever the outcome.
    res.clearCookie(STATE_COOKIE, { path: "/" });

    const returnTo = safeReturnPath(stored?.returnTo);
    const fail = (reason: string): void => {
        res.redirect(302, backTo(link, returnTo, { link_error: reason }));
    };

    if (typeof req.query.error === "string") return fail("denied");

    const code = typeof req.query.code === "string" ? req.query.code : null;
    const state = typeof req.query.state === "string" ? req.query.state : null;
    // A missing or different state means the callback was not started here.
    if (stored === null || code === null || state === null || stored.state !== state) {
        return fail("invalid_state");
    }

    try {
        const member = await exchangeCode(link, code);
        setSessionCookie(res, link, member);
        res.redirect(302, backTo(link, returnTo, { link: "1" }));
    } catch {
        fail("sign_in_failed");
    }
};

export const logout: RequestHandler = (_req, res: Response) => {
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.status(204).end();
};

/** Who is signed in and which GitHub account they already linked. */
export const me: RequestHandler = async (req, res) => {
    const link = config.Link;
    if (link === undefined) {
        res.json({ enabled: false, member: null, github: null });
        return;
    }

    const member = readSession(req, link);
    if (member === null) {
        res.json({ enabled: true, member: null, github: null });
        return;
    }

    // Refresh the signed cookie so visiting the Dev tab extends the session.
    setSessionCookie(res, link, member);

    const github = await findLinkedGithub(link, member.id);
    res.json({ enabled: true, member: { name: member.name }, github });
};

interface GithubState extends Record<string, unknown> {
    state: string;
    returnTo: string;
    /** The member who started, so a session switched mid-way cannot take the account. */
    memberId: string;
}

/** Step two, after MCID: the member signs in with GitHub to prove the account is theirs. */
export const githubLogin: RequestHandler = (req, res) => {
    const link = requireLink();
    const returnTo = safeReturnPath(req.query.return);

    const member = readSession(req, link);
    if (member === null) {
        res.redirect(302, backTo(link, returnTo, { link_error: "signed_out" }));
        return;
    }

    const state = randomBytes(24).toString("base64url");
    res.cookie(
        GITHUB_STATE_COOKIE,
        seal({ state, returnTo, memberId: member.id }, STATE_TTL_MS, link.SessionSecret),
        cookieOptions(link, STATE_TTL_MS),
    );
    res.redirect(302, githubAuthorizeUrl(link, state));
};

/** Saves the login GitHub returns, never one the member typed, as a verified link in MCID. */
export const githubCallback: RequestHandler = async (req, res) => {
    const link = requireLink();
    const stored = unseal<GithubState>(
        readCookie(req.headers.cookie, GITHUB_STATE_COOKIE),
        link.SessionSecret,
    );
    // The state is single-use whatever the outcome.
    res.clearCookie(GITHUB_STATE_COOKIE, { path: "/" });

    const returnTo = safeReturnPath(stored?.returnTo);
    const fail = (reason: string): void => {
        res.redirect(302, backTo(link, returnTo, { link_error: reason }));
    };

    const state = typeof req.query.state === "string" ? req.query.state : null;
    // A missing or different state means the callback was not started here.
    if (stored === null || state === null || stored.state !== state) return fail("invalid_state");
    if (typeof req.query.error === "string") return fail("github_denied");

    const code = typeof req.query.code === "string" ? req.query.code : null;
    if (code === null) return fail("invalid_state");

    const member = readSession(req, link);
    if (member === null || member.id !== stored.memberId) return fail("signed_out");

    let account;
    try {
        account = await fetchGithubAccount(link, code);
    } catch (error) {
        logger.warn("GitHub sign-in failed", { reason: failureReason(error) });
        return fail("github_failed");
    }

    try {
        await saveVerifiedGithub(link, member.id, account);
    } catch (error) {
        logger.warn("could not save the verified GitHub link in MCID", { reason: failureReason(error) });
        const status = error instanceof HttpError ? error.status : 0;
        return fail(status === 409 ? "github_taken" : status === 404 ? "not_in_server" : "link_failed");
    }

    invalidateDevRoster();
    // Fetch only this member's activity if the stored snapshots lack them; runs after the reply.
    void addMemberToSnapshots(account.login);
    res.redirect(302, backTo(link, returnTo, { link: "github" }));
};
