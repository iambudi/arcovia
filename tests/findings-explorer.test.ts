import * as React from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { NodeType, Severity } from "../src/domain/index.js";
import type {
  AnalysisJsonFile,
  AnalysisJsonFinding,
} from "../src/reporters/analysis-json/index.js";

const { mountReport, useState } = vi.hoisted(() => ({
  mountReport: vi.fn<(element: React.ReactNode) => void>(),
  useState: vi.fn(),
}));
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render: mountReport }) }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useMemo: (calculate: () => unknown) => calculate(),
  useState,
}));

type Element = React.ReactElement<Record<string, unknown>>;

function finding(
  line: number,
  category = "architecture",
  ruleId = "dependency-rule",
  severity = Severity.Warning,
): AnalysisJsonFinding {
  return {
    category,
    description: "",
    evidence: [],
    id: `finding-${line}`,
    location: { column: 1, file: "src/index.ts", line, symbol: null },
    metadata: {},
    rationale: "",
    recommendation: "",
    ruleId,
    severity,
    title: `Finding ${line}`,
  };
}

const counts = {
  components: 0,
  contexts: 0,
  dependencies: 0,
  exports: 0,
  hooks: 0,
  imports: 0,
  linesOfCode: 0,
  modules: 0,
  packages: 0,
  routes: 0,
};
const findings = [
  ...Array.from({ length: 252 }, (_, index) => finding(index + 1)),
  finding(253, "imports", "other-rule"),
  finding(254, "architecture", "dependency-rule", Severity.Info),
  finding(255, "imports", "dependency-rule", Severity.Critical),
];
const analysis: AnalysisJsonFile = {
  metadata: {
    cliVersion: "0.2.2",
    duration: 0,
    engineVersion: "0.2.2",
    generatedAt: "2026-07-18T10:00:00.000Z",
    nodeVersion: "22",
    os: "test",
    platform: "test",
    schema: "https://schema.arcovia.dev/analysis/v1",
    version: "1.0.0",
  },
  project: {
    components: 0,
    framework: "unknown",
    id: "project",
    modules: 0,
    name: "Fixture",
    packageManager: "unknown",
    root: ".",
    sourceFiles: 1,
    workspace: "none",
  },
  summary: {
    critical: 1,
    errors: 0,
    grade: "A",
    info: 1,
    overallScore: 94,
    totalFindings: findings.length,
    warnings: 253,
  },
  metrics: counts,
  score: {
    breakdown: {
      categoryWeightedScore: 94,
      maintenanceBurden: 0,
      criticalRiskAdjustment: 0,
      contributors: [],
      deductions: [],
      strengths: [],
      summary: "",
      weaknesses: [],
    },
    categories: [
      { category: "architecture", penalty: 6, score: 94, weight: 50 },
      { category: "imports", penalty: 6, score: 94, weight: 50 },
      { category: "routes", penalty: 0, score: 100, weight: 0 },
    ],
    grade: "A",
    metadata: {
      confidence: { reason: "", value: 100 },
      criticalFindings: 1,
      duplicateFindingsIgnored: 0,
      errorFindings: 0,
      normalizedFindingCount: findings.length,
      warningFindings: 253,
    },
    overall: 94,
  },
  findings,
  graph: {
    edges: [],
    nodes: [],
    statistics: {
      averageFanIn: 0,
      averageFanOut: 0,
      connectedComponents: 0,
      cycles: 0,
      edges: 0,
      maxDepth: 0,
      nodes: 0,
      orphans: 0,
    },
  },
  analysis: {
    architectureSummary: "",
    benchmark: { status: "unavailable" },
    hotspots: [],
    history: [],
    policies: [],
    risks: [],
    quickWins: [],
    roadmap: [],
    strengths: [],
    weaknesses: [],
  },
};

beforeAll(async () => {
  vi.stubGlobal("window", { __ARCOVIA_ANALYSIS__: analysis });
  vi.stubGlobal("document", { getElementById: () => ({}) });
  vi.stubGlobal("React", React);
  const entry = "../src/reporters/html/app/main.tsx";
  await import(entry);
});

afterAll(() => vi.unstubAllGlobals());

function elements(node: React.ReactNode): readonly Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement<Record<string, unknown>>(node)) return [];
  if (typeof node.type === "function") {
    const render = node.type as (props: Record<string, unknown>) => React.ReactNode;
    return elements(render(node.props));
  }
  const children = elements(node.props.children as React.ReactNode);
  return typeof node.type === "string" ? [node, ...children] : children;
}

