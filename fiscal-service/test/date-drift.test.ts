import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_ENGINE_OPTIONS } from "../src/engine/engine.js";

describe("receipt date drift", () => {
  it("the default allowance stays under the ~60 s at which ZIMRA flags a future-dated receipt (RCPT031, measured 2026-12-15)", () => {
    assert.ok(DEFAULT_ENGINE_OPTIONS.maxDateDriftMs <= 50_000, `maxDateDriftMs is ${DEFAULT_ENGINE_OPTIONS.maxDateDriftMs}`);
  });
});
