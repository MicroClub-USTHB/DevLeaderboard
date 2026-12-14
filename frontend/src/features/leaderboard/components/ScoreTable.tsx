import type { ReactNode } from "react";
import type { LeaderboardEntry } from "@/shared/api/types";
import { cn } from "@/shared/lib/cn";
import { formatNumber } from "@/shared/lib/format";
import { rankZone, type RankZone } from "../rankZone";
import { ApproximateMark } from "./ApproximateMark";
import { ContributorLink } from "./ContributorLink";
import { RankBadge } from "./RankBadge";
import { RankMovement } from "./RankMovement";

interface ScoreTableProps {
    entries: LeaderboardEntry[];
    /** Full board size, so bottom-zone colors survive pagination. */
    total: number;
    /** GitHub login of the signed-in member, highlighted in amber. */
    viewerLogin?: string | null;
    /** Opens the contributor activity drawer. */
    onSelect?: (entry: LeaderboardEntry) => void;
}

const HEADERS = ["Rank", "Contributor", "Commits", "PRs", "Reviews", "Issues", "Score"] as const;

const cellClass = "px-4 py-3 text-sm tabular text-ink-muted";

const rowZoneClass: Record<RankZone, string> = {
    top: "border-l-success/70 bg-success/5 hover:bg-success/10",
    bottom: "border-l-danger/70 bg-danger/5 hover:bg-danger/10",
    neutral: "border-l-transparent hover:bg-overlay/60",
};

/** Desktop leaderboard. `table-fixed` + right-aligned numerics keep columns stable. */
export const ScoreTable = ({
    entries,
    total,
    viewerLogin,
    onSelect,
}: ScoreTableProps): ReactNode => (
    <div className="hidden overflow-hidden rounded-[0.9rem] border border-line bg-surface md:block">
        <table className="w-full table-fixed border-collapse">
            <thead>
                <tr className="border-b border-line bg-overlay text-left">
                    {HEADERS.map((header, index) => (
                        <th
                            key={header}
                            scope="col"
                            className={[
                                "px-4 py-3 text-xs font-bold text-accent-700",
                                index === 0 ? "w-24" : "",
                                index === 1 ? "w-auto" : "text-right",
                                index === HEADERS.length - 1 ? "text-right" : "",
                            ].join(" ")}
                        >
                            {header}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {entries.map((entry) => {
                    const zone = rankZone(entry.rank, total);
                    const isYou =
                        viewerLogin !== undefined &&
                        viewerLogin !== null &&
                        entry.login.toLowerCase() === viewerLogin.toLowerCase();

                    return (
                        <tr
                            key={entry.key}
                            onClick={onSelect !== undefined ? () => onSelect(entry) : undefined}
                            title={onSelect !== undefined ? "View recent activity" : undefined}
                            className={cn(
                                "border-b border-l-2 border-line/60 transition-colors duration-150 last:border-b-0",
                                rowZoneClass[zone],
                                isYou && "border-l-warning bg-warning/10 hover:bg-warning/15",
                                onSelect !== undefined && "cursor-pointer",
                            )}
                        >
                            <td className="px-4 py-3">
                                <div className="flex items-center gap-1.5">
                                    <RankBadge rank={entry.rank} zone={zone} isYou={isYou} />
                                    <RankMovement change={entry.rankChange} />
                                </div>
                            </td>
                            <td className="px-4 py-3">
                                <ContributorLink
                                    login={entry.login}
                                    avatarUrl={entry.avatarUrl}
                                    className="w-fit max-w-full"
                                    avatarClassName="bg-overlay"
                                    nameClassName="text-sm font-medium text-ink"
                                    isYou={isYou}
                                    onSelect={
                                        onSelect !== undefined ? () => onSelect(entry) : undefined
                                    }
                                />
                            </td>
                            <td className={`${cellClass} text-right`}>
                                {formatNumber(entry.commits)}
                            </td>
                            <td className={`${cellClass} text-right`}>
                                {formatNumber(entry.pullRequests)}
                            </td>
                            <td className={`${cellClass} text-right`}>
                                {formatNumber(entry.reviews)}
                            </td>
                            <td className={`${cellClass} text-right`}>
                                {formatNumber(entry.issues)}
                            </td>
                            <td className="px-4 py-3 text-right text-sm font-semibold text-ink tabular">
                                {entry.approximate === true && <ApproximateMark />}
                                {formatNumber(entry.score)}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    </div>
);
