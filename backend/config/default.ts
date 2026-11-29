export const defaults = {
    DATABASE_HOST: "localhost",
    DATABASE_PORT: 27017,
    DATABASE_SCHEME: "mongodb",
    DATABASE_USER: "",
    DATABASE_PASSWORD: "",
    DATABASE_NAME: "devleaderboard",
    PORT: 3000,
    RATE_LIMIT_REFRESH_WINDOW_MS: 15 * 60 * 1000,
    RATE_LIMIT_REFRESH_MAX: 10,
    GITHUB_API_URL: "https://api.github.com",
    GITHUB_TIMEOUT_MS: 15000,
    SCORE_COMMIT: 5,
    SCORE_PR: 10,
    SCORE_REVIEW: 3,
    SCORE_ISSUE: 2,
    LEADERBOARD_CRON: "0 */6 * * *",
    // The org the site opens on. Override with LEADERBOARD_ORGS, or set it to
    // an empty string to disable the scheduler.
    LEADERBOARD_ORGS: "MicroClub-USTHB",
    // External projects, written as `org=owner/repo`. The club's wildfire-dz
    // project lives in a personal repository, so it is counted by default.
    // Set an empty value to keep the board strictly organization-scoped.
    LEADERBOARD_EXTRA_REPOS: "MicroClub-USTHB=maito-guy/wildfire-dz",
    // Organization repositories never scanned, written as `owner/repo`. For copies
    // of someone else's project (a CTFd platform) that are kept in sync with
    // upstream, so its authors are never counted as club contributors.
    LEADERBOARD_EXCLUDED_REPOS: "",
    LOG_LEVEL: "info",
    // Reuse the Dev list from MCID for ten minutes.
    MCID_ROSTER_TTL_MS: 10 * 60 * 1000,
    // The Discord report goes out at midnight Algeria time and covers the day
    // that just ended there.
    DISCORD_CRON: "0 0 * * *",
    DISCORD_TIMEZONE: "Africa/Algiers",
    DISCORD_USERNAME: "Micro Club Leaderboard",
    DISCORD_TODAY_LIMIT: 10,
    DISCORD_MONTH_LIMIT: 5,
} as const;
