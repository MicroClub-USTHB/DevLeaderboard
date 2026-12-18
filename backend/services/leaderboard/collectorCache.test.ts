import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryCache } from "./collectorCache.js";

test("an entry stored for another version is a miss", async () => {
    const cache = createMemoryCache();
    await cache.set("pullCommits", "org/repo#1", "sha-a", ["commit"]);

    assert.deepEqual(await cache.get("pullCommits", "org/repo#1", "sha-a"), ["commit"]);
    assert.equal(await cache.get("pullCommits", "org/repo#1", "sha-b"), undefined);
    assert.equal(await cache.get("pullCommits", "org/repo#2", "sha-a"), undefined);
});

test("a stored value is a copy, so later changes to the original do not leak in", async () => {
    const cache = createMemoryCache();
    const value = [{ sha: "a" }];
    await cache.set("pullCommits", "org/repo#1", "v", value);
    value.push({ sha: "b" });

    assert.deepEqual(await cache.get("pullCommits", "org/repo#1", "v"), [{ sha: "a" }]);
});
