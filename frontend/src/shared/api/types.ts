/**
 * DTOs mirroring the backend's JSON responses.
 *
 * These are hand-written on purpose: the API is small and stable, and
 * generated clients add a build step without catching more than these do.
 * Every field here has been verified against a live backend response.
 */

/** `global` is everyone who contributed; `dev` is the Dev department only. */
export const SCOPES = ["global", "dev"] as const;
export type Scope = (typeof SCOPES)[number];

export type Period = "month" | "all" | "custom";

export const PERIODS: readonly Period[] = ["month", "all", "custom"] as const;

/** One ranked contributor as stored in a snapshot. */
export interface LeaderboardEntry {
    key: string;
    login: string;
    avatarUrl: string;
    commits: number;
    pullRequests: number;
    reviews: number;
    issues: number;
    score: number;
    rank: number;
    /** Movement vs the ~24 h baseline (among Dev members on the Dev view); null = new. Absent for custom ranges and until a baseline exists. */
    rankChange?: number | null;
    /** True when the member linked after the last full refresh: counted from the contribution graph, not the repository scan. */
    approximate?: boolean;
}

/** 200 response of GET /leaderboard/:org — served from Mongo, never GitHub. */
export interface LeaderboardSnapshot {
    org: string;
    period: Period;
    /** `""` for fixed periods; `YYYY-MM-DD_YYYY-MM-DD` for a custom range. */
    rangeKey: string;
    generatedAt: string;
    windowFrom: string;
    windowTo: string;
    /**
     * Only on `all`, when the newer month snapshot raised or added rows: those
     * rows count activity up to this `windowTo`, later than the board's own.
     * `updatedAt` moves on every write to the month document, even one that
     * keeps `generatedAt` (a member merged in by memberSync).
     */
    monthFloor?: { generatedAt: string; windowTo: string; updatedAt: string };
    /** Board size before a `q` filter; `total` is the number of matches. */
    boardTotal: number;
    total: number;
    count: number;
    entries: LeaderboardEntry[];
}

export const ACTIVITY_TYPES = ["commit", "pull_request", "review", "issue"] as const;

export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export type ActivityAction =
    | "committed"
    | "opened"
    | "merged"
    | "closed"
    | "reviewed"
    | "approved"
    | "changes_requested";

/** One public event in a contributor's recent activity. */
export interface ContributorActivityEvent {
    type: ActivityType;
    action: ActivityAction;
    /** `owner/repo` on GitHub. */
    repo: string;
    /** Commit subject, or PR/issue title. */
    title: string;
    number?: number;
    url: string;
    occurredAt: string;
}

interface ContributorActivityBase {
    org: string;
    login: string;
    /** The period the events belong to; may be `month` for an all-time fallback. */
    period: Period;
    rangeKey: string;
}

export interface ContributorActivityCollected extends ContributorActivityBase {
    available: true;
    generatedAt: string;
    windowFrom: string;
    windowTo: string;
    /** Newest first. */
    events: ContributorActivityEvent[];
}

/** A snapshot exists but its activity details were collected before this feature. */
export interface ContributorActivityPending extends ContributorActivityBase {
    available: false;
    events: [];
}

export type ContributorActivity = ContributorActivityCollected | ContributorActivityPending;

/** 202 response — the schedule has not produced a snapshot yet. */
export interface NoSnapshotYet {
    org: string;
    period: Period;
    rangeKey: string;
    message: string;
}

export type LeaderboardResult = LeaderboardSnapshot | NoSnapshotYet;

/** Narrow helper: a 202 payload has no entries, a 200 payload does. */
export const hasSnapshot = (result: LeaderboardResult): result is LeaderboardSnapshot =>
    "entries" in result;

export interface ScoreWeights {
    Commit: number;
    PullRequest: number;
    Review: number;
    Issue: number;
}

export interface SnapshotSummary {
    period: Period;
    rangeKey: string;
    orgCreatedAt: string;
    windowFrom: string;
    windowTo: string;
    generatedAt: string;
}

/** GET /leaderboard/:org/meta */
export interface LeaderboardMeta {
    org: string;
    orgCreatedAt: string | null;
    scoreWeights: ScoreWeights;
    snapshots: SnapshotSummary[];
}

/** Field-level validation issue attached to a 400. */
export interface ValidationIssue {
    path: string;
    message: string;
}

/** The only error shape the backend emits: { error, details? }. */
export interface ErrorBody {
    error: string;
    details?: ValidationIssue[];
}
