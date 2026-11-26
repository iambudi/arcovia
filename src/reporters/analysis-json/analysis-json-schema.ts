import { Ajv2020, type AnySchema, type ValidateFunction } from "ajv/dist/2020.js";
import { EdgeType, NodeType, Severity } from "../../domain/index.js";
import type { StoredAnalysisJsonFile } from "./analysis-json.js";

/** Current public schema identity for the Arcovia Analysis Format. */
export const ANALYSIS_JSON_SCHEMA_URL = "https://schema.arcovia.dev/analysis/v1";
export const ANALYSIS_JSON_VERSION = "1.0.0";

const text = { type: "string" } as const;
const count = { type: "integer", minimum: 0 } as const;
const position = { type: "integer", minimum: 1 } as const;
const number = { type: "number" } as const;
const nonnegative = { type: "number", minimum: 0 } as const;
const percentage = { type: "number", minimum: 0, maximum: 100 } as const;
const boolean = { type: "boolean" } as const;
const jsonValue = { $ref: "#/$defs/value" } as const;
const jsonRecord = { type: "object", additionalProperties: jsonValue } as const;

function array<const Item extends AnySchema>(items: Item) {
  return { type: "array", items } as const;
}

function oneOfStrings(...values: readonly string[]) {
  return { type: "string", enum: values } as const;
}

function object<const Properties extends Readonly<Record<string, AnySchema>>>(
  properties: Properties,
  optional: readonly string[] = [],
) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties).filter((key) => !optional.includes(key)),
  } as const;
}

const strings = array(text);
const grade = oneOfStrings("A+", "A", "A-", "B+", "B", "C+", "C", "D", "F");
const severity = oneOfStrings(...Object.values(Severity));
const action = {
  estimatedScoreRecovery: nonnegative,
  file: text,
  findingCount: count,
  recommendation: text,
};

const score = object(
  {
    breakdown: object(
      {
        categoryWeightedScore: percentage,
        criticalRiskAdjustment: nonnegative,
        maintenanceBurden: nonnegative,
        contributors: array(
          object({
            detail: text,
            impact: nonnegative,
            label: text,
            type: oneOfStrings("category", "critical-risk", "maintenance-burden"),
          }),
        ),
        deductions: array(
          object(
            {
              category: text,
              findingCount: count,
              penalty: nonnegative,
              reason: text,
              ruleId: text,
              weight: nonnegative,
            },
            ["weight"],
          ),
        ),
        strengths: strings,
        summary: text,
        weaknesses: strings,
      },
      [
        "categoryWeightedScore",
        "criticalRiskAdjustment",
        "maintenanceBurden",
        "contributors",
        "summary",
      ],
    ),
    categories: array(
      object(
        {
          assessed: boolean,
          category: oneOfStrings(
            "architecture",
            "components",
            "complexity",
            "context",
            "hooks",
            "imports",
            "performance",
            "routes",
          ),
          penalty: nonnegative,
          score: percentage,
          weight: percentage,
        },
        ["assessed"],
      ),
    ),
    grade,
    metadata: object({
      confidence: object({ reason: text, value: percentage }),
      criticalFindings: count,
      duplicateFindingsIgnored: count,
      errorFindings: count,
      normalizedFindingCount: nonnegative,
      warningFindings: count,
    }),
    overall: percentage,
    trend: object({ delta: number, previousOverall: percentage }),
  },
  ["trend"],
);

const finding = object({
  category: text,
  description: text,
  evidence: array(object({ actual: jsonValue, metric: text, recommended: jsonValue })),
  id: text,
  location: object({
    column: position,
    file: text,
    line: position,
    symbol: { type: ["string", "null"] },
  }),
  metadata: jsonRecord,
  rationale: text,
  recommendation: text,
  ruleId: text,
  severity,
  title: text,
});

