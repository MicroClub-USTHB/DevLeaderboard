import mongoose from "mongoose";
import { logger } from "../lib/logger.js";
import type { CacheKind, CollectorCache } from "../services/leaderboard/collectorCache.js";

/**
 * Stored GitHub data is read from GitHub again at least this often, whatever
 * its version says. This is the safety net for deleted repositories,
 * rewritten history and anything a version misses (#69).
 */
export const GITHUB_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/**
 * Each entry's `storedAt` is set back by a random amount up to this, so it
 * expires between 4 and 7 days after it was written. Without it, every entry a
 * cold refresh writes would expire together a week later and the refresh after
 * that would download everything again. All-time refreshes once a day, so the
 * spread covers several of them.
 */
const EXPIRY_SPREAD_MS = 3 * 24 * 60 * 60_000;

/** A broken cache must not flood the logs: one warning per window at most. */
const WARNING_INTERVAL_MS = 60_000;

interface GitHubCacheEntry {
    kind: CacheKind;
    key: string;
    version: string;
    value: unknown;
    /** When the entry was written, set back by up to `EXPIRY_SPREAD_MS`; its age is counted from here. */
    storedAt: Date;
}

const gitHubCacheSchema = new mongoose.Schema<GitHubCacheEntry>(
    {
        kind: { type: String, required: true },
        key: { type: String, required: true },
        version: { type: String, required: true },
        value: { type: mongoose.Schema.Types.Mixed },
        storedAt: { type: Date, required: true },
    },
    { versionKey: false, minimize: false },
);

gitHubCacheSchema.index({ kind: 1, key: 1 }, { unique: true });
// MongoDB's TTL monitor deletes expired entries in the background; `get` also
// checks the age, because that deletion can lag.
gitHubCacheSchema.index({ storedAt: 1 }, { expireAfterSeconds: GITHUB_CACHE_MAX_AGE_MS / 1000 });

const GitHubCacheModel = mongoose.model<GitHubCacheEntry>("GitHubCacheEntry", gitHubCacheSchema);

let lastWarningAt = 0;
const warn = (message: string, kind: CacheKind, error: unknown): void => {
    const now = Date.now();
    if (now - lastWarningAt < WARNING_INTERVAL_MS) return;
    lastWarningAt = now;
    logger.warn(message, { kind, err: error });
};

/**
 * The cache production uses. A failed read counts as a miss and a failed
 * write is skipped: a refresh then reads GitHub as it did before the cache
 * existed, it never fails because of the cache.
 */
export const mongoCollectorCache: CollectorCache = {
    get: async <T>(kind: CacheKind, key: string, version: string): Promise<T | undefined> => {
        try {
            const entry = await GitHubCacheModel.findOne({ kind, key }).lean<GitHubCacheEntry>();
            if (entry === null || entry.version !== version) return undefined;
            if (Date.now() - entry.storedAt.getTime() >= GITHUB_CACHE_MAX_AGE_MS) return undefined;
            return entry.value as T;
        } catch (error) {
            warn("could not read the GitHub cache", kind, error);
            return undefined;
        }
    },
    set: async <T>(kind: CacheKind, key: string, version: string, value: T): Promise<void> => {
        try {
            await GitHubCacheModel.updateOne(
                { kind, key },
                { $set: { version, value, storedAt: new Date(Date.now() - Math.random() * EXPIRY_SPREAD_MS) } },
                { upsert: true },
            );
        } catch (error) {
            warn("could not write the GitHub cache", kind, error);
        }
    },
};
