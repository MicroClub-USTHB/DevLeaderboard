import assert from "node:assert/strict";
import { validateHeaderValue } from "node:http";
import { test } from "node:test";
import { toHeaderValue } from "./headerValue.js";

test("printable ASCII is kept as it is", () => {
    const etag = 'W/"1764417600000-global-all-12-50-0-month-octo cat"';
    assert.equal(toHeaderValue(etag), etag);
});

test("non-Latin-1 text becomes a valid header value", () => {
    for (const query of ["م", "محمد", "日本", "😀", "é", "a\u0000b", "\ud800"]) {
        const value = toHeaderValue(`W/"1-global-all-0-50-0-month-${query}"`);
        assert.doesNotThrow(() => validateHeaderValue("ETag", value), query);
    }
    assert.equal(toHeaderValue("م"), "%D9%85");
});

test("different values never encode to the same one", () => {
    assert.notEqual(toHeaderValue("م"), toHeaderValue("%D9%85"));
    assert.equal(toHeaderValue("%"), "%25");
});