const graph = object({
  edges: array(
    object({
      id: text,
      isBroken: boolean,
      isDynamic: boolean,
      isExternal: boolean,
      source: text,
      target: text,
      type: oneOfStrings(...Object.values(EdgeType)),
    }),
  ),
  nodes: array(
    object({
      id: text,
      label: text,
      metadata: jsonRecord,
      path: text,
      type: oneOfStrings(...Object.values(NodeType)),
    }),
  ),
  statistics: object({
    averageFanIn: nonnegative,
    averageFanOut: nonnegative,
    connectedComponents: count,
    cycles: count,
    edges: count,
    maxDepth: count,
    nodes: count,
    orphans: count,
  }),
});

// These fields were added to AAF v1 after its initial release. Validate their
// contents when present so both released historical and current reports work.
const analysis = object(
  {
    architectureSummary: text,
    benchmark: object(
      {
        status: oneOfStrings("available", "unavailable"),
        cohort: text,
        medianScore: percentage,
        percentileBand: oneOfStrings("above-median", "below-median", "middle-half", "top-quartile"),
        reason: text,
        sampleSize: count,
        version: text,
      },
      ["cohort", "medianScore", "percentileBand", "reason", "sampleSize", "version"],
    ),
    hotspots: array(
      object({
        ...action,
        priorityScore: nonnegative,
        severityCounts: object({ critical: count, error: count, info: count, warning: count }),
      }),
    ),
    history: array(
      object(
        {
          generatedAt: text,
          overallScore: percentage,
          reportPath: text,
        },
        ["reportPath"],
      ),
    ),
    policies: array(
      object({
        description: text,
        files: strings,
        id: text,
        origin: oneOfStrings("preset", "project"),
        severity,
        status: oneOfStrings("passed", "failed"),
        violationCount: count,
      }),
    ),
    policyConfiguration: object({ presets: strings, source: oneOfStrings("none", "project") }),
    risks: strings,
    quickWins: array(object(action)),
    roadmap: array(object(action)),
    strengths: strings,
    weaknesses: strings,
  },
  [
    "architectureSummary",
    "benchmark",
    "hotspots",
    "history",
    "policies",
    "policyConfiguration",
    "quickWins",
    "roadmap",
  ],
);

/** JSON Schema for the v1 artifact, also used by the runtime validator. */
export const ANALYSIS_JSON_SCHEMA = {
  $id: ANALYSIS_JSON_SCHEMA_URL,
  $schema: "https://json-schema.org/draft/2020-12/schema",
  additionalProperties: false,
  $defs: {
    value: {
      anyOf: [text, number, boolean, { type: "null" }, array(jsonValue), jsonRecord],
    },
  },
  ...object({
    metadata: object({
      cliVersion: text,
      duration: nonnegative,
      engineVersion: text,
      generatedAt: text,
      nodeVersion: text,
      os: text,
      platform: text,
      schema: { const: ANALYSIS_JSON_SCHEMA_URL },
      version: { const: ANALYSIS_JSON_VERSION },
    }),
    project: object({
      components: count,
      framework: text,
      id: text,
      modules: count,
      name: text,
      packageManager: text,
      root: { const: "." },
      sourceFiles: count,
      workspace: text,
    }),
    summary: object({
      critical: count,
      errors: count,
      grade,
      info: count,
      overallScore: percentage,
      totalFindings: count,
      warnings: count,
    }),
    metrics: object({
      components: count,
      contexts: count,
      dependencies: count,
      exports: count,
      hooks: count,
      imports: count,
      linesOfCode: count,
      modules: count,
      packages: count,
      routes: count,
    }),
    score,
    findings: array(finding),
    graph,
    analysis,
  }),
} as const;

let validate: ValidateFunction<StoredAnalysisJsonFile> | undefined;

export function validateAnalysisJsonStructure(
  value: unknown,
): asserts value is StoredAnalysisJsonFile {
  validate ??= new Ajv2020({ ownProperties: true }).compile<StoredAnalysisJsonFile>(
    ANALYSIS_JSON_SCHEMA,
  );
  if (validate(value)) return;
  const error = validate.errors?.[0];
  const detail =
    error === undefined ? "invalid structure" : `${error.instancePath || "/"} ${error.message}`;
  throw new TypeError(`Invalid AAF v1 analysis JSON at ${detail}.`);
}
