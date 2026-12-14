import assert from "node:assert/strict";
import { test } from "node:test";
import {
    createActivityCollector,
    MAX_ACTIVITY_PER_TYPE,
} from "./activity.js";
import type { ActivityEvent } from "./types.js";

const at = (minute: number): Date => new Date(`2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`);

const event = (minute: number, title = `event ${minute}`): ActivityEvent => ({
    type: "commit",
    action: "committed",
    repo: "MicroClub/MCID",
    title,
    url: `https://github.com/MicroClub/MCID/commit/${minute}`,
    occurredAt: at(minute),
});

test("the same act recorded twice is one event", () => {
    const collector = createActivityCollector();

    collector.record("Alice", "commit:abc", event(1));
    collector.record("alice", "commit:abc", event(1));

    const activity = collector.finish();
    assert.equal(activity.size, 1);
    assert.equal(activity.get("alice")?.length, 1);
});

test("events are returned newest first, keyed by lowercased login", () => {
    const collector = createActivityCollector();

    collector.record("Alice", "one", event(1));
    collector.record("Alice", "three", event(3));
    collector.record("Alice", "two", event(2));

    assert.deepEqual(
        collector.finish().get("alice")?.map((item) => item.title),
        ["event 3", "event 2", "event 1"],
    );
});

test("each type is capped independently and keeps the newest", () => {
    const collector = createActivityCollector();

    for (let minute = 1; minute <= MAX_ACTIVITY_PER_TYPE; minute += 1) {
        collector.record("alice", `commit-${minute}`, event(minute));
    }
    collector.record("alice", "issue-1", {
        ...event(5),
        type: "issue",
        action: "opened",
    });
    collector.record("alice", "commit-newest", event(59));

    const events = collector.finish().get("alice") ?? [];
    const commits = events.filter((item) => item.type === "commit");
    const issues = events.filter((item) => item.type === "issue");

    assert.equal(commits.length, MAX_ACTIVITY_PER_TYPE);
    assert.equal(issues.length, 1);
    assert.equal(commits[0]?.title, "event 59");
    assert.equal(commits.at(-1)?.title, "event 2");
});

test("an older event that exceeds the cap is dropped, not queued", () => {
    const collector = createActivityCollector();

    for (let minute = 20; minute < 20 + MAX_ACTIVITY_PER_TYPE; minute += 1) {
        collector.record("alice", `commit-${minute}`, event(minute));
    }
    collector.record("alice", "old", event(1));

    const commits = (collector.finish().get("alice") ?? []).filter((item) => item.type === "commit");
    assert.equal(commits.length, MAX_ACTIVITY_PER_TYPE);
    assert.equal(commits.some((item) => item.title === "event 1"), false);
});

test("logins are stored separately and finish is safe to call twice", () => {
    const collector = createActivityCollector();

    collector.record("alice", "a", event(1));
    collector.record("bob", "b", event(2));

    const first = collector.finish();
    const second = collector.finish();

    assert.deepEqual([...first.keys()].sort(), ["alice", "bob"]);
    assert.deepEqual(
        second.get("bob")?.map((item) => item.title),
        ["event 2"],
    );
});
