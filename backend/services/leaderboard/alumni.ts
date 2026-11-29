import type { SnapshotContributor } from "./types.js";

/**
 * Which part of the board to show:
 * - `include`: everyone (the default, the board as it always was);
 * - `exclude`: current members only, alumni hidden;
 * - `only`: alumni only.
 */
export const ALUMNI_MODES = ["include", "exclude", "only"] as const;
export type AlumniMode = (typeof ALUMNI_MODES)[number];

export interface BoardEntry extends SnapshotContributor {
    /** Present only when the alumni list is known: true for alumni. */
    alumni?: boolean;
}

/**
 * Applies the alumni filter to a ranked board and tags every entry.
 *
 * Alumni are members holding the "Alumni" Discord role (through MCID). Someone
 * who never linked their GitHub cannot be matched, so they count as a current
 * member. Filtering only hides people from this response: the stored snapshot is
 * never changed.
 *
 * Ranks are renumbered 1..n over what is shown, so "current members" is a real
 * ranking of its own. Order is kept, so ties break exactly as on the full board.
 *
 * Pure: the same board, list and mode always give the same result.
 */
export const applyAlumniFilter = (
    contributors: readonly SnapshotContributor[],
    alumniLogins: ReadonlySet<string>,
    mode: AlumniMode,
): BoardEntry[] => {
    const tagged = contributors.map((contributor) => ({
        ...contributor,
        alumni: alumniLogins.has(contributor.login.toLowerCase()),
    }));
    if (mode === "include") return tagged;

    const wanted = mode === "only";
    return tagged
        .filter((contributor) => contributor.alumni === wanted)
        .map((contributor, index) => ({ ...contributor, rank: index + 1 }));
};
