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
    /**
     * When provided the chip becomes a button that opens the activity drawer
     * instead of navigating to the GitHub profile (the drawer links there).
     */
    onSelect?: () => void;
}

/** Every login on the board is a GitHub account, so its profile lives at github.com/<login>. */
const githubProfileUrl = (login: string): string =>
    `https://github.com/${encodeURIComponent(login)}`;

/**
 * Avatar + login. On the board it opens the contributor's recent activity;
 * inside the drawer it is still a plain GitHub profile link.
 */
export const ContributorLink = ({
    login,
    avatarUrl,
    avatarClassName,
    nameClassName,
    className,
    isYou = false,
    onSelect,
}: ContributorLinkProps): ReactNode => {
    const content = (
        <>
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
        </>
    );

    const classes = cn(
        "group flex min-w-0 items-center gap-3 rounded-md",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500",
        className,
    );

    if (onSelect !== undefined) {
        return (
            <button
                type="button"
                onClick={(event) => {
                    // The whole row is also clickable; one open is enough.
                    event.stopPropagation();
                    onSelect();
                }}
                aria-haspopup="dialog"
                aria-label={`${login}${isYou ? " (you)" : ""}: view recent activity`}
                className={cn(classes, "cursor-pointer text-left")}
            >
                {content}
            </button>
        );
    }

    return (
        <a
            href={githubProfileUrl(login)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${login}${isYou ? " (you)" : ""} on GitHub (opens in a new tab)`}
            className={classes}
        >
            {content}
        </a>
    );
};
