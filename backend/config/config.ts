import dotenv from "dotenv";
import { readFileSync } from "node:fs";
import path from "node:path";
import { defaults } from "./default.js";
import { configSchema, type Config } from "./schema.js";

// .env next to package.json (backend/.env) is canonical; backend/config/.env
// stays as a legacy fallback. Candidates cover both layouts:
//   dev:      backend/config/      -> ../.env,  ./.env
//   compiled: backend/dist/config/ -> ../../.env, ../../config/.env
// dotenv never overrides variables already set in process.env.
const dotenvCandidates = [
    path.resolve(import.meta.dirname, "../.env"),
    path.resolve(import.meta.dirname, "./.env"),
    path.resolve(import.meta.dirname, "../../.env"),
    path.resolve(import.meta.dirname, "../../config/.env"),
];
for (const candidate of dotenvCandidates) {
    dotenv.config({ path: candidate, quiet: true });
}

/**
 * The GitHub App private key: a mounted file (GITHUB_APP_PRIVATE_KEY_PATH, preferred) or the
 * PEM itself (GITHUB_APP_PRIVATE_KEY, with a literal backslash-n for line breaks). Throws a
 * readable error instead of leaving the app half configured.
 */
function readGitHubAppKey(): string {
    const inline = process.env.GITHUB_APP_PRIVATE_KEY?.trim();
    if (inline) return inline.split("\\n").join("\n");

    const keyPath = process.env.GITHUB_APP_PRIVATE_KEY_PATH?.trim();
    if (!keyPath) return "";

    try {
        return readFileSync(keyPath, "utf8").trim();
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`GITHUB_APP_PRIVATE_KEY_PATH could not be read: ${reason}`);
    }
}

