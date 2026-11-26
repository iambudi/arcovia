import { describe, expect, it, vi } from "vitest";

import { resolvePolicyConfiguration } from "../src/config/index.js";
import { AnalysisBuilder, CoreEngine } from "../src/core/index.js";
import {
  FrameworkType,
  PackageManager,
  type Project,
  type ProjectModel,
  Severity,
  WorkspaceType,
} from "../src/domain/index.js";
import { ArchitectureGraphBuilder } from "../src/graph/index.js";
import type { DependencyResolution } from "../src/graph/module-resolver.js";
import { PolicyEngine } from "../src/policies/index.js";
import { ScoreEngine } from "../src/score/index.js";

const project: Project = {
  files: [
    {
      absolutePath: "/workspace/src/components/Button.tsx",
      extension: ".tsx",
      id: "button",
      isIgnored: false,
      isSkipped: false,
      isStory: false,
      isTest: false,
      lastModified: 0,
      path: "src/components/Button.tsx",
      relativePath: "src/components/Button.tsx",
      size: 1,
    },
    {
      absolutePath: "/workspace/src/server/db.ts",
      extension: ".ts",
      id: "db",
      isIgnored: false,
      isSkipped: false,
      isStory: false,
      isTest: false,
      lastModified: 0,
      path: "src/server/db.ts",
      relativePath: "src/server/db.ts",
      size: 1,
    },
    {
      absolutePath: "/workspace/src/shared/api.ts",
      extension: ".ts",
      id: "api",
      isIgnored: false,
      isSkipped: false,
      isStory: false,
      isTest: false,
      lastModified: 0,
      path: "src/shared/api.ts",
      relativePath: "src/shared/api.ts",
      size: 1,
    },
  ],
  framework: FrameworkType.React,
  id: "fixture",
  metadata: {
    directories: 1,
    hiddenFiles: 0,
    ignoredFiles: 0,
    scanDuration: 0,
    skippedFiles: 0,
    sourceFiles: 3,
    totalFiles: 3,
    workspacePackages: 1,
  },
  name: "fixture",
  packageManager: PackageManager.Pnpm,
  root: "/workspace",
  workspace: WorkspaceType.SinglePackage,
};

function model(importSource = "../server/db"): ProjectModel {
  return {
    components: [],
    contexts: [],
    exports: [],
    hooks: [],
    parseErrors: [],
    routes: [],
    symbols: [],
    imports: [
      {
        fileId: "button",
        isDynamic: false,
        isTypeOnly: false,
        line: 8,
        source: importSource,
        specifiers: ["db"],
        type: "relative",
      },
    ],
    modules: [
      {
        dependencies: [],
        exports: [],
        fileId: "button",
        functionCount: 1,
        id: "button",
        imports: [importSource],
        lineCount: 20,
        path: "src/components/Button.tsx",
      },
      {
        dependencies: [],
        exports: [],
        fileId: "db",
        functionCount: 1,
        id: "db",
        imports: [],
        lineCount: 20,
        path: "src/server/db.ts",
      },
      {
        dependencies: [],
        exports: [],
        fileId: "api",
        functionCount: 1,
        id: "api",
        imports: [],
        lineCount: 20,
        path: "src/shared/api.ts",
      },
    ],
  };
}

