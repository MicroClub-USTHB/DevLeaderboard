import assert from "node:assert/strict";
import { test } from "node:test";
import { createSerialQueue } from "./serialQueue.js";

test("tasks never overlap and keep their order", async () => {
    const enqueue = createSerialQueue();
    const events: string[] = [];
    const task = (name: string) => async () => {
        events.push(`${name} starts`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        events.push(`${name} ends`);
        return name;
    };

    assert.deepEqual(await Promise.all([enqueue(task("a")), enqueue(task("b"))]), ["a", "b"]);
    assert.deepEqual(events, ["a starts", "a ends", "b starts", "b ends"]);
});

test("a failed task rejects for its caller and the next one still runs", async () => {
    const enqueue = createSerialQueue();
    const failed = enqueue(async () => {
        throw new Error("GitHub is down");
    });
    const next = enqueue(async () => "done");

    await assert.rejects(failed, /GitHub is down/);
    assert.equal(await next, "done");
});
