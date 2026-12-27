import { computeBucket } from "./hash.ts";
import type {
  BundleValidationResult,
  Condition,
  EvaluationContext,
  EvaluationResult,
  FlagBundle,
  FlagDefinition,
  Operator,
} from "./types.ts";

const VALID_OPERATORS: readonly Operator[] = [
  "eq",
  "neq",
  "in",
  "not_in",
  "contains",
  "starts_with",
  "ends_with",
  "gt",
  "gte",
  "lt",
  "lte",
  "semver_gte",
  "regex",
];

function parseSemver(value: unknown): [number, number, number] | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/^v/, "");
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** 2.0.0-beta.1 comes before 2.0.0. Build metadata (+...) does not count. */
function isPrerelease(value: unknown): boolean {
  return /^\s*v?\d+\.\d+\.\d+-/.test(String(value));
}

export function matchesCondition(condition: Condition, context: EvaluationContext): boolean {
  if (!Object.hasOwn(context, condition.attribute)) {
    return false;
  }
  const actual = context[condition.attribute];
  const expected = condition.value;

  switch (condition.operator) {
    case "eq":
      return actual === expected;
    case "neq":
      return actual !== expected;
    case "in":
      return Array.isArray(expected) && expected.includes(actual);
    case "not_in":
      return Array.isArray(expected) && !expected.includes(actual);
    case "contains":
      return typeof actual === "string" && typeof expected === "string" && actual.includes(expected);
    case "starts_with":
      return typeof actual === "string" && typeof expected === "string" && actual.startsWith(expected);
    case "ends_with":
      return typeof actual === "string" && typeof expected === "string" && actual.endsWith(expected);
    case "gt":
      return typeof actual === "number" && typeof expected === "number" && actual > expected;
    case "gte":
      return typeof actual === "number" && typeof expected === "number" && actual >= expected;
    case "lt":
      return typeof actual === "number" && typeof expected === "number" && actual < expected;
    case "lte":
      return typeof actual === "number" && typeof expected === "number" && actual <= expected;
    case "semver_gte": {
      const av = parseSemver(actual);
      const bv = parseSemver(expected);
      if (av === null || bv === null) return false;
      const order = compareSemver(av, bv);
      return order > 0 || (order === 0 && (!isPrerelease(actual) || isPrerelease(expected)));
    }
    case "regex": {
      if (typeof actual !== "string" || typeof expected !== "string") return false;
      if (expected.length > 256) return false;
      try {
        return new RegExp(expected).test(actual);
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}

export function evaluateFlag<T = unknown>(
  bundle: FlagBundle,
  flagKey: string,
  context: EvaluationContext = {},
  defaultFallback?: T,
): EvaluationResult<T> {
  const flag: FlagDefinition | undefined = Object.hasOwn(bundle.flags, flagKey)
    ? bundle.flags[flagKey]
    : undefined;
  if (!flag) {
    return {
      flagKey,
      value: defaultFallback as T,
      reason: "FLAG_NOT_FOUND",
    };
  }

  if (flag.killSwitch) {
    return {
      flagKey,
      value: flag.fallbackValue as T,
      reason: "KILL_SWITCH",
    };
  }

  if (!flag.enabled) {
    return {
      flagKey,
      value: flag.fallbackValue as T,
      reason: "DISABLED",
    };
  }

  for (const rule of flag.rules ?? []) {
    const matched = rule.conditions.every((cond) => matchesCondition(cond, context));
    if (matched) {
      return {
        flagKey,
        value: rule.serve as T,
        reason: "TARGETING_MATCH",
        ruleName: rule.name,
      };
    }
  }

  if (flag.rollout) {
    const stickyAttr = flag.rollout.attribute ?? "userId";
    const rawKey = Object.hasOwn(context, stickyAttr) ? context[stickyAttr] : undefined;
    if (rawKey !== undefined && rawKey !== null) {
      const bucket = computeBucket(flagKey, String(rawKey));

      if (flag.rollout.variants && flag.rollout.variants.length > 0) {
        const totalWeight = flag.rollout.variants.reduce((sum, v) => sum + v.weight, 0);
        if (totalWeight > 0) {
          const scaled = (bucket / 10_000) * totalWeight;
          let acc = 0;
          for (const variant of flag.rollout.variants) {
            acc += variant.weight;
            if (scaled < acc) {
              return {
                flagKey,
                value: variant.value as T,
                reason: "PERCENTAGE_ROLLOUT",
                bucket,
              };
            }
          }
          const last = flag.rollout.variants[flag.rollout.variants.length - 1];
          return {
            flagKey,
            value: last.value as T,
            reason: "PERCENTAGE_ROLLOUT",
            bucket,
          };
        }
      }

      if (flag.rollout.percentage !== undefined) {
        const threshold = Math.max(0, Math.min(100, flag.rollout.percentage)) * 100;
        if (bucket < threshold) {
          return {
            flagKey,
            value: (flag.rollout.value ?? true) as T,
            reason: "PERCENTAGE_ROLLOUT",
            bucket,
          };
        }
        return {
          flagKey,
          value: flag.fallbackValue as T,
          reason: "PERCENTAGE_ROLLOUT",
          bucket,
        };
      }
    }
  }

  return {
    flagKey,
    value: ("defaultValue" in flag ? flag.defaultValue : flag.fallbackValue) as T,
    reason: "DEFAULT_FALLBACK",
  };
}

export function evaluateAll(
  bundle: FlagBundle,
  context: EvaluationContext = {},
): Record<string, EvaluationResult> {
  const out: Record<string, EvaluationResult> = {};
  for (const key of Object.keys(bundle.flags)) {
    out[key] = evaluateFlag(bundle, key, context);
  }
  return out;
}

function validateRollout(path: string, rollout: unknown): string[] {
  if (rollout === null || typeof rollout !== "object" || Array.isArray(rollout)) {
    return [`${path} must be an object`];
  }
  const errors: string[] = [];
  const { attribute, percentage, variants } = rollout as Record<string, unknown>;
  if (attribute !== undefined && typeof attribute !== "string") {
    errors.push(`${path}.attribute must be a string`);
  }
  if (percentage !== undefined && !(typeof percentage === "number" && percentage >= 0 && percentage <= 100)) {
    errors.push(`${path}.percentage must be a number from 0 to 100`);
  }
  if (variants !== undefined) {
    const valid =
      Array.isArray(variants) &&
      variants.every((v) => v !== null && typeof v === "object" && "value" in v && Number.isFinite(v.weight) && v.weight >= 0) &&
      variants.some((v) => v.weight > 0);
    if (!valid) {
      errors.push(`${path}.variants must be a list of { value, weight } with weights of 0 or more and at least one above 0`);
    }
  }
  if (percentage === undefined && variants === undefined) {
    errors.push(`${path} needs "percentage" or "variants"`);
  }
  return errors;
}

function isUsableRegex(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 256) return false;
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}

export function validateBundle(input: unknown): BundleValidationResult {
  const errors: string[] = [];
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, errors: ["Bundle must be a JSON object"] };
  }
  const obj = input as Record<string, unknown>;
  if (typeof obj.version !== "string" || obj.version.trim().length === 0) {
    errors.push('Field "version" must be a non-empty string');
  }
  if (obj.flags === null || typeof obj.flags !== "object" || Array.isArray(obj.flags)) {
    errors.push('Field "flags" must be an object mapping flag keys to definitions');
    return { valid: false, errors };
  }

  for (const [key, rawFlag] of Object.entries(obj.flags as Record<string, unknown>)) {
    if (rawFlag === null || typeof rawFlag !== "object" || Array.isArray(rawFlag)) {
      errors.push(`flags.${key} must be an object`);
      continue;
    }
    const flag = rawFlag as Record<string, unknown>;
    if (typeof flag.enabled !== "boolean") {
      errors.push(`flags.${key}.enabled must be a boolean`);
    }
    if (flag.killSwitch !== undefined && typeof flag.killSwitch !== "boolean") {
      errors.push(`flags.${key}.killSwitch must be a boolean`);
    }
    if (flag.rollout !== undefined) {
      errors.push(...validateRollout(`flags.${key}.rollout`, flag.rollout));
    }
    if (!("fallbackValue" in flag)) {
      errors.push(`flags.${key}.fallbackValue is required`);
    }
    if (flag.rules !== undefined) {
      if (!Array.isArray(flag.rules)) {
        errors.push(`flags.${key}.rules must be an array`);
      } else {
        flag.rules.forEach((rawRule, rIdx) => {
          const rule = rawRule as Record<string, unknown>;
          if (!Array.isArray(rule?.conditions)) {
            errors.push(`flags.${key}.rules[${rIdx}].conditions must be an array`);
            return;
          }
          rule.conditions.forEach((rawCond, cIdx) => {
            const cond = rawCond as Record<string, unknown>;
            if (typeof cond?.attribute !== "string") {
              errors.push(`flags.${key}.rules[${rIdx}].conditions[${cIdx}].attribute must be a string`);
            }
            if (!VALID_OPERATORS.includes(cond?.operator as Operator)) {
              errors.push(
                `flags.${key}.rules[${rIdx}].conditions[${cIdx}].operator "${String(cond?.operator)}" is invalid`,
              );
            }
            if (cond?.operator === "regex" && !isUsableRegex(cond.value)) {
              errors.push(
                `flags.${key}.rules[${rIdx}].conditions[${cIdx}].value must be a valid regular expression of at most 256 characters`,
              );
            }
          });
        });
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
