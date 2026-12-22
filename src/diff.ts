import type {
  BundleDiff,
  DiffRisk,
  FlagBundle,
  FlagDefinition,
  FlagDiffEntry,
  FlagFieldChange,
} from "./types.ts";

const DIFF_FIELDS: readonly (keyof FlagDefinition)[] = [
  "enabled",
  "killSwitch",
  "fallbackValue",
  "defaultValue",
  "rules",
  "rollout",
];

function stableStringify(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function sameValue(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

/**
 * The one value a flag serves to everybody its targeting rules leave over,
 * or undefined when they are split. Follows the order used by evaluateFlag.
 */
function servedToEveryone(flag: FlagDefinition): { value: unknown } | undefined {
  if (flag.killSwitch || !flag.enabled) return { value: flag.fallbackValue };

  const catchAll = flag.rules?.find((rule) => rule.conditions.length === 0);
  if (catchAll) return { value: catchAll.serve };

  const weighted = flag.rollout?.variants?.filter((v) => v.weight > 0) ?? [];
  if (weighted.length > 0) {
    return weighted.every((v) => sameValue(v.value, weighted[0].value))
      ? { value: weighted[0].value }
      : undefined;
  }

  const percentage = flag.rollout?.percentage;
  if (percentage !== undefined) {
    if (percentage >= 100) return { value: flag.rollout?.value ?? true };
    return percentage <= 0 ? { value: flag.fallbackValue } : undefined;
  }

  return { value: "defaultValue" in flag ? flag.defaultValue : flag.fallbackValue };
}

/** The non-fallback value that starts reaching everyone with this change, if any. */
function newlyReleased(
  prev: FlagDefinition | undefined,
  next: FlagDefinition,
): { value: unknown } | undefined {
  const now = servedToEveryone(next);
  if (!now || sameValue(now.value, next.fallbackValue)) return undefined;
  const was = prev && servedToEveryone(prev);
  return was && sameValue(was.value, now.value) ? undefined : now;
}

export function diffBundles(before: FlagBundle, after: FlagBundle): BundleDiff {
  const beforeKeys = Object.keys(before.flags).filter((k) => Object.hasOwn(before.flags, k));
  const afterKeys = Object.keys(after.flags).filter((k) => Object.hasOwn(after.flags, k));
  const allKeys = [...new Set([...beforeKeys, ...afterKeys])].sort();

  const entries: FlagDiffEntry[] = [];
  const risks: DiffRisk[] = [];

  for (const key of allKeys) {
    const inBefore = Object.hasOwn(before.flags, key);
    const inAfter = Object.hasOwn(after.flags, key);

    if (!inBefore && inAfter) {
      const next = after.flags[key];
      entries.push({ flagKey: key, status: "added", changes: [] });
      const released = newlyReleased(undefined, next);
      if (released) {
        risks.push({
          flagKey: key,
          code: "FULL_ROLLOUT_100",
          message: `New flag ${JSON.stringify(key)} starts by serving ${JSON.stringify(released.value)} to everyone`,
        });
      }
      continue;
    }

    if (inBefore && !inAfter) {
      entries.push({ flagKey: key, status: "removed", changes: [] });
      risks.push({
        flagKey: key,
        code: "FLAG_REMOVED",
        message: `Flag ${JSON.stringify(key)} was removed (active callers will fall back to code defaults)`,
      });
      continue;
    }

    const prev = before.flags[key];
    const next = after.flags[key];
    const changes: FlagFieldChange[] = [];

    for (const field of DIFF_FIELDS) {
      if (stableStringify(prev[field]) !== stableStringify(next[field])) {
        changes.push({ field, before: prev[field], after: next[field] });
      }
    }

    if (changes.length > 0) {
      entries.push({ flagKey: key, status: "changed", changes });

      if (Boolean(prev.killSwitch) !== Boolean(next.killSwitch)) {
        risks.push({
          flagKey: key,
          code: "KILL_SWITCH_CHANGED",
          message: `Kill switch on ${JSON.stringify(key)} changed from ${Boolean(prev.killSwitch)} to ${Boolean(next.killSwitch)}`,
        });
      }
      if (stableStringify(prev.fallbackValue) !== stableStringify(next.fallbackValue)) {
        risks.push({
          flagKey: key,
          code: "FALLBACK_CHANGED",
          message: `Fallback value on ${JSON.stringify(key)} changed from ${JSON.stringify(prev.fallbackValue)} to ${JSON.stringify(next.fallbackValue)}`,
        });
      }
      const released = newlyReleased(prev, next);
      if (released) {
        risks.push({
          flagKey: key,
          code: "FULL_ROLLOUT_100",
          message: `Flag ${JSON.stringify(key)} now serves ${JSON.stringify(released.value)} to everyone`,
        });
      }
    }
  }

  return {
    added: entries.filter((e) => e.status === "added").length,
    removed: entries.filter((e) => e.status === "removed").length,
    changed: entries.filter((e) => e.status === "changed").length,
    entries,
    risks,
  };
}

/** Keep a key on one line, so it cannot start a line of its own in a CI log. */
function terminalKey(key: string): string {
  return /[\u0000-\u001f\u007f]/.test(key) ? JSON.stringify(key) : key;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[&<>|`*[\]\\]/g, (char) => `&#${char.charCodeAt(0)};`);
}

function markdownKey(key: string): string {
  return /^[\w.:/ -]+$/.test(key) ? `\`${key}\`` : `<code>${escapeMarkdown(terminalKey(key))}</code>`;
}

export function formatDiffTerminal(diff: BundleDiff): string {
  const lines: string[] = [];
  lines.push(
    `EdgeFlag Diff — ${diff.added} added, ${diff.removed} removed, ${diff.changed} changed, ${diff.risks.length} risk(s)`,
  );
  for (const entry of diff.entries) {
    if (entry.status === "added") {
      lines.push(`  [+] ${terminalKey(entry.flagKey)}`);
    } else if (entry.status === "removed") {
      lines.push(`  [-] ${terminalKey(entry.flagKey)}`);
    } else {
      const fields = entry.changes.map((c) => c.field).join(", ");
      lines.push(`  [~] ${terminalKey(entry.flagKey)} (${fields})`);
    }
  }
  for (const risk of diff.risks) {
    lines.push(`  [RISK:${risk.code}] ${risk.message}`);
  }
  return lines.join("\n");
}

export function formatDiffMarkdown(diff: BundleDiff): string {
  const lines: string[] = [];
  lines.push("## EdgeFlag Diff");
  lines.push("");
  lines.push(
    `**Summary:** ${diff.added} added · ${diff.removed} removed · ${diff.changed} changed · ${diff.risks.length} risk(s)`,
  );
  if (diff.entries.length > 0) {
    lines.push("");
    lines.push("| Flag | Change | Fields |");
    lines.push("| :--- | :---: | :--- |");
    for (const entry of diff.entries) {
      const fields =
        entry.changes.length === 0 ? "—" : entry.changes.map((c) => `\`${c.field}\``).join(", ");
      lines.push(`| ${markdownKey(entry.flagKey)} | ${entry.status} | ${fields} |`);
    }
  }
  if (diff.risks.length > 0) {
    lines.push("");
    lines.push("### High-Risk Changes");
    for (const risk of diff.risks) {
      lines.push(`- **${risk.code}**: ${escapeMarkdown(risk.message)}`);
    }
  }
  return lines.join("\n");
}
