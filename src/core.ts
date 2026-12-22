export { computeBucket, fnv1a32 } from "./hash.ts";
export { evaluateAll, evaluateFlag, matchesCondition, validateBundle } from "./engine.ts";
export { EdgeFlagClient, type EdgeFlagClientOptions } from "./sdk.ts";
export type {
  BundleValidationResult,
  Condition,
  EvaluationContext,
  EvaluationReason,
  EvaluationResult,
  FlagBundle,
  FlagDefinition,
  Operator,
  PercentageRollout,
  TargetingRule,
  WeightedVariant,
} from "./types.ts";
