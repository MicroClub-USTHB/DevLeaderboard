import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
    CircleDot,
    Clock3,
    ExternalLink,
    Eye,
    GitCommitHorizontal,
    GitPullRequest,
    Lock,
    RefreshCw,
    X,
} from "lucide-react";
import type {
    ActivityType,
    ContributorActivityEvent,
    LeaderboardEntry,
    Period,
} from "@/shared/api/types";
import { cn } from "@/shared/lib/cn";
import { formatDate, formatDateTime, formatNumber, formatRelativeTime } from "@/shared/lib/format";
import { Button } from "@/shared/ui/Button";
import { useContributorActivity } from "../api";
import { PERIOD_LABELS } from "../constants";
import { ApproximateMark } from "./ApproximateMark";

type Filter = "all" | ActivityType;

interface ContributorActivityDrawerProps {
    org: string;
    entry: LeaderboardEntry;
    period: Period;
    /** Only set for a custom range. */
    from?: string;
    to?: string;
    onClose: () => void;
}

const FILTERS: readonly { value: Filter; label: string }[] = [
    { value: "all", label: "All" },
    { value: "commit", label: "Commits" },
    { value: "pull_request", label: "PRs" },
    { value: "review", label: "Reviews" },
    { value: "issue", label: "Issues" },
];

const shortRepo = (repo: string): string => repo.split("/").at(-1) ?? repo;

const actionLabel = (event: ContributorActivityEvent): string => {
    if (event.type === "commit") return "Committed to";
    if (event.type === "pull_request") {
        if (event.action === "merged") return "Merged a pull request in";
        if (event.action === "closed") return "Closed a pull request in";
        return "Opened a pull request in";
    }
    if (event.type === "review") {
        if (event.action === "approved") return "Approved a pull request in";
        if (event.action === "changes_requested") return "Requested changes in";
        return "Reviewed a pull request in";
    }
    return event.action === "closed" ? "Closed an issue in" : "Opened an issue in";
};

const iconFor = (type: ActivityType): ReactNode => {
    switch (type) {
        case "commit":
            return <GitCommitHorizontal size={16} aria-hidden />;
        case "pull_request":
            return <GitPullRequest size={16} aria-hidden />;
        case "review":
            return <Eye size={16} aria-hidden />;
        case "issue":
            return <CircleDot size={16} aria-hidden />;
    }
};

const toneFor: Record<ActivityType, string> = {
    commit: "bg-accent-100 text-accent-700 dark:bg-accent-200",
    pull_request: "bg-success-soft text-success",
    review: "bg-warning/10 text-warning",
    issue: "bg-danger-soft text-danger",
};

const dayKey = (iso: string): string => iso.slice(0, 10);

const dayLabel = (key: string): string => {
    const today = new Date().toISOString().slice(0, 10);
    if (key === today) return "Today";
    return formatDate(`${key}T00:00:00.000Z`);
};

/**
 * Right-side activity panel: what this person actually did in the selected
 * window. Rendered in a portal so the board's table overflow cannot clip it.
 */
