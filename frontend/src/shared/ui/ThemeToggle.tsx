import type { ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { setTheme, useTheme } from "@/shared/lib/theme";

/** Sun/moon button that flips between light and dark, revealing the new theme from itself. */
export const ThemeToggle = (): ReactNode => {
    const theme = useTheme();
    const next = theme === "dark" ? "light" : "dark";

    return (
        <button
            type="button"
            onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setTheme(next, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
            }}
            aria-label={`Switch to ${next} theme`}
            title={`Switch to ${next} theme`}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink-muted transition-colors duration-150 hover:bg-overlay hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
        >
            {theme === "dark" ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
        </button>
    );
};
