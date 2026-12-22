export { computeBucket, fnv1a32 } from "./hash.ts";
export { evaluateAll, evaluateFlag, matchesCondition, validateBundle } from "./engine.ts";
export { diffBundles, formatDiffMarkdown, formatDiffTerminal } from "./diff.ts";
export { EdgeFlagClient, type EdgeFlagClientOptions } from "./sdk.ts";
export type {
  BundleDiff,
  BundleValidationResult,
  Condition,
  DiffRisk,
  DiffRiskCode,
  EvaluationContext,
  EvaluationReason,
  EvaluationResult,
  FlagBundle,
  FlagDefinition,
  FlagDiffEntry,
  FlagFieldChange,
  Operator,
  PercentageRollout,
  TargetingRule,
  WeightedVariant,
} from "./types.ts";