function content(node: unknown): string {
  if (Array.isArray(node)) return node.map(content).join("");
  if (React.isValidElement<{ children?: unknown }>(node)) return content(node.props.children);
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

function startReport(reportAnalysis = analysis) {
  const state: unknown[] = [];
  let cursor = 0;
  useState.mockImplementation((initial) => {
    const index = cursor++;
    if (index === state.length) state.push(initial);
    return [
      state[index],
      (update: unknown) => {
        state[index] = typeof update === "function" ? update(state[index]) : update;
      },
    ];
  });
  const root = mountReport.mock.calls[0]?.[0];
  if (!React.isValidElement<{ analysis: AnalysisJsonFile }>(root))
    throw new Error("The report did not mount.");
  const report = React.cloneElement(root, { analysis: reportAnalysis });

  function current(): readonly Element[] {
    cursor = 0;
    return elements(report);
  }
  function button(label: string): Element {
    const match = current().find((node) => node.type === "button" && content(node) === label);
    if (match === undefined) throw new Error(`Button ${label} not found.`);
    return match;
  }
  function click(node: Element): void {
    const { onClick, disabled } = node.props;
    if (typeof onClick !== "function" || disabled === true)
      throw new Error("The button cannot be clicked.");
    onClick();
  }
  function select(label: string): Element {
    const match = current().find(
      (node) => node.type === "label" && content(node).startsWith(label),
    );
    const control = elements(match).find((node) => node.type === "select");
    if (control === undefined) throw new Error(`Filter ${label} not found.`);
    return control;
  }
  return {
    button,
    click(label: string) {
      click(button(label));
    },
    choose(label: string, value: string) {
      const { onChange } = select(label).props;
      if (typeof onChange !== "function") throw new Error(`Filter ${label} has no handler.`);
      onChange({ currentTarget: { value } });
    },
    clickCategory(category: string) {
      const match = current().find(
        (node) => node.props.className === "category" && content(node).startsWith(category),
      );
      if (match === undefined) throw new Error(`Category ${category} not found.`);
      click(match);
    },
    filterValue(label: string) {
      return select(label).props.value;
    },
    titles() {
      return current()
        .filter((node) => node.type === "h3")
        .map(content);
    },
    status() {
      return current()
        .filter((node) => node.props.role === "status")
        .map(content);
    },
    hasPagination() {
      return current().some((node) => node.props["aria-label"] === "Findings pages");
    },
    graphMembers() {
      const picker = current().find((node) => node.props.className === "module-picker");
      return elements(picker)
        .filter(({ type }) => type === "button")
        .map(content);
    },
    text() {
      return current().flatMap((node) =>
        typeof node.props.children === "string" ? [node.props.children] : [],
      );
    },
  };
}

describe("HTML findings explorer", () => {
  it("reaches every matching finding past the former cutoff and resets a filtered page", () => {
    const report = startReport();
    report.click("Findings");
    report.click("warning");
    report.choose("Category", "architecture");
    report.choose("Rule", "dependency-rule");

    expect(report.status()).toEqual(["252 matching signals", "1–50 of 252 · Page 1 of 6"]);
    expect(report.button("Previous").props.disabled).toBe(true);
    const seen = [...report.titles()];
    for (let page = 2; page <= 6; page++) {
      report.click("Next");
      seen.push(...report.titles());
    }
    expect(seen).toEqual(Array.from({ length: 252 }, (_, index) => `Finding ${index + 1}`));
    expect(report.status()).toContain("251–252 of 252 · Page 6 of 6");
    expect(report.button("Next").props.disabled).toBe(true);
    report.click("Previous");
    expect(report.titles().at(0)).toBe("Finding 201");

    report.choose("Rule", "other-rule");
    expect(report.status()).toEqual(["0 matching signals"]);
    expect(report.hasPagination()).toBe(false);
    expect(report.text()).toContain("No findings match these filters.");
    report.choose("Category", "imports");
    expect(report.titles()).toEqual(["Finding 253"]);
    report.choose("Category", "architecture");
    report.choose("Rule", "dependency-rule");
    expect(report.titles().at(0)).toBe("Finding 1");
    expect(report.status()).toContain("1–50 of 252 · Page 1 of 6");
  });

  it("applies the dashboard category even after other filters were active", () => {
    const report = startReport();
    report.click("Findings");
    report.click("warning");
    report.choose("Rule", "other-rule");
    report.click("Overview");
    report.clickCategory("architecture");

    expect(report.filterValue("Category")).toBe("architecture");
    expect(report.filterValue("Rule")).toBe("");
    expect(report.button("all").props["aria-pressed"]).toBe(true);
    expect(report.status()).toContain("253 matching signals");
    expect(report.titles()).not.toContain("Finding 255");

    report.click("Overview");
    report.clickCategory("routes");
    expect(report.filterValue("Category")).toBe("routes");
    expect(report.status()).toEqual(["0 matching signals"]);

    report.click("Overview");
    report.click("Explore findings →");
    expect(report.filterValue("Category")).toBe("");
    expect(report.status()).toContain("255 matching signals");
    expect(report.titles().at(0)).toBe("Finding 255");
  });
});

describe("HTML category health", () => {
  it("shows unassessed Context without a numeric score or health meter", () => {
    const report = startReport({
      ...analysis,
      score: {
        ...analysis.score,
        categories: [
          ...analysis.score.categories,
          { assessed: false, category: "context", penalty: 0, score: 100, weight: 5 },
        ],
      },
    });
    expect(elements(report.button("contextNot assessed")).some(({ type }) => type === "b")).toBe(
      false,
    );
    expect(elements(report.button("architecture94")).some(({ type }) => type === "b")).toBe(true);
  });
});

describe("HTML dependency graph", () => {
  it("keeps every node in a dense group and sorts its inspector labels", () => {
    const packages = Array.from({ length: 256 }, (_, index) => {
      const name = `package-${String(index).padStart(3, "0")}`;
      return { id: name, label: name, path: name, metadata: {}, type: NodeType.Package };
    });
    const report = startReport({
      ...analysis,
      graph: {
        ...analysis.graph,
        nodes: [
          ...[...packages].reverse(),
          { id: "app", label: "App", path: "src/ui/App.tsx", metadata: {}, type: NodeType.Module },
          {
            id: "missing",
            label: "./missing",
            path: "./missing",
            metadata: {},
            type: NodeType.Missing,
          },
        ],
      },
    });

    report.click("Dependency graph");
    report.click("External packages256 packages");
    expect(report.graphMembers()).toEqual(packages.map(({ label }) => label));
    report.click("src/ui1 modules");
    expect(report.graphMembers()).toEqual(["App"]);
    report.click("Unresolved imports1 modules");
    expect(report.graphMembers()).toEqual(["./missing"]);
  });
});
