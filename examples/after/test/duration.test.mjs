import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTimeout } from "../src/duration.mjs";

test("keeps a numeric timeout", () => {
  assert.equal(parseTimeout(500), 500);
});

test("converts seconds to milliseconds", () => {
  assert.equal(parseTimeout("2s"), 2000);
});
