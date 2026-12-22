import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

const ACTION_PATH = resolve(".");
const ACTION_YML = join(ACTION_PATH, "action.yml");

interface ParsedStep {
  env: Record<string, string>;
  run: string;
}

function parseActionStep(ymlPath: string): ParsedStep {
  const lines = readFileSync(ymlPath, "utf8").split("\n");
  const env: Record<string, string> = {};
  const runLines: string[] = [];
  let section: "none" | "env" | "run" = "none";
  let runIndent = 0;

  for (const line of lines) {
    if (section === "run") {
      if (line.trim() === "") {
        runLines.push("");
        continue;
      }
      const indent = line.length - line.trimStart().length;
      if (indent < runIndent) {
        section = "none";
      } else {
        runLines.push(line.slice(runIndent));
        continue;
      }
    }

    if (/^\s{6}env:\s*$/.test(line)) {
      section = "env";
      continue;
    }
    if (/^\s{6}run:\s*\|\s*$/.test(line)) {
      section = "run";
      runIndent = 8;
      continue;
    }
    if (section === "env") {
      const m = line.match(/^\s{8}([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
      if (m) {
        env[m[1]] = m[2].trim();
      } else if (line.trim() !== "") {
        section = "none";
      }
    }
  }

  return { env, run: runLines.join("\n") };
}

function substitute(template: string, inputs: Record<string, string>): string {
  return template.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_match, expr: string) => {
    if (expr === "github.action_path") return ACTION_PATH;
    if (expr.startsWith("inputs.")) {
      const key = expr.slice("inputs.".length);
      return inputs[key] ?? "";
    }
    return "";
  });
}

function runAction(inputs: Record<string, string>, cwd: string, summaryFile: string) {
  const step = parseActionStep(ACTION_YML);
  const fullInputs: Record<string, string> = {
    config: "flags.json",
    "base-config": "",
    "fail-on-risk": "false",
    ...inputs,
  };
  const script = substitute(step.run, fullInputs);
  const stepEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GITHUB_STEP_SUMMARY: summaryFile,
  };
  for (const [k, v] of Object.entries(step.env)) {
    stepEnv[k] = substitute(v, fullInputs);
  }

  return spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd,
    env: stepEnv,
    encoding: "utf8",
  });
}

describe("edgeflag action.yml", () => {
  it("does not interpolate ${{ }} directly inside run:", () => {
    const step = parseActionStep(ACTION_YML);
    assert.ok(!step.run.includes("${{"), "run: block must pass inputs via env: instead of ${{ }}");
  });

  it("validates a good flags.json and writes GITHUB_STEP_SUMMARY", () => {
    const dir = mkdtempSync(join(tmpdir(), "ef-action-pass-"));
    const summaryFile = join(dir, "summary.md");
    const cfg = join(dir, "flags.json");
    writeFileSync(
      cfg,
      JSON.stringify({ version: "1.0.0", flags: { beta: { enabled: true, fallbackValue: false } } }),
      "utf8",
    );
    try {
      const res = runAction({ config: cfg }, dir, summaryFile);
      assert.equal(res.status, 0, res.stdout + res.stderr);
      assert.ok(res.stdout.includes("Valid flag bundle"));
      assert.ok(readFileSync(summaryFile, "utf8").includes("Valid flag bundle"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails on risky diff with fail-on-risk=true and preserves Markdown summary", () => {
    const dir = mkdtempSync(join(tmpdir(), "ef-action-diff-"));
    const summaryFile = join(dir, "summary.md");
    const baseCfg = join(dir, "base.json");
    const nextCfg = join(dir, "next.json");
    writeFileSync(
      baseCfg,
      JSON.stringify({ version: "1.0.0", flags: { beta: { enabled: true, killSwitch: false, fallbackValue: false } } }),
      "utf8",
    );
    writeFileSync(
      nextCfg,
      JSON.stringify({ version: "1.1.0", flags: { beta: { enabled: true, killSwitch: true, fallbackValue: false } } }),
      "utf8",
    );
    try {
      const res = runAction(
        { config: nextCfg, "base-config": baseCfg, "fail-on-risk": "true" },
        dir,
        summaryFile,
      );
      assert.notEqual(res.status, 0);
      assert.ok(res.stdout.includes("## EdgeFlag Diff"), `missing diff report: ${res.stdout}`);
      assert.ok(res.stdout.includes("KILL_SWITCH_CHANGED"));
      assert.ok(readFileSync(summaryFile, "utf8").includes("KILL_SWITCH_CHANGED"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not execute command injection payloads in config or base-config", () => {
    const dir = mkdtempSync(join(tmpdir(), "ef-action-inj-"));
    const summaryFile = join(dir, "summary.md");
    const marker = join(dir, "hacked");
    try {
      runAction(
        { config: `$(touch ${marker})`, "base-config": `$(touch ${marker})` },
        dir,
        summaryFile,
      );
      assert.equal(existsSync(marker), false, "command injection executed!");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
