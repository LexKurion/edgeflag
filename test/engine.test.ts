import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateFlag, validateBundle } from "../src/engine.ts";
import type { FlagBundle } from "../src/types.ts";

const bundle: FlagBundle = {
  version: "1.0.0",
  flags: {
    "kill-demo": {
      enabled: true,
      killSwitch: true,
      fallbackValue: "safe",
      defaultValue: "risky",
    },
    "off-flag": {
      enabled: false,
      fallbackValue: false,
      defaultValue: true,
    },
    "targeted": {
      enabled: true,
      fallbackValue: false,
      rules: [
        {
          name: "pro-mobile",
          conditions: [
            { attribute: "plan", operator: "in", value: ["pro", "enterprise"] },
            { attribute: "appVersion", operator: "semver_gte", value: "2.3.0" },
            { attribute: "email", operator: "ends_with", value: "@acme.io" },
          ],
          serve: true,
        },
        {
          name: "high-score",
          conditions: [
            { attribute: "score", operator: "gte", value: 90 },
            { attribute: "region", operator: "regex", value: "^(us|eu)-" },
          ],
          serve: "vip",
        },
      ],
    },
    "rollout-30": {
      enabled: true,
      fallbackValue: false,
      rollout: { attribute: "userId", percentage: 30, value: true },
    },
    "ab-split": {
      enabled: true,
      fallbackValue: "a",
      rollout: {
        attribute: "userId",
        variants: [
          { value: "a", weight: 50 },
          { value: "b", weight: 50 },
        ],
      },
    },
  },
};

describe("EdgeFlag engine", () => {
  it("validates bundle structure", () => {
    assert.equal(validateBundle(bundle).valid, true);
    assert.equal(validateBundle({ version: "", flags: {} }).valid, false);
  });

  it("respects kill switch, disabled, and missing precedence", () => {
    assert.equal(evaluateFlag(bundle, "missing", {}, "fb").reason, "FLAG_NOT_FOUND");
    assert.equal(evaluateFlag(bundle, "missing", {}, "fb").value, "fb");
    assert.deepEqual(evaluateFlag(bundle, "kill-demo"), {
      flagKey: "kill-demo",
      value: "safe",
      reason: "KILL_SWITCH",
    });
    assert.equal(evaluateFlag(bundle, "off-flag").reason, "DISABLED");
    assert.equal(evaluateFlag(bundle, "off-flag").value, false);
  });

  it("evaluates targeting operators accurately", () => {
    const m1 = evaluateFlag(bundle, "targeted", {
      plan: "pro",
      appVersion: "2.5.1",
      email: "alex@acme.io",
    });
    assert.equal(m1.value, true);
    assert.equal(m1.ruleName, "pro-mobile");

    const m2 = evaluateFlag(bundle, "targeted", {
      plan: "free",
      score: 95,
      region: "eu-west-1",
    });
    assert.equal(m2.value, "vip");
    assert.equal(m2.ruleName, "high-score");

    const miss = evaluateFlag(bundle, "targeted", { plan: "free", score: 10 });
    assert.equal(miss.reason, "DEFAULT_FALLBACK");
    assert.equal(miss.value, false);
  });

  it("produces deterministic and accurate statistical percentage rollouts over 10k users", () => {
    let enabled = 0;
    let aCount = 0;
    for (let i = 0; i < 10_000; i += 1) {
      const ctx = { userId: `user-${i}` };
      if (evaluateFlag(bundle, "rollout-30", ctx).value === true) enabled += 1;
      if (evaluateFlag(bundle, "ab-split", ctx).value === "a") aCount += 1;
    }
    const pct = (enabled / 10_000) * 100;
    const splitPct = (aCount / 10_000) * 100;
    assert.ok(pct > 27 && pct < 33, `expected ~30%, got ${pct.toFixed(2)}%`);
    assert.ok(splitPct > 47 && splitPct < 53, `expected ~50%, got ${splitPct.toFixed(2)}%`);

    // Determinism
    const first = evaluateFlag(bundle, "rollout-30", { userId: "sticky-42" });
    const second = evaluateFlag(bundle, "rollout-30", { userId: "sticky-42" });
    assert.deepEqual(first, second);
  });
});
