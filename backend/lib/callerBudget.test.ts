import assert from "node:assert/strict";
import { test } from "node:test";
import { ipKeyGenerator } from "express-rate-limit";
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

test("IPv6 addresses of one network share a budget when keyed like the refresh limiter", () => {
    const budget = createCallerBudget(1, WINDOW_MS, () => 0);
    const spend = (ip: string) => budget.tryConsume(ipKeyGenerator(ip)).allowed;

    assert.equal(spend("2001:db8:abcd:12::1"), true);
    // Another address of the same visitor: no second budget.
    assert.equal(spend("2001:db8:abcd:12:ffff::9"), false);
    assert.equal(spend("2001:db8:abcd:34::1"), false);
    // Another network, and an IPv4 address, are other callers.
    assert.equal(spend("2001:db8:abce::1"), true);
    assert.equal(spend("203.0.113.9"), true);
});
