import mongoose from "mongoose";
import { PERIODS, type Period } from "../services/leaderboard/periods.js";
import { ACTIVITY_TYPES, type ActivityEvent } from "../services/leaderboard/types.js";

/**
 * Recent public activity for one contributor in one snapshot. Stored per
 * person so opening a profile reads one small document instead of the whole
 * board, and so a large organization cannot grow one document without bound.
 */
export interface ContributorActivityAttrs {
    orgLogin: string;
    period: Period;
    rangeKey: string;
    login: string;
    /** Collection time of the snapshot these events belong to. */
    generatedAt: Date;
    windowFrom: Date;
    windowTo: Date;
    events: ActivityEvent[];
    createdAt?: Date;
    updatedAt?: Date;
}

export interface ContributorActivityInput {
    orgLogin: string;
    period: Period;
    rangeKey: string;
    generatedAt: Date;
    windowFrom: Date;
    windowTo: Date;
    /** One entry per board member; empty `events` means "collected, none public". */
    contributors: { login: string; events: ActivityEvent[] }[];
}

const activityEventSchema = new mongoose.Schema<ActivityEvent>(
    {
        type: { type: String, required: true, enum: ACTIVITY_TYPES },
        action: { type: String, required: true },
        repo: { type: String, required: true },
        title: { type: String, required: true },
        number: { type: Number, default: undefined },
        url: { type: String, required: true },
        occurredAt: { type: Date, required: true },
    },
    { _id: false },
);

const contributorActivitySchema = new mongoose.Schema<ContributorActivityAttrs>(
    {
        orgLogin: { type: String, required: true, lowercase: true, trim: true },
        period: { type: String, required: true, enum: PERIODS },
        // `""` is a valid range for month/all; it is the key, not missing data.
        rangeKey: { type: String, default: "" },
        login: { type: String, required: true, lowercase: true, trim: true },
        generatedAt: { type: Date, required: true },
        windowFrom: { type: Date, required: true },
        windowTo: { type: Date, required: true },
        events: { type: [activityEventSchema], default: [] },
    },
    { timestamps: true },
);

// One activity document per snapshot member: a refresh overwrites in place.
contributorActivitySchema.index(
    { orgLogin: 1, period: 1, rangeKey: 1, login: 1 },
    { unique: true },
);

// Custom ranges are caches; drop their activity with the same lifetime as the
// snapshot so old people's events do not pile up.
contributorActivitySchema.index(
    { updatedAt: 1 },
    {
        expireAfterSeconds: 30 * 24 * 60 * 60,
        partialFilterExpression: { period: "custom" },
    },
);

const ContributorActivity = mongoose.model<ContributorActivityAttrs>(
    "ContributorActivity",
    contributorActivitySchema,
);

/**
 * Replaces the whole activity set for a snapshot. A person removed from the
 * board loses their old events instead of keeping a stale drawer forever.
 * Events are supplementary: the caller decides whether a failure may fail the
 * refresh.
 */
export const replaceContributorActivity = async (input: ContributorActivityInput): Promise<void> => {
    const key = {
        orgLogin: input.orgLogin.toLowerCase(),
        period: input.period,
        rangeKey: input.rangeKey,
    };

    await ContributorActivity.deleteMany(key);

    if (input.contributors.length === 0) return;

    await ContributorActivity.insertMany(
        input.contributors.map(({ login, events }) => ({
            ...key,
            login: login.toLowerCase(),
            generatedAt: input.generatedAt,
            windowFrom: input.windowFrom,
            windowTo: input.windowTo,
            events,
        })),
    );
};

/** Read path: one member's stored events for an org, period and range. */
export const findContributorActivity = async (
    orgLogin: string,
    period: Period,
    rangeKey: string,
    login: string,
): Promise<ContributorActivityAttrs | null> =>
    (await ContributorActivity.findOne({
        orgLogin: orgLogin.toLowerCase(),
        period,
        rangeKey,
        login: login.toLowerCase(),
    }).lean()) as ContributorActivityAttrs | null;

/** Creates the unique and TTL indexes on boot; safe to call every start. */
export const syncContributorActivityIndexes = async (): Promise<void> => {
    await ContributorActivity.syncIndexes();
};
