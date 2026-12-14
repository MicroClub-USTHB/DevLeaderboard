import assert from "node:assert/strict";
import { test } from "node:test";
import type { SnapshotFreshness, Target } from "./freshness.js";
import type { Period } from "./periods.js";
import type { SnapshotInput } from "../../models/leaderboardSnapshot.js";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { classify } = await import("./freshness.js");
const { syncLeaderboard } = await import("./sync.js");
const { startOfMonthUtc } = await import("./periods.js");

const NOW = new Date("2026-11-29T12:00:00.000Z");
const MONTH_AGO = new Date("2026-10-29T12:00:00.000Z");
const FIVE_MINUTES_AGO = new Date("2026-11-29T11:55:00.000Z");

type TestSnapshot = Omit<SnapshotFreshness, "period"> & {
    period: Period;
    orgLogin: string;
    orgCreatedAt: Date;
    contributors: never[];
    warnings: string[];
};

const snapshot = (overrides: Partial<TestSnapshot> = {}): TestSnapshot => ({
    orgLogin: "testorg",
    period: "month",
    rangeKey: "",
    orgCreatedAt: new Date("2020-01-01T00:00:00.000Z"),
    windowFrom: startOfMonthUtc(NOW),
    windowTo: FIVE_MINUTES_AGO,
    generatedAt: FIVE_MINUTES_AGO,
    contributors: [],
    warnings: [],
    ...overrides,
});

const target = (overrides: Partial<Target> = {}): Target => ({
    orgLogin: "testorg",
    period: "month",
    rangeKey: "",
    ...overrides,
});

const collectResult = (now: Date) => ({
    contributors: [],
    activity: new Map(),
    warnings: [],
    window: { from: startOfMonthUtc(now), to: now },
    orgCreatedAt: new Date("2020-01-01T00:00:00.000Z"),
});

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test("classifier skips a fresh snapshot and rejects an expired one", () => {
    assert.deepEqual(
        { state: classify(snapshot(), target(), NOW).state, reason: classify(snapshot(), target(), NOW).reason },
        { state: "fresh", reason: "within-ttl" },
    );
    const expired = classify(snapshot({ generatedAt: MONTH_AGO, windowTo: MONTH_AGO }), target(), NOW);
    assert.equal(expired.state, "stale");
    assert.equal(expired.reason, "age");
});

test("classifier detects window lag, month rollover and range mismatch", () => {
    const lagged = classify(
        snapshot({ generatedAt: FIVE_MINUTES_AGO, windowTo: new Date("2026-11-29T11:00:00.000Z") }),
        target(),
        NOW,
    );
    assert.equal(lagged.reason, "window-lag");

    const rolled = classify(snapshot({ windowFrom: new Date("2026-10-01T00:00:00.000Z") }), target(), NOW);
    assert.equal(rolled.reason, "month-rollover");

    const mismatched = classify(snapshot(), target({ rangeKey: "other" }), NOW);
    assert.equal(mismatched.reason, "range-key-mismatch");
});

test("classifier treats a complete past range as immutable but not a partial one", () => {
    const rangeKey = "2026-01-01_2026-01-31";
    const complete = classify(
        snapshot({
            period: "custom",
            rangeKey,
            windowFrom: new Date("2026-01-01T00:00:00.000Z"),
            windowTo: new Date("2026-01-31T23:59:59.999Z"),
        }),
        target({ period: "custom", rangeKey }),
        NOW,
    );
    assert.equal(complete.state, "immutable");

    const partial = classify(
        snapshot({
            period: "custom",
            rangeKey,
            windowFrom: new Date("2026-01-01T00:00:00.000Z"),
            windowTo: new Date("2026-01-15T00:00:00.000Z"),
            generatedAt: MONTH_AGO,
        }),
        target({ period: "custom", rangeKey }),
        NOW,
    );
    assert.equal(partial.state, "stale");
});

test("classifier never freezes internal timezone report keys", () => {
    const rangeKey = "tz:Africa/Algiers:2026-11-28";
    const result = classify(
        snapshot({ period: "custom", rangeKey, generatedAt: MONTH_AGO }),
        target({ period: "custom", rangeKey }),
        NOW,
    );
    assert.equal(result.state, "stale");
    assert.notEqual(result.reason, "immutable-range");
});

test("a non-forced sync skips collection and records completion time", async () => {
    let collectCalls = 0;
    let saved: SnapshotInput | undefined;
    const result = await syncLeaderboard("TestOrg", "month", {
        now: NOW,
        find: async () => snapshot(),
        collect: async () => {
            collectCalls += 1;
            return collectResult(NOW);
        },
        save: async (value) => {
            saved = value;
        },
        saveActivity: async () => {},
    });
    assert.equal(result.skipped, true);
    assert.equal(collectCalls, 0);

    const built = await syncLeaderboard("TestOrg", "all", {
        now: NOW,
        find: async () => null,
        collect: async (_org, _period, now) => collectResult(now),
        save: async (value) => {
            saved = value;
        },
        saveActivity: async () => {},
    });
    assert.equal(built.skipped, false);
    assert.ok(saved !== undefined);
    assert.ok(saved.generatedAt.getTime() > NOW.getTime());
    assert.equal(saved.windowTo.getTime(), NOW.getTime());
});

test("a forced run never joins a non-forced run", async () => {
    let normalStarts = 0;
    let forcedStarts = 0;
    const gates = {
        normal: () => {},
        forced: () => {},
    };
    const normalGate = new Promise<void>((resolve) => {
        gates.normal = resolve;
    });
    const forcedGate = new Promise<void>((resolve) => {
        gates.forced = resolve;
    });
    const find = async () => snapshot({ generatedAt: MONTH_AGO, windowTo: MONTH_AGO });

    const normal = syncLeaderboard("TestOrg", "month", {
        now: NOW,
        find,
        collect: async () => {
            normalStarts += 1;
            await normalGate;
            return collectResult(NOW);
        },
        save: async () => {},
        saveActivity: async () => {},
    });
    await nextTurn();
    assert.equal(normalStarts, 1);

    const forced = syncLeaderboard("TestOrg", "month", {
        now: NOW,
        find,
        force: true,
        collect: async () => {
            forcedStarts += 1;
            await forcedGate;
            return collectResult(NOW);
        },
        save: async () => {},
        saveActivity: async () => {},
    });
    await nextTurn();
    assert.equal(forcedStarts, 1);

    gates.forced();
    gates.normal();
    const [a, b] = await Promise.all([normal, forced]);
    assert.equal(a.skipped, false);
    assert.equal(b.skipped, false);
});

test("a non-forced caller may join an in-flight forced run", async () => {
    let starts = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const options = {
        now: NOW,
        find: async () => snapshot({ generatedAt: MONTH_AGO, windowTo: MONTH_AGO }),
        save: async () => {},
        saveActivity: async () => {},
    };
    const forced = syncLeaderboard("TestOrg", "month", {
        ...options,
        force: true,
        collect: async () => {
            starts += 1;
            await gate;
            return collectResult(NOW);
        },
    });
    const ordinary = syncLeaderboard("TestOrg", "month", {
        ...options,
        collect: async () => {
            starts += 1;
            return collectResult(NOW);
        },
    });
    release();
    const [a, b] = await Promise.all([forced, ordinary]);
    assert.equal(starts, 1);
    assert.equal(a.generatedAt.getTime(), b.generatedAt.getTime());
});
