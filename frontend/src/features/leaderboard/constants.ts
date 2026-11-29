import type { AlumniMode, Period, Scope } from "@/shared/api/types";

export const DEFAULT_PERIOD: Period = "month";
export const DEFAULT_SCOPE: Scope = "global";

/**
 * Rows per page. The API caps `limit` at 100; paging through `offset` lets the
 * UI reach every contributor even when an organization exceeds that cap.
 */
export const PAGE_SIZE = 20;

/** Mirrors the backend's cap so the picker rejects oversized ranges locally. */
export const MAX_CUSTOM_DAYS = 366;

export const PERIOD_LABELS: Record<Period, string> = {
    month: "This month",
    all: "All time",
    custom: "Custom range",
};

export const SCOPE_LABELS: Record<Scope, string> = {
    global: "Global",
    dev: "Dev department",
};

export const DEFAULT_ALUMNI_MODE: AlumniMode = "include";

export const ALUMNI_LABELS: Record<AlumniMode, string> = {
    include: "All",
    exclude: "Current members",
    only: "Alumni only",
};

/**
 * How the table is laid out: `paged` shows `PAGE_SIZE` rows with page buttons,
 * `all` shows the whole board in one scrollable list (`?view=all`).
 */
export const VIEW_MODES = ["paged", "all"] as const;
export type ViewMode = (typeof VIEW_MODES)[number];
export const DEFAULT_VIEW_MODE: ViewMode = "paged";

export const VIEW_MODE_LABELS: Record<ViewMode, string> = {
    paged: `${PAGE_SIZE} per page`,
    all: "Show all",
};
