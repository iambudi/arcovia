interface RuleThreshold {
  readonly allowFraction?: true;
  readonly option: string;
  readonly defaultValue: number;
}

/** Threshold options and defaults shared by rule evaluation and project configuration. */
export const RULE_THRESHOLDS: ReadonlyMap<string, RuleThreshold> = new Map([
  ["barrel-file-overuse", { option: "maxExports", defaultValue: 30 }],
  ["deep-dependency-chain", { option: "maxDepth", defaultValue: 10 }],
  ["deeply-nested-jsx", { option: "maxDepth", defaultValue: 8 }],
  ["deeply-nested-routes", { option: "maxDepth", defaultValue: 8 }],
  ["excessive-export-count", { option: "maxExports", defaultValue: 40 }],
  ["excessive-file-count", { option: "maxFiles", defaultValue: 100 }],
  ["excessive-props", { option: "maxProps", defaultValue: 10 }],
  ["god-module", { option: "maxScore", defaultValue: 50, allowFraction: true }],
  ["heavy-import-hub", { option: "maxImports", defaultValue: 50 }],
  ["high-fan-in", { option: "maxDependencies", defaultValue: 30 }],
  ["high-fan-out", { option: "maxDependencies", defaultValue: 20 }],
  ["large-component", { option: "maxLines", defaultValue: 300 }],
  ["long-relative-import", { option: "maxParentTraversals", defaultValue: 4 }],
  ["oversized-module", { option: "maxLines", defaultValue: 500 }],
  ["too-many-hooks", { option: "maxHooks", defaultValue: 15 }],
]);