export const ContributorActivityDrawer = ({
    org,
    entry,
    period,
    from,
    to,
    onClose,
}: ContributorActivityDrawerProps): ReactNode => {
    const titleId = useId();
    const descriptionId = useId();
    const closeRef = useRef<HTMLButtonElement>(null);
    const [filter, setFilter] = useState<Filter>("all");

    const total =
        entry.commits + entry.pullRequests + entry.reviews + entry.issues;
    const activity = useContributorActivity(
        { org, login: entry.login, period, from, to },
        total > 0,
    );

    const data = activity.data;
    const available = data !== undefined && data.available;
    const events = useMemo(
        () => (data !== undefined && data.available ? data.events : []),
        [data],
    );

    const counts = useMemo(() => {
        const byType: Record<ActivityType, number> = {
            commit: 0,
            pull_request: 0,
            review: 0,
            issue: 0,
        };
        for (const event of events) byType[event.type] += 1;
        return { all: events.length, ...byType };
    }, [events]);

    const visibleEvents = useMemo(
        () => (filter === "all" ? events : events.filter((event) => event.type === filter)),
        [events, filter],
    );

    const groups = useMemo(() => {
        const byDay = new Map<string, ContributorActivityEvent[]>();
        for (const event of visibleEvents) {
            const key = dayKey(event.occurredAt);
            const bucket = byDay.get(key) ?? [];
            bucket.push(event);
            byDay.set(key, bucket);
        }
        return [...byDay.entries()];
    }, [visibleEvents]);

    // Focus the panel on open, restore the trigger on close, and keep Tab from
    // wandering back into the page behind the modal.
    useEffect(() => {
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        closeRef.current?.focus();

        return () => previous?.focus();
    }, []);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === "Escape") {
                onClose();
                return;
            }
            if (event.key !== "Tab") return;

            const panel = document.getElementById(titleId);
            if (panel === null) return;
            const focusable = panel.querySelectorAll<HTMLElement>(
                'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
            );
            if (focusable.length === 0) return;

            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };

        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [onClose, titleId]);

    useEffect(() => {
        const previous = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => {
            document.body.style.overflow = previous;
        };
    }, []);

    const windowLabel =
        available && data !== undefined
            ? `${formatDate(data.windowFrom)} – ${formatDate(data.windowTo)}`
            : PERIOD_LABELS[period];

    return createPortal(
        <div className="fixed inset-0 z-50">
            <div
                className="drawer-backdrop absolute inset-0 bg-navy/55"
                onClick={onClose}
                aria-hidden
            />

            <section
                id={titleId}
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${titleId}-title`}
                aria-describedby={descriptionId}
                className="drawer-panel absolute inset-y-0 right-0 flex w-full max-w-[30rem] flex-col border-l border-line bg-surface shadow-2xl"
            >
                <header className="border-b border-line px-5 pb-5 pt-4">
                    <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                            <img
                                src={entry.avatarUrl}
                                alt=""
                                className="size-12 shrink-0 rounded-full bg-overlay object-cover"
                            />
                            <div className="min-w-0">
                                <p className="text-[11px] font-semibold uppercase tracking-[0.13em] text-ink-faint">
                                    Recent activity
                                </p>
                                <h2
                                    id={`${titleId}-title`}
                                    className="truncate font-display text-xl font-bold leading-tight tracking-[-0.03em]"
                                >
                                    @{entry.login}
                                </h2>
                                <p className="mt-0.5 text-xs text-ink-muted">
                                    Rank #{entry.rank} · {formatNumber(entry.score)} pts
                                </p>
                            </div>
                        </div>
                        <button
                            ref={closeRef}
                            type="button"
                            onClick={onClose}
                            aria-label="Close contributor activity"
                            className="grid size-9 shrink-0 place-items-center rounded-lg border border-line text-ink-muted transition-colors hover:bg-overlay hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
                        >
                            <X size={17} aria-hidden />
                        </button>
                    </div>

                    <p id={descriptionId} className="mt-3 text-xs text-ink-faint">
                        {windowLabel} · latest public work in {org}
                    </p>

                    <dl className="mt-4 grid grid-cols-4 gap-2 rounded-lg border border-line bg-canvas/60 px-2 py-2.5 text-center">
                        {(
                            [
                                ["Commits", entry.commits],
                                ["PRs", entry.pullRequests],
                                ["Reviews", entry.reviews],
                                ["Issues", entry.issues],
                            ] as const
                        ).map(([label, value]) => (
                            <div key={label}>
                                <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-faint">
                                    {label}
                                </dt>
                                <dd className="mt-0.5 text-sm font-semibold text-ink tabular">
                                    {formatNumber(value)}
                                </dd>
                            </div>
                        ))}
                    </dl>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <a
                            href={`https://github.com/${encodeURIComponent(entry.login)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-xs font-semibold text-ink-muted transition-colors hover:bg-overlay hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
                        >
                            GitHub profile
                            <ExternalLink size={13} aria-hidden />
                        </a>
                        {entry.approximate === true && (
                            <span className="inline-flex items-center gap-1 text-xs text-warning">
                                <ApproximateMark />
                                approximate counts
                            </span>
                        )}
                    </div>
                </header>

                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                    {total === 0 ? (
                        <NoActivity
                            title="No activity in this window"
                            note="Switching to another time range may show older work."
                        />
                    ) : activity.isPending ? (
                        <ActivitySkeleton />
                    ) : activity.isError ? (
                        <div
                            role="alert"
                            className="rounded-xl border border-danger/30 bg-danger/10 p-4 text-center"
                        >
                            <p className="text-sm font-medium text-ink">
                                Couldn&apos;t load this activity
                            </p>
                            <p className="mt-1 text-xs text-ink-muted">
                                {activity.error instanceof Error
                                    ? activity.error.message
                                    : "Please try again."}
                            </p>
                            <Button
                                variant="secondary"
                                size="sm"
                                className="mt-3"
                                loading={activity.isFetching}
                                onClick={() => void activity.refetch()}
                            >
                                <RefreshCw size={14} aria-hidden />
                                Try again
                            </Button>
                        </div>
                    ) : !available ? (
                        <div className="rounded-xl border border-dashed border-line bg-canvas/50 px-4 py-8 text-center">
                            <span className="mx-auto flex size-10 items-center justify-center rounded-full bg-overlay text-ink-muted">
                                <Clock3 size={18} aria-hidden />
                            </span>
                            <h3 className="mt-3 text-sm font-semibold">
                                Activity details aren&apos;t collected yet
                            </h3>
                            <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-ink-muted">
                                This snapshot was built before detailed activity was stored.
                                The next leaderboard refresh will add it.
                            </p>
                        </div>
                    ) : events.length === 0 ? (
                        <NoActivity
                            title="No public activity to show"
                            note="Private repository work still counts in the score, but its names and titles stay hidden."
                        />
                    ) : (
                        <>
                            <p className="mb-2 text-[11px] text-ink-faint">
                                Latest events only (up to 10 per type). The totals above include
                                all work in this window.
                            </p>
                            <div
                                role="group"
                                aria-label="Filter activity by type"
                                className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-2"
                            >
                                {FILTERS.map((option) => {
                                    const count = counts[option.value];
                                    const active = filter === option.value;
                                    return (
                                        <button
                                            key={option.value}
                                            type="button"
                                            aria-pressed={active}
                                            aria-label={`${option.label}, ${count} ${count === 1 ? "event" : "events"}`}
                                            disabled={count === 0 && option.value !== "all"}
                                            onClick={() => setFilter(option.value)}
                                            className={cn(
                                                "shrink-0 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors",
                                                "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-500",
                                                "disabled:cursor-not-allowed disabled:opacity-45",
                                                active
                                                    ? "bg-accent-600 text-white"
                                                    : "bg-overlay text-ink-muted hover:text-ink",
                                            )}
                                        >
                                            {option.label}
                                            <span className="ml-1 opacity-70 tabular">{count}</span>
                                        </button>
                                    );
                                })}
                            </div>

                            {groups.length === 0 ? (
                                <NoActivity
                                    title={`No ${FILTERS.find((item) => item.value === filter)?.label.toLowerCase() ?? "activity"}`}
                                    note="Try another filter or time range."
                                />
                            ) : (
                                <div className="space-y-5">
                                    {groups.map(([day, dayEvents]) => (
                                        <section key={day} aria-label={dayLabel(day)}>
                                            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint">
                                                {dayLabel(day)}
                                            </h3>
                                            <ol className="space-y-3">
                                                {dayEvents.map((event) => (
                                                    <li
                                                        key={`${event.type}:${event.url}:${event.occurredAt}`}
                                                        className="flex gap-3"
                                                    >
                                                        <span
                                                            className={cn(
                                                                "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full",
                                                                toneFor[event.type],
                                                            )}
                                                        >
                                                            {iconFor(event.type)}
                                                        </span>
                                                        <div className="min-w-0 flex-1">
                                                            <p className="text-xs text-ink-faint">
                                                                {actionLabel(event)}{" "}
                                                                <span className="font-semibold text-ink-muted">
                                                                    {shortRepo(event.repo)}
                                                                </span>
                                                            </p>
                                                            <a
                                                                href={event.url}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                title={event.title}
                                                                className="mt-0.5 block text-sm font-medium leading-snug text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 line-clamp-2"
                                                            >
                                                                {event.title}
                                                            </a>
                                                            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-ink-faint">
                                                                {event.number !== undefined && (
                                                                    <span>#{event.number}</span>
                                                                )}
                                                                <time
                                                                    dateTime={event.occurredAt}
                                                                    title={formatDateTime(event.occurredAt)}
                                                                >
                                                                    {formatRelativeTime(event.occurredAt)}
                                                                </time>
                                                            </p>
                                                        </div>
                                                    </li>
                                                ))}
                                            </ol>
                                        </section>
                                    ))}
                                </div>
                            )}
                        </>
                    )}

                    <p className="mt-6 flex items-start gap-1.5 border-t border-line/70 pt-3 text-[11px] leading-relaxed text-ink-faint">
                        <Lock size={12} className="mt-0.5 shrink-0" aria-hidden />
                        Public repositories only. Private work is counted in the score but never
                        named here.
                    </p>
                </div>
            </section>
        </div>,
        document.body,
    );
};

const NoActivity = ({ title, note }: { title: string; note: string }): ReactNode => (
    <div className="rounded-xl border border-dashed border-line bg-canvas/50 px-4 py-8 text-center">
        <span className="mx-auto flex size-10 items-center justify-center rounded-full bg-overlay text-ink-muted">
            <GitCommitHorizontal size={18} aria-hidden />
        </span>
        <h3 className="mt-3 text-sm font-semibold">{title}</h3>
        <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-ink-muted">{note}</p>
    </div>
);

const ActivitySkeleton = (): ReactNode => (
    <div
        className="space-y-4"
        aria-busy
        aria-label="Loading contributor activity"
    >
        {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="flex gap-3">
                <div className="size-8 shrink-0 animate-pulse rounded-full bg-overlay" />
                <div className="flex-1 space-y-2">
                    <div className="h-2.5 w-32 animate-pulse rounded bg-overlay" />
                    <div className="h-3.5 w-full animate-pulse rounded bg-overlay" />
                    <div className="h-2.5 w-20 animate-pulse rounded bg-overlay" />
                </div>
            </div>
        ))}
    </div>
);