describe("architecture policies", () => {
  it("uses no policy preset when no project configuration exists", () => {
    const configuration = resolvePolicyConfiguration(undefined);
    expect(configuration.policies).toEqual([]);
    expect(configuration).toMatchObject({
      presets: [],
      source: "none",
    });
  });

  it("lets a project policy replace a preset policy", () => {
    const configuration = resolvePolicyConfiguration({
      extends: ["arcovia:recommended"],
      policies: [
        {
          id: "no-server-imports",
          description: "Custom boundary",
          from: ["src/components/**"],
          disallow: ["src/backend/**"],
          severity: "warning",
        },
      ],
    });
    expect(configuration.policies).toEqual([
      expect.objectContaining({
        id: "no-server-imports",
        origin: "project",
        severity: Severity.Warning,
      }),
    ]);
    expect(configuration).toMatchObject({
      presets: ["arcovia:recommended"],
      source: "project",
    });
  });

  it("lets a project disable an inherited policy by ID", () => {
    const configuration = resolvePolicyConfiguration({
      extends: ["arcovia:recommended"],
      policies: [{ id: "no-server-imports", enabled: false }],
    });
    expect(configuration.policies).toEqual([]);
  });

  it("rejects null instead of treating it as an omitted policies array", () => {
    expect(() => resolvePolicyConfiguration({ policies: null })).toThrow(
      "policies must be an array",
    );
  });

  it("keeps rule thresholds alongside policy presets and accepts fractional complexity scores", () => {
    const configuration = resolvePolicyConfiguration({
      extends: ["arcovia:recommended"],
      policyScore: { warning: 0.25 },
      rules: {
        "deep-dependency-chain": { maxDepth: 12 },
        "god-module": { maxScore: 52.5 },
        "large-component": { maxLines: 350 },
      },
    });
    expect(configuration.policies.length).toBeGreaterThan(0);
    expect(configuration.scorePenalties).toEqual({ warning: 0.25 });
    expect(configuration.ruleThresholds).toEqual({
      "deep-dependency-chain": { maxDepth: 12 },
      "god-module": { maxScore: 52.5 },
      "large-component": { maxLines: 350 },
    });
  });

  it.each([
    [null, "rules must be an object."],
    [{ "unknown-rule": { maxDepth: 10 } }, "No configurable threshold for rule: unknown-rule."],
    [
      { "no-circular-imports": { maxDepth: 10 } },
      "No configurable threshold for rule: no-circular-imports.",
    ],
    [
      { "deeply-nested-jsx": "off" },
      "rules.deeply-nested-jsx must be an object containing maxDepth.",
    ],
    [
      { "deeply-nested-jsx": { maxDepth: 10, severity: "error" } },
      "Unknown threshold option: rules.deeply-nested-jsx.severity.",
    ],
    [{ "deeply-nested-jsx": { maxDepth: "10" } }, "maxDepth must be a finite non-negative number."],
    [{ "deeply-nested-jsx": { maxDepth: -1 } }, "maxDepth must be a finite non-negative number."],
    [{ "deeply-nested-jsx": { maxDepth: 10.5 } }, "maxDepth must be a non-negative safe integer."],
    [{ "god-module": { maxScore: Infinity } }, "maxScore must be a finite non-negative number."],
  ])("rejects invalid rule settings %j", (rules, message) => {
    expect(() => resolvePolicyConfiguration({ rules })).toThrow(message);
  });

  it.each([null, "false", 0])("rejects non-boolean enabled value %j", (enabled) => {
    expect(() =>
      resolvePolicyConfiguration({
        policies: [
          {
            id: "invalid-enabled",
            description: "Invalid enabled flag",
            from: ["src/components/**"],
            disallow: ["src/server/**"],
            severity: "error",
            enabled,
          },
        ],
      }),
    ).toThrow("Policy invalid-enabled enabled must be a boolean.");
  });

  it("rejects duplicate IDs in the project's policy array", () => {
    const disabled = { id: "no-server-imports", enabled: false };
    expect(() =>
      resolvePolicyConfiguration({
        extends: ["arcovia:recommended"],
        policies: [disabled, disabled],
      }),
    ).toThrow("Duplicate project policy ID: no-server-imports.");
  });

  it("reports resolved local imports as one actionable finding per violating import", () => {
    const configuration = resolvePolicyConfiguration({
      policies: [
        {
          id: "no-server-imports",
          description: "No server imports",
          from: ["src/components/**"],
          disallow: ["src/server/**"],
          severity: "error",
        },
      ],
    });
    const result = new PolicyEngine().evaluate({ configuration, model: model(), project });

    expect(result.evaluations).toEqual([
      expect.objectContaining({
        id: "no-server-imports",
        status: "failed",
        violationCount: 1,
        files: ["src/components/Button.tsx"],
      }),
    ]);
    expect(result.findings).toEqual([
      expect.objectContaining({
        ruleId: "architecture-policy",
        severity: Severity.Error,
        location: { file: "src/components/Button.tsx", line: 8, column: 1 },
        metadata: expect.objectContaining({
          policyId: "no-server-imports",
          targetPath: "src/server/db.ts",
        }),
      }),
    ]);
  });

  it("reuses the graph's scoped dependency result when evaluating a policy", async () => {
    const graphBuilder = new ArchitectureGraphBuilder();
    const policyEngine = new PolicyEngine();
    let graphResolution: DependencyResolution | undefined;
    const engine = new CoreEngine({
      analysisBuilder: new AnalysisBuilder({ version: "1.0.0" }),
      graphBuilder: {
        build(parsed, root, resolveDependency) {
          if (resolveDependency === undefined) throw new Error("Missing analysis resolver.");
          return graphBuilder.build(parsed, root, (...request) => {
            graphResolution = resolveDependency(...request);
            return graphResolution;
          });
        },
      },
      parser: { parse: () => model("@/server/db") },
      policyEngine: {
        evaluate(input) {
          expect(graphResolution?.module?.id).toBe("db");
          const resolveDependency = vi.fn(input.resolveDependency);
          const result = policyEngine.evaluate({ ...input, resolveDependency });
          expect(resolveDependency).toHaveBeenCalledExactlyOnceWith(
            "@/server/db",
            "src/components/Button.tsx",
          );
          expect(resolveDependency.mock.results[0]?.value).toBe(graphResolution);
          return result;
        },
      },
      ruleConfiguration: { rules: {} },
      ruleEngine: { execute: async () => [] },
      scanner: { scan: async () => project },
      scoreEngine: new ScoreEngine(),
    });
    const { report } = await engine.analyze({
      policyConfiguration: resolvePolicyConfiguration({ extends: ["arcovia:recommended"] }),
      projectPath: project.root,
    });

    expect(report.graph.edges).toEqual([
      expect.objectContaining({ source: "button", target: "db" }),
    ]);
    expect(report.findings).toEqual([
      expect.objectContaining({
        ruleId: "architecture-policy",
        metadata: expect.objectContaining({ targetPath: "src/server/db.ts" }),
      }),
    ]);
  });

  it("enforces allowlists and ignores external imports", () => {
    const configuration = resolvePolicyConfiguration({
      policies: [
        {
          id: "shared-only",
          description: "Shared only",
          from: ["src/components/**"],
          allow: ["src/shared/**"],
          severity: "warning",
        },
      ],
    });
    expect(
      new PolicyEngine().evaluate({ configuration, model: model("../shared/api"), project })
        .evaluations[0]?.status,
    ).toBe("passed");
    expect(
      new PolicyEngine().evaluate({ configuration, model: model("react"), project }).findings,
    ).toEqual([]);
  });

  it("groups legacy symbol-level re-exports on the same source line", () => {
    const configuration = resolvePolicyConfiguration({ extends: ["arcovia:recommended"] });
    const original = model();
    const result = new PolicyEngine().evaluate({
      configuration,
      model: {
        ...original,
        imports: [],
        exports: ["a", "b"].map((name) => ({
          fileId: "button",
          isAnonymous: false,
          isDefault: false,
          isTypeOnly: false,
          line: 8,
          name,
          source: "../server/db",
        })),
      },
      project,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.evaluations.find(({ id }) => id === "no-server-imports")?.violationCount).toBe(1);
  });

  it("rejects ambiguous policy modes", () => {
    expect(() =>
      resolvePolicyConfiguration({
        policies: [
          {
            id: "ambiguous",
            description: "Invalid",
            from: ["src/**"],
            allow: ["src/shared/**"],
            disallow: ["src/server/**"],
            severity: "error",
          },
        ],
      }),
    ).toThrow("cannot define both allow and disallow");
  });
});
