import assert from "node:assert/strict";
import { test } from "node:test";
import { createCallerBudget } from "./callerBudget.js";

const WINDOW_MS = 60_000;

test("a caller can spend up to the limit, then has to wait", () => {
    let now = 1_000;
    const budget = createCallerBudget(2, WINDOW_MS, () => now);

    assert.deepEqual(budget.tryConsume("a"), { allowed: true });
    assert.deepEqual(budget.tryConsume("a"), { allowed: true });

    now += 10_000;
    assert.deepEqual(budget.tryConsume("a"), { allowed: false, retryAfterMs: 50_000 });
});

test("a refused request does not push the wait further", () => {
    let now = 0;
    const budget = createCallerBudget(1, WINDOW_MS, () => now);

    budget.tryConsume("a");
    now = 30_000;
    budget.tryConsume("a");
    now = 59_000;
    assert.deepEqual(budget.tryConsume("a"), { allowed: false, retryAfterMs: 1_000 });
});

test("the budget comes back when the window ends", () => {
    let now = 0;
    const budget = createCallerBudget(1, WINDOW_MS, () => now);

    budget.tryConsume("a");
    now = WINDOW_MS;
    assert.deepEqual(budget.tryConsume("a"), { allowed: true });
});

test("callers do not share a budget", () => {
    const budget = createCallerBudget(1, WINDOW_MS, () => 0);

    assert.deepEqual(budget.tryConsume("a"), { allowed: true });
    assert.deepEqual(budget.tryConsume("b"), { allowed: true });
    assert.equal(budget.tryConsume("a").allowed, false);
});
