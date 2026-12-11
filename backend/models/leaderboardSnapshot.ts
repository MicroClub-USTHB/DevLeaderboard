import mongoose from "mongoose";
import { PERIODS, type Period } from "../services/leaderboard/periods.js";
import type {
    LeaderboardBaseline,
    SnapshotContributor,
} from "../services/leaderboard/types.js";

export interface LeaderboardSnapshotAttrs {
    /** Lowercased: GitHub org logins are case-insensitive and the API looks up by index. */
    orgLogin: string;
    period: Period;
    /**
     * `""` for the fixed periods; `YYYY-MM-DD_YYYY-MM-DD` for a custom range.
     * Part of the unique key so any number of ranges can be cached per org.
     */
    rangeKey: string;
    /** Cached so the UI can bound a custom range without calling GitHub. */
    orgCreatedAt: Date;
    windowFrom: Date;
    windowTo: Date;
    generatedAt: Date;
    contributors: SnapshotContributor[];
    /** Optional: old documents have none and must keep loading. */
    baseline?: LeaderboardBaseline;
    warnings: string[];
    createdAt?: Date;
    updatedAt?: Date;
}

export type SnapshotInput = Omit<LeaderboardSnapshotAttrs, "createdAt" | "updatedAt">;

const snapshotContributorSchema = new mongoose.Schema<SnapshotContributor>(
    {
        key: { type: String, required: true },
        login: { type: String, required: true },
        avatarUrl: { type: String, default: "" },
        commits: { type: Number, required: true },
        pullRequests: { type: Number, required: true },
        reviews: { type: Number, required: true },
        issues: { type: Number, required: true },
        score: { type: Number, required: true },
        rank: { type: Number, required: true },
        rankChange: { type: Number, default: undefined },
        approximate: { type: Boolean, default: undefined },
    },
    { _id: false },
);

const baselineSchema = new mongoose.Schema<LeaderboardBaseline>(
    {
        capturedAt: { type: Date, required: true },
        // Open-ended map of contributor id → rank; Mixed keeps dynamic keys.
        ranks: { type: mongoose.Schema.Types.Mixed, required: true },
    },
    { _id: false },
);

const leaderboardSnapshotSchema = new mongoose.Schema<LeaderboardSnapshotAttrs>(
    {
        orgLogin: { type: String, required: true, lowercase: true, trim: true },
        period: { type: String, required: true, enum: PERIODS },
        rangeKey: { type: String, required: true, default: "" },
        orgCreatedAt: { type: Date, required: true },
        windowFrom: { type: Date, required: true },
        windowTo: { type: Date, required: true },
        generatedAt: { type: Date, required: true },
        contributors: { type: [snapshotContributorSchema], default: [] },
        baseline: { type: baselineSchema, default: undefined },
        warnings: { type: [String], default: [] },
    },
    { timestamps: true },
);

// One snapshot per org + period + range: refreshes overwrite in place.
leaderboardSnapshotSchema.index(
    { orgLogin: 1, period: 1, rangeKey: 1 },
    { unique: true },
);

// Custom ranges (site picks and the Discord report's days) are caches made on
// demand, one document per range: drop them after a while so they never pile up.
// A range asked for again is simply collected again.
const CUSTOM_SNAPSHOT_TTL_S = 30 * 24 * 60 * 60;
leaderboardSnapshotSchema.index(
    { updatedAt: 1 },
    {
        expireAfterSeconds: CUSTOM_SNAPSHOT_TTL_S,
        partialFilterExpression: { period: "custom" },
    },
);

const LeaderboardSnapshot = mongoose.model<LeaderboardSnapshotAttrs>(
    "LeaderboardSnapshot",
    leaderboardSnapshotSchema,
);

export const upsertSnapshot = async (input: SnapshotInput): Promise<void> => {
    await LeaderboardSnapshot.findOneAndUpdate(
        {
            orgLogin: input.orgLogin.toLowerCase(),
            period: input.period,
            rangeKey: input.rangeKey,
        },
        {
            $set: {
                orgCreatedAt: input.orgCreatedAt,
                windowFrom: input.windowFrom,
                windowTo: input.windowTo,
                generatedAt: input.generatedAt,
                contributors: input.contributors,
                // Writes that do not carry a baseline (e.g. memberSync) leave the
                // stored one alone instead of clearing it.
                ...(input.baseline !== undefined ? { baseline: input.baseline } : {}),
                warnings: input.warnings,
            },
        },
        { upsert: true, setDefaultsOnInsert: true },
    );
};

/** Lightweight projection used by the meta endpoint (no contributor payloads). */
export interface SnapshotSummary {
    period: Period;
    rangeKey: string;
    orgCreatedAt: Date;
    windowFrom: Date;
    windowTo: Date;
    generatedAt: Date;
}

/** Read path: a single org+period+range snapshot, lowercased for the index. */
export const findSnapshot = async (
    orgLogin: string,
    period: Period,
    rangeKey: string,
): Promise<LeaderboardSnapshotAttrs | null> =>
    (await LeaderboardSnapshot.findOne({
        orgLogin: orgLogin.toLowerCase(),
        period,
        rangeKey,
    }).lean()) as LeaderboardSnapshotAttrs | null;

/** Read path: which periods/ranges an org has, and how fresh each one is. */
export const findSnapshotSummaries = async (orgLogin: string): Promise<SnapshotSummary[]> =>
    LeaderboardSnapshot.aggregate<SnapshotSummary>([
        { $match: { orgLogin: orgLogin.toLowerCase(), period: { $in: [...PERIODS] } } },
        {
            $project: {
                _id: 0,
                period: 1,
                rangeKey: 1,
                orgCreatedAt: 1,
                windowFrom: 1,
                windowTo: 1,
                generatedAt: 1,
            },
        },
        { $sort: { period: 1, windowFrom: 1 } },
    ]);

/**
 * One-time cleanup for databases created before periods became
 * `month | all | custom`. Old snapshots are pure caches, so dropping them is
 * safe; the next refresh repopulates the new periods.
 */
export const migrateLeaderboardSnapshots = async (): Promise<number> => {
    const { deletedCount } = await LeaderboardSnapshot.deleteMany({
        period: { $nin: [...PERIODS] },
    });
    await LeaderboardSnapshot.updateMany(
        { rangeKey: { $exists: false } },
        { $set: { rangeKey: "" } },
    );
    await LeaderboardSnapshot.syncIndexes();
    return deletedCount ?? 0;
};
