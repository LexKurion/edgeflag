import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchesCondition } from "../src/engine.ts";

const atLeast = (actual: string, value: string) =>
  matchesCondition({ attribute: "v", operator: "semver_gte", value }, { v: actual });

describe("semver_gte", () => {
  it("puts a prerelease before its release", () => {
    assert.equal(atLeast("2.0.0-beta.1", "2.0.0"), false);
    assert.equal(atLeast("v2.0.0-rc.1+build.5", "2.0.0"), false);
    assert.equal(atLeast("2.0.0", "2.0.0"), true);
    assert.equal(atLeast("2.0.0+build-7", "2.0.0"), true);
    assert.equal(atLeast("2.0.1-beta", "2.0.0"), true);
    assert.equal(atLeast("2.0.0", "2.0.0-beta"), true);
    assert.equal(atLeast("2.0.0-beta", "2.0.0-beta"), true);
  });
});
