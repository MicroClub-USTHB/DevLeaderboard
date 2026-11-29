import type { ReactNode } from "react";
import { cn } from "@/shared/lib/cn";

interface RankMovementProps {
    /** The server omits it for custom ranges, the Dev view and the first snapshot. */
    change?: number | null;
}

const placeLabel = (count: number): string => (count === 1 ? "place" : "places");

/** Small delta beside a rank: ▲ up, ▼ down, a dash for unchanged, "new" for newcomers. */
export const RankMovement = ({ change }: RankMovementProps): ReactNode => {
    if (change === undefined) return null;

    const tone =
        change === null
            ? "text-ink-faint"
            : change > 0
              ? "text-success"
              : change < 0
                ? "text-danger"
                : "text-ink-faint";
    const label =
        change === null
            ? "new to the leaderboard"
            : change > 0
              ? `up ${change} ${placeLabel(change)}`
              : change < 0
                ? `down ${Math.abs(change)} ${placeLabel(Math.abs(change))}`
                : "no rank change";
    const text =
        change === null
            ? "new"
            : change > 0
              ? `▲${change}`
              : change < 0
                ? `▼${Math.abs(change)}`
                : "–";

    return (
        <span
            role="img"
            aria-label={label}
            className={cn(
                "inline-flex shrink-0 items-center text-[11px] font-semibold tabular",
                tone,
            )}
        >
            {text}
        </span>
    );
};
