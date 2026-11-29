import type { ReactNode } from "react";
import { cn } from "@/shared/lib/cn";

interface ContributorLinkProps {
    login: string;
    avatarUrl: string;
    /** Classes for the avatar image (size, background). */
    avatarClassName?: string;
    /** Classes for the login text (size, weight, color). */
    nameClassName?: string;
    className?: string;
    /** Adds a small "you" marker for the signed-in contributor. */
    isYou?: boolean;
    /** Adds an "Alumni" marker for members holding the Alumni role. */
    isAlumni?: boolean;
}

/** Every login on the board is a GitHub account, so its profile lives at github.com/<login>. */
const githubProfileUrl = (login: string): string =>
    `https://github.com/${encodeURIComponent(login)}`;

/**
 * Avatar + login, linked to the contributor's GitHub profile. Opens in a new
 * tab so the visitor keeps their place (page, period, scope) on the board.
 */
export const ContributorLink = ({
    login,
    avatarUrl,
    avatarClassName,
    nameClassName,
    className,
    isYou = false,
    isAlumni = false,
}: ContributorLinkProps): ReactNode => (
    <a
        href={githubProfileUrl(login)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`${login}${isYou ? " (you)" : ""}${isAlumni ? " (alumni)" : ""} on GitHub (opens in a new tab)`}
        className={cn(
            "group flex min-w-0 items-center gap-3 rounded-md",
            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500",
            className,
        )}
    >
        <img
            src={avatarUrl}
            alt=""
            loading="lazy"
            className={cn("size-8 shrink-0 rounded-full object-cover", avatarClassName)}
        />
        <span
            className={cn(
                "min-w-0 truncate underline-offset-2 group-hover:underline",
                nameClassName,
            )}
        >
            {login}
        </span>
        {isYou && (
            <span className="shrink-0 rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-bold text-warning">
                you
            </span>
        )}
        {isAlumni && (
            <span className="shrink-0 rounded-full bg-accent-600/10 px-1.5 py-0.5 text-[10px] font-bold text-accent-600">
                Alumni
            </span>
        )}
    </a>
);
