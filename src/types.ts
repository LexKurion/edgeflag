export type Operator =
  | "eq"
  | "neq"
  | "in"
  | "not_in"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "semver_gte"
  | "regex";

export interface Condition {
  attribute: string;
  operator: Operator;
  value: unknown;
}

export interface TargetingRule {
  name?: string;
  conditions: Condition[];
  serve: unknown;
}

export interface WeightedVariant {
  value: unknown;
  weight: number;
}

export interface PercentageRollout {
  attribute?: string;
  percentage?: number;
  value?: unknown;
  variants?: WeightedVariant[];
}

export interface FlagDefinition {
  enabled: boolean;
  killSwitch?: boolean;
  description?: string;
  fallbackValue: unknown;
  defaultValue?: unknown;
  rules?: TargetingRule[];
  rollout?: PercentageRollout;
}

export interface FlagBundle {
  version: string;
  updatedAt?: string;
  flags: Record<string, FlagDefinition>;
}

export interface EvaluationContext {
  userId?: string;
  [attribute: string]: unknown;
}

export type EvaluationReason =
  | "FLAG_NOT_FOUND"
  | "KILL_SWITCH"
  | "DISABLED"
  | "TARGETING_MATCH"
  | "PERCENTAGE_ROLLOUT"
  | "DEFAULT_FALLBACK";

export interface EvaluationResult<T = unknown> {
  flagKey: string;
  value: T;
  reason: EvaluationReason;
  ruleName?: string;
  bucket?: number;
}

export interface BundleValidationResult {
  valid: boolean;
  errors: string[];
}
