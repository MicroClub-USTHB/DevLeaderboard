import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyAlumniFilter } from "./alumni.js";
import type { SnapshotContributor } from "./types.js";

const entry = (login: string, rank: number, score: number): SnapshotContributor => ({
    key: `key-${login}`,
    login,
    avatarUrl: "",
    commits: score,
    pullRequests: 0,
    reviews: 0,
    issues: 0,
    score,
    rank,
});

// Ranked board: alice (current), Bob (alumni, mixed case), carol (current), dave (alumni).
const board = [entry("alice", 1, 40), entry("Bob", 2, 30), entry("carol", 3, 20), entry("dave", 4, 10)];
const alumni = new Set(["bob", "dave"]);

const logins = (entries: { login: string }[]): string[] => entries.map((item) => item.login);

describe("applyAlumniFilter", () => {
    it("include keeps everyone with their ranks and tags alumni", () => {
        const result = applyAlumniFilter(board, alumni, "include");

        assert.deepEqual(logins(result), ["alice", "Bob", "carol", "dave"]);
        assert.deepEqual(result.map((item) => item.rank), [1, 2, 3, 4]);
        assert.deepEqual(result.map((item) => item.alumni), [false, true, false, true]);
    });

    it("exclude shows current members only, ranked 1..n", () => {
        const result = applyAlumniFilter(board, alumni, "exclude");

        assert.deepEqual(logins(result), ["alice", "carol"]);
        assert.deepEqual(result.map((item) => item.rank), [1, 2]);
        assert.ok(result.every((item) => item.alumni === false));
    });

    it("only shows alumni only, ranked 1..n in board order", () => {
        const result = applyAlumniFilter(board, alumni, "only");

        assert.deepEqual(logins(result), ["Bob", "dave"]);
        assert.deepEqual(result.map((item) => item.rank), [1, 2]);
        assert.ok(result.every((item) => item.alumni === true));
    });

    it("matches logins case-insensitively", () => {
        const result = applyAlumniFilter([entry("DAVE", 1, 5)], new Set(["dave"]), "only");
        assert.deepEqual(logins(result), ["DAVE"]);
    });

    it("counts people who never linked their GitHub as current members", () => {
        const result = applyAlumniFilter(board, new Set(), "exclude");
        assert.equal(result.length, board.length);
    });

    it("never changes the stored board it was given", () => {
        const stored = board.map((item) => ({ ...item }));
        applyAlumniFilter(stored, alumni, "exclude");
        applyAlumniFilter(stored, alumni, "only");

        assert.deepEqual(stored, board);
    });
});
