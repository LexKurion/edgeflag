#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { diffBundles, formatDiffMarkdown, formatDiffTerminal } from "../src/diff.ts";
import { evaluateFlag, validateBundle } from "../src/engine.ts";
import { createEdgeFlagServer } from "../src/server.ts";
import type { EvaluationContext, FlagBundle } from "../src/types.ts";

const STARTER_BUNDLE: FlagBundle = {
  version: "1.0.0",
  updatedAt: new Date().toISOString(),
  flags: {
    "new-checkout": {
      enabled: true,
      killSwitch: false,
      description: "Gradual rollout for the new checkout flow",
      fallbackValue: false,
      defaultValue: false,
      rules: [
        {
          name: "beta-users",
          conditions: [{ attribute: "plan", operator: "eq", value: "enterprise" }],
          serve: true,
        },
      ],
      rollout: {
        attribute: "userId",
        percentage: 25,
        value: true,
      },
    },
    "pricing-variant": {
      enabled: true,
      fallbackValue: "control",
      rollout: {
        attribute: "userId",
        variants: [
          { value: "control", weight: 50 },
          { value: "annual-first", weight: 50 },
        ],
      },
    },
  },
};

function printHelp(): void {
  console.log(`edgeflag — Edge-Native Feature Flags & Kill Switches (LexKurion)

Usage:
  edgeflag init [--out flags.json]
  edgeflag validate <flags.json>
  edgeflag diff --before <old.json> --after <new.json> [--format terminal|json|markdown] [--fail-on-risk]
  edgeflag eval <flagKey> --config <flags.json> [--context '{"userId":"u1"}']
  edgeflag serve --config <flags.json> [--port 8788] [--host 127.0.0.1] [--token <adminToken>]
  edgeflag --help
`);
}

function getFlag(args: string[], flag: string): string | undefined {
  const prefix = `${flag}=`;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
      return value;
    }
    if (args[i].startsWith(prefix)) return args[i].slice(prefix.length);
  }
  return undefined;
}

function loadBundle(file: string): FlagBundle | null {
  const raw = JSON.parse(readFileSync(resolve(file), "utf8")) as unknown;
  const outcome = validateBundle(raw);
  if (outcome.valid) return raw as FlagBundle;
  console.error(`Invalid flag bundle (${outcome.errors.length} error(s)):`);
  for (const err of outcome.errors) console.error(`  - ${err}`);
  process.exitCode = 1;
  return null;
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    printHelp();
    return;
  }

  const command = argv[0];

  if (command === "init") {
    const outPath = resolve(getFlag(argv, "--out") ?? "flags.json");
    if (existsSync(outPath) && !argv.includes("--force")) {
      console.error(`File already exists: ${outPath} (use --force to overwrite)`);
      process.exitCode = 1;
      return;
    }
    writeFileSync(outPath, `${JSON.stringify(STARTER_BUNDLE, null, 2)}\n`, "utf8");
    console.log(`Created starter flag bundle at ${outPath}`);
    return;
  }

  if (command === "validate") {
    const file = argv[1];
    if (!file) {
      console.error("Usage: edgeflag validate <flags.json>");
      process.exitCode = 1;
      return;
    }
    if (loadBundle(file)) console.log(`Valid flag bundle: ${file}`);
    return;
  }

  if (command === "diff") {
    const beforeFile = getFlag(argv, "--before");
    const afterFile = getFlag(argv, "--after");
    if (!beforeFile || !afterFile) {
      console.error("Usage: edgeflag diff --before <old.json> --after <new.json> [--format terminal|json|markdown] [--fail-on-risk]");
      process.exitCode = 1;
      return;
    }
    const format = getFlag(argv, "--format") ?? "terminal";
    if (!["terminal", "json", "markdown"].includes(format)) {
      console.error(`Unknown --format "${format}". Use terminal, json or markdown.`);
      process.exitCode = 1;
      return;
    }
    const before = loadBundle(beforeFile);
    if (!before) return;
    const after = loadBundle(afterFile);
    if (!after) return;

    const diff = diffBundles(before, after);
    if (format === "json") {
      console.log(JSON.stringify(diff, null, 2));
    } else if (format === "markdown") {
      console.log(formatDiffMarkdown(diff));
    } else {
      console.log(formatDiffTerminal(diff));
    }

    if (argv.includes("--fail-on-risk") && diff.risks.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "eval") {
    const flagKey = argv[1];
    const configFile = getFlag(argv, "--config") ?? "flags.json";
    if (!flagKey) {
      console.error("Usage: edgeflag eval <flagKey> --config <flags.json> [--context '{}']");
      process.exitCode = 1;
      return;
    }
    const bundle = loadBundle(configFile);
    if (!bundle) return;
    const ctxRaw = getFlag(argv, "--context");
    const context = (ctxRaw ? JSON.parse(ctxRaw) : {}) as EvaluationContext;
    console.log(JSON.stringify(evaluateFlag(bundle, flagKey, context), null, 2));
    return;
  }

  if (command === "serve") {
    const configFile = getFlag(argv, "--config") ?? "flags.json";
    const bundle = loadBundle(configFile);
    if (!bundle) return;
    const port = Number(getFlag(argv, "--port") ?? 8788);
    const host = getFlag(argv, "--host") ?? "127.0.0.1";
    const adminToken = getFlag(argv, "--token");
    if (!adminToken && !["127.0.0.1", "localhost", "::1"].includes(host)) {
      console.error(`Refusing to listen on ${host} without --token: anyone who can reach it could flip kill switches.`);
      process.exitCode = 1;
      return;
    }

    const server = createEdgeFlagServer({ bundle, adminToken });
    server.listen(port, host, () => {
      console.log(`EdgeFlag listening on http://${host}:${port}`);
    });
    return;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exitCode = 1;
}

try {
  main();
} catch (err: unknown) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
