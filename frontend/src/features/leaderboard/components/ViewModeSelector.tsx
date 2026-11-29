import type { ReactNode } from "react";
import { cn } from "@/shared/lib/cn";
import { VIEW_MODE_LABELS, VIEW_MODES, type ViewMode } from "../constants";

interface ViewModeSelectorProps {
    value: ViewMode;
    onChange: (mode: ViewMode) => void;
    disabled?: boolean;
}

/** Whole board in one scrollable list, or a page at a time with page buttons. */
export const ViewModeSelector = ({
    value,
    onChange,
    disabled = false,
}: ViewModeSelectorProps): ReactNode => (
    <div
        role="radiogroup"
        aria-label="Display"
        className="inline-flex rounded-lg border border-line bg-surface p-1"
    >
        {VIEW_MODES.map((mode) => {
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
                    {VIEW_MODE_LABELS[mode]}
                </button>
            );
        })}
    </div>
);