function loadConfig(): Config {
    const devRoleIds = (process.env.MCID_DEV_ROLE_IDS ?? "")
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
    const raw = {
        Database: {
            // An empty value means "unset" so `DATABASE_URL=` in .env falls
            // back to the local host/port settings instead of failing.
            Url: process.env.DATABASE_URL?.trim() || undefined,
            Scheme: process.env.DATABASE_SCHEME ?? defaults.DATABASE_SCHEME,
            Host: process.env.DATABASE_HOST ?? defaults.DATABASE_HOST,
            Port: process.env.DATABASE_PORT ?? defaults.DATABASE_PORT,
            User: process.env.DATABASE_USER ?? defaults.DATABASE_USER,
            Password: process.env.DATABASE_PASSWORD ?? defaults.DATABASE_PASSWORD,
            Name: process.env.DATABASE_NAME ?? defaults.DATABASE_NAME,
        },
        Port: process.env.PORT ?? defaults.PORT,
        RateLimit: {
            RefreshWindowMs:
                process.env.RATE_LIMIT_REFRESH_WINDOW_MS ?? defaults.RATE_LIMIT_REFRESH_WINDOW_MS,
            RefreshMax: process.env.RATE_LIMIT_REFRESH_MAX ?? defaults.RATE_LIMIT_REFRESH_MAX,
            CustomRangeWindowMs:
                process.env.RATE_LIMIT_CUSTOM_RANGE_WINDOW_MS ??
                defaults.RATE_LIMIT_CUSTOM_RANGE_WINDOW_MS,
            CustomRangeMax:
                process.env.RATE_LIMIT_CUSTOM_RANGE_MAX ?? defaults.RATE_LIMIT_CUSTOM_RANGE_MAX,
            TrustProxyHops: process.env.TRUST_PROXY_HOPS?.trim() || defaults.TRUST_PROXY_HOPS,
        },
        GitHub: {
            Token: process.env.GITHUB_TOKEN ?? "",
            FallbackToken: process.env.GITHUB_TOKEN_FALLBACK?.trim() || undefined,
            App: process.env.GITHUB_APP_ID?.trim()
                ? {
                      AppId: process.env.GITHUB_APP_ID.trim(),
                      InstallationId: process.env.GITHUB_APP_INSTALLATION_ID?.trim() ?? "",
                      PrivateKey: readGitHubAppKey(),
                  }
                : undefined,
            ApiUrl: process.env.GITHUB_API_URL ?? defaults.GITHUB_API_URL,
            TimeoutMs: process.env.GITHUB_TIMEOUT_MS ?? defaults.GITHUB_TIMEOUT_MS,
        },
        Score: {
            Commit: process.env.SCORE_COMMIT ?? defaults.SCORE_COMMIT,
            PullRequest: process.env.SCORE_PR ?? defaults.SCORE_PR,
            Review: process.env.SCORE_REVIEW ?? defaults.SCORE_REVIEW,
            Issue: process.env.SCORE_ISSUE ?? defaults.SCORE_ISSUE,
        },
        Leaderboard: {
            Schedule: process.env.LEADERBOARD_CRON ?? defaults.LEADERBOARD_CRON,
            // An unset variable uses the default org; an explicitly empty one
            // disables the scheduler.
            Orgs: (process.env.LEADERBOARD_ORGS ?? defaults.LEADERBOARD_ORGS)
                .split(",")
                .map((entry) => entry.trim())
                .filter((entry) => entry.length > 0),
            ExtraRepos: (process.env.LEADERBOARD_EXTRA_REPOS ?? defaults.LEADERBOARD_EXTRA_REPOS)
                .split(",")
                .map((entry) => entry.trim())
                .filter((entry) => entry.length > 0),
        },
        Log: {
            Level: process.env.LOG_LEVEL ?? defaults.LOG_LEVEL,
        },
        // The Dev filter is off unless MCID_URL and at least one role id are set.
        Mcid:
            process.env.MCID_URL?.trim() && devRoleIds.length > 0
                ? {
                      Url: process.env.MCID_URL,
                      ApiKey: process.env.MCID_API_KEY ?? "",
                      DevRoleIds: devRoleIds,
                      CacheTtlMs: process.env.MCID_ROSTER_TTL_MS ?? defaults.MCID_ROSTER_TTL_MS,
                  }
                : undefined,
        // "Link your GitHub" is off unless MCID_PROJECT_ID is set; then the rest becomes required.
        Link: process.env.MCID_PROJECT_ID?.trim()
            ? {
                  Url: process.env.MCID_URL ?? "",
                  ApiKey: process.env.MCID_API_KEY ?? "",
                  ProjectId: process.env.MCID_PROJECT_ID,
                  ServerId: process.env.MCID_SERVER_ID ?? "",
                  GitHubClientId: process.env.GITHUB_OAUTH_CLIENT_ID ?? "",
                  GitHubClientSecret: process.env.GITHUB_OAUTH_CLIENT_SECRET ?? "",
                  PublicUrl: process.env.PUBLIC_URL ?? "",
                  SessionSecret: process.env.SESSION_SECRET ?? "",
              }
            : undefined,
        // The daily Discord report is off unless DISCORD_WEBHOOK_URL is set.
        Discord: process.env.DISCORD_WEBHOOK_URL?.trim()
            ? {
                  WebhookUrl: process.env.DISCORD_WEBHOOK_URL,
                  Schedule: process.env.DISCORD_CRON?.trim() || defaults.DISCORD_CRON,
                  TimeZone: process.env.DISCORD_TIMEZONE?.trim() || defaults.DISCORD_TIMEZONE,
                  SiteUrl: process.env.DISCORD_SITE_URL?.trim() ?? "",
                  Username: process.env.DISCORD_USERNAME?.trim() || defaults.DISCORD_USERNAME,
                  // Unset or empty (compose passes ""): the site's favicon when the site
                  // is known, else the webhook's own picture.
                  AvatarUrl:
                      process.env.DISCORD_AVATAR_URL?.trim() ||
                      (process.env.DISCORD_SITE_URL?.trim()
                          ? `${process.env.DISCORD_SITE_URL.trim().replace(/\/+$/, "")}/favicon.png`
                          : ""),
                  TodayLimit: process.env.DISCORD_TODAY_LIMIT?.trim() || defaults.DISCORD_TODAY_LIMIT,
                  MonthLimit: process.env.DISCORD_MONTH_LIMIT?.trim() || defaults.DISCORD_MONTH_LIMIT,
              }
            : undefined,
    };

    const result = configSchema.safeParse(raw);

    if (!result.success) {
        const issues = result.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("\n");
        console.error(`Invalid configuration:\n${issues}`);
        process.exit(1);
    }

    return result.data;
}

export const config: Config = loadConfig();
