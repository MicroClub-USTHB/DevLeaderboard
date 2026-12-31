import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { AlertTriangle, CheckCircle2, LogIn, ShieldCheck } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { useToast } from "@/shared/ui/toastContext";
import { useLinkStatus, useSignOut } from "../api";

const ERROR_MESSAGES: Record<string, string> = {
    denied: "Sign-in was cancelled.",
    invalid_state: "That sign-in link expired. Please try again.",
    sign_in_failed: "MCID could not sign you in. Please try again.",
    signed_out: "Your MCID sign-in ended. Sign in again, then verify with GitHub.",
    github_denied: "GitHub sign-in was cancelled.",
    github_failed: "GitHub could not confirm your account. Please try again.",
    github_taken: "That GitHub account is already verified by another member.",
    not_in_server: "MCID did not find you in the club server.",
    link_failed: "Linking is unavailable right now. Please try again later.",
};

/** Sign-in leaves the site, so come back to this exact view minus our own markers. */
const returnPath = (pathname: string, search: string): string => {
    const params = new URLSearchParams(search);
    params.delete("link");
    params.delete("link_error");
    const query = params.toString();
    return query.length > 0 ? `${pathname}?${query}` : pathname;
};

/**
 * "Don't see yourself?" on the Dev tab: sign in with MCID, then with GitHub, so
 * MCID stores the GitHub account as verified for the Dev department. A username
 * typed before GitHub sign-in existed is shown as not verified. Hidden when the
 * server has no MCID sign-in configured.
 */
export const LinkGithubPanel = (): ReactNode => {
    const status = useLinkStatus();
    const signOut = useSignOut();
    const toast = useToast();
    const location = useLocation();
    const [searchParams, setSearchParams] = useSearchParams();
    // The callbacks return with ?link=1 (MCID), ?link=github (GitHub) or ?link_error=….
    // Both are read once, on mount: the effect below drops them before the status loads.
    const [error] = useState<string | null>(() => {
        const code = searchParams.get("link_error");
        // Own keys only: "__proto__" or "constructor" would return an object, not a message.
        return code !== null && Object.hasOwn(ERROR_MESSAGES, code) ? ERROR_MESSAGES[code] : null;
    });
    const [justVerified] = useState(() => searchParams.get("link") === "github");
    const toasted = useRef(false);

    // Drop the marker so a refresh does not repeat it.
    useEffect(() => {
        if (!searchParams.has("link") && !searchParams.has("link_error")) return;
        const params = new URLSearchParams(searchParams);
        params.delete("link");
        params.delete("link_error");
        setSearchParams(params, { replace: true });
    }, [searchParams, setSearchParams]);

    const github = status.data?.enabled === true ? status.data.github : null;
    useEffect(() => {
        if (!justVerified || toasted.current || github?.verified !== true) return;
        toasted.current = true;
        toast(`Verified @${github.login}. You show up once you hold the Dev role.`, "success");
    }, [justVerified, github, toast]);

    if (status.data === undefined || !status.data.enabled) return null;
    const { member } = status.data;

    const back = (): string => encodeURIComponent(returnPath(location.pathname, location.search));
    const signIn = (): void => {
        window.location.assign(`/api/auth/login?return=${back()}`);
    };
    const signInWithGithub = (): void => {
        window.location.assign(`/api/auth/github/login?return=${back()}`);
    };

    const signOutButton = (
        <Button
            variant="ghost"
            size="sm"
            loading={signOut.isPending}
            onClick={() => signOut.mutate()}
        >
            Sign out
        </Button>
    );

    return (
        <section
            aria-label="Link your GitHub"
            className="rounded-xl border border-line bg-surface p-4 sm:p-5"
        >
            {member === null ? (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                        <h2 className="text-sm font-semibold">Don&apos;t see yourself here?</h2>
                        <p className="mt-1 text-sm text-ink-muted">
                            Sign in with MCID, then with GitHub, to join the Dev list.
                        </p>
                    </div>
                    <Button onClick={signIn}>
                        <LogIn size={16} aria-hidden />
                        Sign in to link GitHub
                    </Button>
                </div>
            ) : github?.verified === true ? (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-2">
                        <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" aria-hidden />
                        <div>
                            <h2 className="text-sm font-semibold">
                                Linked as <span className="font-mono">@{github.login}</span>
                            </h2>
                            <p className="mt-1 text-sm text-ink-muted">
                                Signed in as {member.name}. You appear in the Dev list while you hold
                                the Dev role. It can take a few minutes to show. Renamed your GitHub
                                account? Verify again to update it.
                            </p>
                        </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                        {signOutButton}
                        <Button variant="secondary" size="sm" onClick={signInWithGithub}>
                            <ShieldCheck size={16} aria-hidden />
                            Verify again
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-2">
                        {github !== null && (
                            <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warning" aria-hidden />
                        )}
                        <div>
                            <h2 className="text-sm font-semibold">
                                {github !== null ? (
                                    <>
                                        Verify <span className="font-mono">@{github.login}</span>
                                    </>
                                ) : (
                                    "Link your GitHub"
                                )}
                            </h2>
                            <p className="mt-1 text-sm text-ink-muted">
                                {github !== null
                                    ? "This username was typed, not verified, so it doesn't count on the Dev list. Sign in with GitHub to verify it, or to link the account you sign in with."
                                    : `Signed in as ${member.name}. Sign in with GitHub to link your account.`}
                            </p>
                        </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                        {signOutButton}
                        <Button onClick={signInWithGithub}>
                            <ShieldCheck size={16} aria-hidden />
                            {github !== null ? "Verify with GitHub" : "Sign in with GitHub"}
                        </Button>
                    </div>
                </div>
            )}
            {error !== null && (
                <p role="alert" className="mt-3 text-sm text-danger">
                    {error}
                </p>
            )}
        </section>
    );
};
