import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Trophy } from "lucide-react";
import type { DeveloperOfTheMonth as Developer } from "@/shared/api/types";
import { formatMonth, formatNumber } from "@/shared/lib/format";

interface DeveloperOfTheMonthProps {
    developer: Developer;
    /** Called when the visitor opens the ranking of the month that was won. */
    onOpenRanking: () => void;
}

/**
 * Last month's best Dev member, on one row above the rankings. The score and a
 * button to that month's ranking sit on the right from `lg` up. Below that there
 * is no room for them beside a long login, so the whole row is the link.
 */
export const DeveloperOfTheMonth = ({
    developer,
    onOpenRanking,
}: DeveloperOfTheMonthProps): ReactNode => {
    const { login, avatarUrl, score, from, to } = developer;
    const month = formatMonth(from);
    const points = formatNumber(score);
    const ranking = new URLSearchParams({ scope: "dev", period: "custom", from, to });

    return (
        <section
            aria-label="Developer of the month"
            className="relative flex items-center gap-3.5 rounded-2xl border border-line bg-surface px-3.5 py-3.5 sm:gap-[1.125rem] sm:px-5"
        >
            <span className="relative shrink-0">
                <img
                    src={avatarUrl}
                    alt=""
                    className="size-15 rounded-full border-3 border-award object-cover p-[3px] sm:size-16"
                />
                <span className="absolute right-0 bottom-0 grid size-6 place-items-center rounded-full bg-award text-navy ring-3 ring-surface">
                    <Trophy size={13} strokeWidth={2.4} aria-hidden />
                </span>
            </span>

            <div className="min-w-0 flex-1">
                <p className="truncate font-display text-xl font-extrabold leading-[1.2] tracking-[-0.025em] sm:text-2xl">
                    {login}
                </p>
                <p className="text-sm text-ink-muted">Developer of the month</p>
                <p className="text-sm font-semibold tabular lg:hidden">
                    {month}, {points} points
                </p>
            </div>

            <p className="hidden shrink-0 font-display text-[1.1875rem] font-bold tracking-[-0.015em] tabular lg:block">
                {points} points in {month}
            </p>

            <Link
                to={{ search: ranking.toString() }}
                replace
                onClick={onOpenRanking}
                className="absolute inset-0 rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 lg:static lg:shrink-0 lg:rounded-lg lg:border lg:border-line lg:px-4 lg:py-2.5 lg:text-sm lg:font-semibold lg:hover:bg-overlay"
            >
                <span className="sr-only lg:not-sr-only">See {month}'s ranking</span>
            </Link>
        </section>
    );
};
