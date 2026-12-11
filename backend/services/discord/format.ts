import type { SnapshotContributor } from "../leaderboard/types.js";
import { SPACER_NAME } from "./spacer.js";

/** One ranked board in the report (today, this month). */
export interface ReportBoard {
    title: string;
    /** Link to the same board on the site; empty leaves the title unlinked. */
    url: string;
    color: number;
    contributors: readonly SnapshotContributor[];
    limit: number;
    emptyText: string;
    /** Ends the summary line, e.g. "active today" in "5 active today · 80 commits". */
    activeLabel: string;
}

/** The JSON body Discord's "execute webhook" endpoint expects. */
export interface WebhookPayload {
    username: string;
    avatar_url?: string;
    allowed_mentions: { parse: string[] };
    content?: string;
    /** Files uploaded with the message (multipart), by their index in the upload. */
    attachments?: Array<{ id: number; filename: string }>;
    embeds: Array<{
        title?: string;
        url?: string;
        color: number;
        author?: { name: string; url?: string; icon_url?: string };
        description: string;
        image?: { url: string };
        footer?: { text: string };
        timestamp?: string;
    }>;
}

type Metric = "commits" | "pullRequests" | "reviews" | "issues";

const sum = (entries: readonly SnapshotContributor[], metric: Metric): number =>
    entries.reduce((total, entry) => total + entry[metric], 0);

/** Gold, silver and bronze for the podium; everyone else takes the board's color. */
const PODIUM_COLORS = [0xf1c40f, 0xbdc3c7, 0xcd7f32] as const;

/** Discord shows at most this many embeds in one message. */
export const MAX_EMBEDS = 10;

const countWord = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Only the non-zero counts, in words: "56 commits · 10 PRs". */
const countsOf = (entry: Pick<SnapshotContributor, Metric>): string =>
    [
        entry.commits > 0 ? countWord(entry.commits, "commit") : null,
        entry.pullRequests > 0 ? countWord(entry.pullRequests, "PR") : null,
        entry.reviews > 0 ? countWord(entry.reviews, "review") : null,
        entry.issues > 0 ? countWord(entry.issues, "issue") : null,
    ]
        .filter((part): part is string => part !== null)
        .join(" · ");

/** "5 active today · 80 commits · 13 PRs", over everyone on the board. */
const plainSummary = (board: ReportBoard): string => {
    const all = board.contributors;
    const totals = countsOf({
        commits: sum(all, "commits"),
        pullRequests: sum(all, "pullRequests"),
        reviews: sum(all, "reviews"),
        issues: sum(all, "issues"),
    });
    return [`${all.length} ${board.activeLabel}`, totals].filter((part) => part.length > 0).join(" · ");
};

/**
 * One card per member: the GitHub avatar and name (linked to the profile) as
 * the card's author line, and the score with the counts underneath.
 */
const memberCard = (entry: SnapshotContributor, color: number): WebhookPayload["embeds"][number] => {
    const counts = countsOf(entry);
    return {
        color: PODIUM_COLORS[entry.rank - 1] ?? color,
        author: {
            name: `#${entry.rank}  ${entry.login}`,
            url: `https://github.com/${entry.login}`,
            icon_url: entry.avatarUrl || `https://github.com/${entry.login}.png?size=96`,
        },
        description: `**${entry.approximate === true ? "≈" : ""}${entry.score} pts**${counts ? `  ·  ${counts}` : ""}`,
        // Invisible and wide: every card stretches to the same (maximum) width.
        image: { url: `attachment://${SPACER_NAME}` },
    };
};

/**
 * One message per board: the title and summary as the message text, then a
 * card per member. Pure: the same board always gives the same payload.
 */
/** Who the message is posted as. An empty picture keeps the webhook's own. */
export interface Sender {
    username: string;
    avatarUrl: string;
}

export const buildBoardMessage = (
    board: ReportBoard,
    sender: Sender,
    footer?: { text: string; at: Date },
): WebhookPayload => {
    const top = board.contributors.slice(0, Math.min(board.limit, MAX_EMBEDS));
    const title = board.url ? `## [${board.title}](<${board.url}>)` : `## ${board.title}`;
    const embeds = top.map((entry) => memberCard(entry, board.color));

    const last = embeds.at(-1);
    if (footer !== undefined && last !== undefined) {
        last.footer = { text: footer.text };
        last.timestamp = footer.at.toISOString();
    }

    return {
        username: sender.username,
        ...(sender.avatarUrl ? { avatar_url: sender.avatarUrl } : {}),
        // Never ping anyone, whatever ends up in the text.
        allowed_mentions: { parse: [] },
        content: `${title}\n${top.length === 0 ? board.emptyText : plainSummary(board)}`,
        embeds,
        // The cards point at the spacer image, so it is uploaded with them.
        ...(embeds.length > 0 ? { attachments: [{ id: 0, filename: SPACER_NAME }] } : {}),
    };
};
