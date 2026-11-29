import type { ReactNode } from "react";
import { ALUMNI_MODES, type AlumniMode } from "@/shared/api/types";
import { cn } from "@/shared/lib/cn";
import { ALUMNI_LABELS } from "../constants";

interface AlumniSelectorProps {
    value: AlumniMode;
    onChange: (mode: AlumniMode) => void;
    disabled?: boolean;
}

/**
 * Everyone, current members only, or alumni only. Alumni are members holding
 * the "Alumni" Discord role; filtering only hides rows, it never deletes data.
 */
export const AlumniSelector = ({
    value,
    onChange,
    disabled = false,
}: AlumniSelectorProps): ReactNode => (
    <div
        role="radiogroup"
        aria-label="Alumni"
        className="inline-flex rounded-lg border border-line bg-surface p-1"
    >
        {ALUMNI_MODES.map((mode) => {
            const isActive = mode === value;
            return (
                <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    disabled={disabled}
                    onClick={() => onChange(mode)}
                    className={cn(
                        "rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-150",
                        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-500",
                        "disabled:cursor-not-allowed disabled:opacity-60",
                        isActive ? "bg-accent-600 text-white" : "text-ink-muted hover:text-ink",
                    )}
                >
                    {ALUMNI_LABELS[mode]}
                </button>
            );
        })}
    </div>
);
