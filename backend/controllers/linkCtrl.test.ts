import assert from "node:assert/strict";
import { test } from "node:test";

process.env.GITHUB_TOKEN ??= "test-token";
process.env.LEADERBOARD_ORGS ??= "";
process.env.LEADERBOARD_EXTRA_REPOS ??= "";

const { safeReturnPath } = await import("./linkCtrl.js");

test("safeReturnPath falls back to the Dev tab when missing or invalid", () => {
    for (const value of [undefined, null, 123, "", `/${"a".repeat(500)}`]) {
        assert.equal(safeReturnPath(value), "/?scope=dev");
    }
});

test("safeReturnPath rejects external, protocol-relative, backslash, and control-char paths", () => {
    for (const value of [
        "https://evil.example",
        "relative/path",
        "//evil.example",
        "/\\evil.example",
        "/foo\\bar",
        "/path\nHeader: bad",
    ]) {
        assert.equal(safeReturnPath(value), "/?scope=dev", String(value));
    }
});

test("safeReturnPath preserves valid same-site paths", () => {
    for (const value of [
        "/",
        "/?scope=dev",
        "/leaderboard/MicroClub-USTHB?scope=dev",
        "/leaderboard/MicroClub-USTHB?scope=dev&period=month",
    ]) {
        assert.equal(safeReturnPath(value), value);
    }
});
