import type { ReactNode } from "react";
import type { LeaderboardEntry } from "@/shared/api/types";

const HINT =
    "A score with ≈ is approximate. The member linked their GitHub after the last full refresh, so their numbers come from GitHub's contribution graph and not from the repository scan used for everyone else. The next full refresh replaces them.";

/**
 * Goes in front of the score of a row that is not from the full scan yet.
 * Inherits the text colour so it works on the board and on the dark podium.
 */
export const ApproximateMark = (): ReactNode => (
    <span title={HINT} className="mr-1">
        <span aria-hidden>≈</span>
        <span className="sr-only">approximately </span>
    </span>
);

/** One line above the board that explains the mark, only when a shown row has it. */
export const ApproximateNote = ({ entries }: { entries: LeaderboardEntry[] }): ReactNode =>
    entries.some((entry) => entry.approximate === true) ? (
        <p className="text-xs text-ink-faint">{HINT}</p>
    ) : null;
