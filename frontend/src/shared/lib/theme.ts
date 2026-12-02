import { useSyncExternalStore } from "react";

/**
 * Light/dark theme state.
 *
 * The inline script in index.html applies the starting theme before React
 * renders (so there is no flash). This module takes over from there: it
 * follows the OS theme live until the user picks one, remembers that choice in
 * localStorage, and animates the switch.
 *
 * Keep STORAGE_KEY and THEME_COLORS in sync with the script in index.html.
 */
export type Theme = "light" | "dark";

const STORAGE_KEY = "theme";
const DARK_CLASS = "dark";
const FADE_CLASS = "theme-fading";
const FADE_MS = 300;
const REVEAL_MS = 450;

/** Browser chrome colour per theme; matches --color-canvas. */
const THEME_COLORS: Record<Theme, string> = {
    light: "#eef1fa",
    dark: "#0e1122",
};

const darkQuery = (): MediaQueryList => window.matchMedia("(prefers-color-scheme: dark)");
const reducedMotion = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const readStored = (): Theme | null => {
    try {
        const value = localStorage.getItem(STORAGE_KEY);
        return value === "light" || value === "dark" ? value : null;
    } catch {
        // Storage can throw in private modes or when blocked; fall back to the OS.
        return null;
    }
};

const systemTheme = (): Theme => (darkQuery().matches ? "dark" : "light");

const currentTheme = (): Theme =>
    document.documentElement.classList.contains(DARK_CLASS) ? "dark" : "light";

const listeners = new Set<() => void>();

const apply = (theme: Theme): void => {
    const root = document.documentElement;
    root.classList.toggle(DARK_CLASS, theme === "dark");
    root.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
    listeners.forEach((listener) => listener());
};

/** Cross-fades colours for a moment, so non-user-initiated switches are smooth too. */
const fadeTo = (theme: Theme): void => {
    if (theme === currentTheme()) return;
    if (reducedMotion()) {
        apply(theme);
        return;
    }

    const root = document.documentElement;
    root.classList.add(FADE_CLASS);
    apply(theme);
    window.setTimeout(() => root.classList.remove(FADE_CLASS), FADE_MS);
};

let watching = false;

/** Starts following OS changes and other tabs, once, when the first component subscribes. */
const watch = (): void => {
    if (watching) return;
    watching = true;

    darkQuery().addEventListener("change", () => {
        if (readStored() === null) fadeTo(systemTheme());
    });

    window.addEventListener("storage", (event) => {
        if (event.key !== STORAGE_KEY) return;
        fadeTo(readStored() ?? systemTheme());
    });
};

const subscribe = (listener: () => void): (() => void) => {
    watch();
    listeners.add(listener);
    return () => listeners.delete(listener);
};

interface RevealOrigin {
    x: number;
    y: number;
}

/**
 * Switches theme and remembers the choice. With the View Transitions API the
 * new theme is revealed as a circle growing from `origin` (the toggle);
 * otherwise colours cross-fade. Reduced motion switches instantly.
 */
export const setTheme = (theme: Theme, origin?: RevealOrigin): void => {
    try {
        localStorage.setItem(STORAGE_KEY, theme);
    } catch {
        // Not persisted; the switch still applies for this visit.
    }

    if (theme === currentTheme()) return;
    if (reducedMotion()) {
        apply(theme);
        return;
    }

    if (typeof document.startViewTransition !== "function" || origin === undefined) {
        fadeTo(theme);
        return;
    }

    const { x, y } = origin;
    const radius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y),
    );

    const transition = document.startViewTransition(() => apply(theme));
    transition.ready
        .then(() => {
            document.documentElement.animate(
                {
                    clipPath: [
                        `circle(0px at ${x}px ${y}px)`,
                        `circle(${radius}px at ${x}px ${y}px)`,
                    ],
                },
                {
                    duration: REVEAL_MS,
                    easing: "cubic-bezier(0.4, 0, 0.2, 1)",
                    pseudoElement: "::view-transition-new(root)",
                },
            );
        })
        .catch(() => {
            // The transition was skipped; the theme is already applied.
        });
};

/** The active theme, re-rendering whenever it changes. */
export const useTheme = (): Theme => useSyncExternalStore(subscribe, currentTheme, () => "light");
