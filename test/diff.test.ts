import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { diffBundles, formatDiffMarkdown, formatDiffTerminal } from "../src/diff.ts";
import type { FlagBundle } from "../src/types.ts";

const CLI = resolve("bin/edgeflag.ts");

describe("edgeflag diff", () => {
  const before: FlagBundle = {
    version: "1.0.0",
    flags: {
      removedFlag: { enabled: true, fallbackValue: false },
      killMe: { enabled: true, killSwitch: false, fallbackValue: false },
      gradual: { enabled: true, fallbackValue: false, rollout: { percentage: 10 } },
      fbChange: { enabled: true, fallbackValue: "old" },
      unchanged: { enabled: true, fallbackValue: true },
    },
  };

  const after: FlagBundle = {
    version: "1.1.0",
    flags: {
      addedFlag: { enabled: true, fallbackValue: false },
      killMe: { enabled: true, killSwitch: true, fallbackValue: false },
      gradual: { enabled: true, fallbackValue: false, rollout: { percentage: 100 } },
      fbChange: { enabled: true, fallbackValue: "new" },
      unchanged: { enabled: true, fallbackValue: true },
    },
  };

  it("detects added, removed, changed flags and all 4 risk types", () => {
    const diff = diffBundles(before, after);
    assert.equal(diff.added, 1);
    assert.equal(diff.removed, 1);
    assert.equal(diff.changed, 3);
    assert.equal(diff.risks.length, 4);

    const codes = new Set(diff.risks.map((r) => r.code));
    assert.deepEqual(
      [...codes].sort(),
      ["FALLBACK_CHANGED", "FLAG_REMOVED", "FULL_ROLLOUT_100", "KILL_SWITCH_CHANGED"],
    );

    const term = formatDiffTerminal(diff);
    assert.ok(term.includes("1 added, 1 removed, 3 changed, 4 risk(s)"));

    const md = formatDiffMarkdown(diff);
    assert.ok(md.includes("## EdgeFlag Diff"));
    assert.ok(md.includes("KILL_SWITCH_CHANGED"));
  });

  it("returns exit code 1 with --fail-on-risk when risks exist, 0 otherwise", () => {
    const dir = mkdtempSync(join(tmpdir(), "edgeflag-diff-cli-"));
    const bPath = join(dir, "before.json");
    const aPath = join(dir, "after.json");
    writeFileSync(bPath, JSON.stringify(before), "utf8");
    writeFileSync(aPath, JSON.stringify(after), "utf8");
    try {
      const risky = spawnSync(
        process.execPath,
        [CLI, "diff", `--before=${bPath}`, `--after=${aPath}`, "--format=markdown", "--fail-on-risk"],
        { encoding: "utf8" },
      );
      assert.equal(risky.status, 1);
      assert.ok(risky.stdout.includes("## EdgeFlag Diff"));

      const safe = spawnSync(
        process.execPath,
        [CLI, "diff", `--before=${bPath}`, `--after=${bPath}`, "--format=json", "--fail-on-risk"],
        { encoding: "utf8" },
      );
      assert.equal(safe.status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
