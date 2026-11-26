import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import {
  AnalysisAbortedError,
  AnalysisBuilder,
  CoreEngine,
  ReporterPipeline,
} from "../src/core/index.js";
import {
  type ArchitectureGraph,
  type ArchitectureScore,
  FrameworkType,
  PackageManager,
  type Project,
  type ProjectModel,
  WorkspaceType,
} from "../src/domain/index.js";
import { HtmlReporter, JsonReporter, validateAnalysisJson } from "../src/reporters/index.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, readFile: vi.fn(fs.readFile) };
});

const project: Project = {
  files: [],
  framework: FrameworkType.React,
  id: "project",
  metadata: {
    directories: 1,
    hiddenFiles: 0,
    ignoredFiles: 0,
    scanDuration: 1,
    skippedFiles: 0,
    sourceFiles: 1,
    totalFiles: 1,
    workspacePackages: 1,
  },
  name: "fixture",
  packageManager: PackageManager.Pnpm,
  root: "/fixture",
  workspace: WorkspaceType.SinglePackage,
};
const model: ProjectModel = {
  components: [],
  contexts: [],
  exports: [],
  hooks: [],
  imports: [],
  modules: [],
  parseErrors: [],
  routes: [],
  symbols: [],
};
const graph: ArchitectureGraph = {
  cycles: [],
  edges: [],
  nodes: [],
  orphans: [],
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
};
const score: ArchitectureScore = {
  breakdown: {
    categoryWeightedScore: 100,
    criticalRiskAdjustment: 0,
    maintenanceBurden: 0,
    contributors: [],
    deductions: [],
    strengths: [],
    summary: "test",
    weaknesses: [],
  },
  categories: [],
  grade: "A+",
  metadata: {
    confidence: { reason: "complete", value: 1 },
    criticalFindings: 0,
    duplicateFindingsIgnored: 0,
    errorFindings: 0,
    normalizedFindingCount: 0,
    warningFindings: 0,
  },
  overall: 100,
};

describe("CoreEngine", () => {
  it("orchestrates stages, returns a canonical report, and emits progress", async () => {
    const calls: string[] = [];
    const progress: string[] = [];
    const engine = new CoreEngine({
      analysisBuilder: new AnalysisBuilder({
        clock: () => new Date("2026-01-01T00:00:00.000Z"),
        version: "1.0.0",
      }),
      graphBuilder: {
        build: () => {
          calls.push("graph");
          return graph;
        },
      },
      parser: {
        parse: () => {
          calls.push("parse");
          return model;
        },
      },
      ruleConfiguration: { rules: {} },
      ruleEngine: {
        execute: async () => {
          calls.push("rules");
          return [];
        },
      },
      scanner: {
        scan: async () => {
          calls.push("scan");
          return project;
        },
      },
      scoreEngine: {
        calculate: () => {
          calls.push("score");
          return score;
        },
      },
    });

    const result = await engine.analyze({
      onProgress: (event) => progress.push(event.stage),
      projectPath: "/fixture",
    });

    expect(calls).toEqual(["scan", "parse", "graph", "rules", "score"]);
    expect(progress).toEqual(["scan", "parse", "graph", "rules", "score", "report"]);
    expect(result.report.project).toBe(project);
    expect(result.report.metrics.totalFiles).toBe(1);
    expect(result.statistics).toEqual({
      components: 0,
      findings: 0,
      modules: 0,
      nodes: 0,
      sourceFiles: 1,
    });
    expect(result.timings.total).toBeGreaterThanOrEqual(0);
  });

  it("does not start work after cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    const engine = new CoreEngine({
      analysisBuilder: new AnalysisBuilder({ version: "1.0.0" }),
      graphBuilder: { build: () => graph },
      parser: { parse: () => model },
      ruleConfiguration: { rules: {} },
      ruleEngine: { execute: async () => [] },
      scanner: { scan: async () => project },
      scoreEngine: { calculate: () => score },
    });

    await expect(
      engine.analyze({ projectPath: "/fixture", signal: controller.signal }),
    ).rejects.toBeInstanceOf(AnalysisAbortedError);
  });
});

describe("ReporterPipeline", () => {
  const report = new AnalysisBuilder({ version: "1.0.0" }).build({
    findings: [],
    graph,
    model,
    project,
    score,
    timings: { builder: 0, graph: 0, parse: 0, rules: 0, scan: 0, score: 0, total: 1 },
  });
  const now = () => new Date("2026-07-18T10:30:45.123Z");
  const archivedJson = "analysis-2026-07-18T10-30-45-123Z.json";
  const archivedHtml = "report-2026-07-18T10-30-45-123Z.html";
  const previousAnalysis = JSON.stringify({
    metadata: { generatedAt: "2026-07-17T10:30:45.123Z" },
    project: { id: project.id },
    summary: { overallScore: 70 },
  });
  const htmlArtifact = (json: string): string =>
    `<script>window.__ARCOVIA_ANALYSIS__=${json};</script>`;

  function createPipeline(
    overrides: Partial<ConstructorParameters<typeof ReporterPipeline>[0]> = {},
  ): ReporterPipeline {
    return new ReporterPipeline({
      consoleReporter: { render: () => ({ stderr: "diagnostic\n", stdout: "console\n" }) },
      htmlReporter: { write: async (path) => writeFile(path, "current html") },
      jsonReporter: { write: async (path) => writeFile(path, "current json") },
      now,
      output: { writeError: () => undefined, writeOutput: () => undefined },
      ...overrides,
    });
  }

  it("publishes requested files and routes console streams", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-output-"));
    const output: string[] = [];
    try {
      const pipeline = createPipeline({
        output: {
          writeError: (message) => output.push(`err:${message}`),
          writeOutput: (message) => output.push(`out:${message}`),
        },
      });
      await pipeline.execute(report, { html: true, json: true, outputDirectory: directory });

      expect(await readFile(join(directory, "analysis.json"), "utf8")).toBe("current json");
      expect(await readFile(join(directory, "report.html"), "utf8")).toBe("current html");
      expect(output).toEqual([
        "out:console\n",
        "err:diagnostic\n",
        `out:Open HTML report: ${pathToFileURL(resolve(directory, "report.html")).href}\n`,
      ]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("prepares the analysis once for both formats and preserves valid JSON and HTML escaping", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-shared-"));
    try {
      const pipeline = createPipeline({
        htmlReporter: new HtmlReporter(),
        jsonReporter: new JsonReporter(),
      });
      const findings = vi.fn(() => report.findings);
      const tracedReport = {
        ...report,
        project: { ...report.project, name: "<fixture & data>" },
        get findings() {
          return findings();
        },
      };
      await pipeline.execute(tracedReport, {
        console: false,
        json: true,
        outputDirectory: join(directory, "json-only"),
      });
      const singleFormatReads = findings.mock.calls.length;
      expect(singleFormatReads).toBeGreaterThan(0);
      findings.mockClear();

      await pipeline.execute(tracedReport, {
        console: false,
        html: true,
        json: true,
        outputDirectory: directory,
      });
      expect(findings).toHaveBeenCalledTimes(singleFormatReads);

      const json = JSON.parse(await readFile(join(directory, "analysis.json"), "utf8")) as unknown;
      const html = await readFile(join(directory, "report.html"), "utf8");
      const embedded = html.match(/<script>window\.__ARCOVIA_ANALYSIS__=(.*);<\/script>/u)?.[1];
      if (embedded === undefined) throw new Error("Missing embedded analysis.");
      expect(embedded).toContain("\\u003cfixture \\u0026 data\\u003e");
      expect(JSON.parse(embedded)).toEqual(json);
      validateAnalysisJson(json);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it.each([
    { existing: "analysis.json", html: true, json: false },
    { existing: "report.html", html: false, json: true },
    { existing: "analysis.json", html: true, json: true },
    { existing: "report.html", html: true, json: true },
  ])(
    "rejects another project's $existing before rendering ($html, $json)",
    async ({ existing, html, json }) => {
      const directory = await mkdtemp(join(tmpdir(), "arcovia-report-owner-"));
      try {
        const payload = JSON.stringify({ project: { id: "another-project" } });
        const content =
          existing === "analysis.json"
            ? payload
            : `<script>window.__ARCOVIA_ANALYSIS__=${payload};</script>`;
        const latestPath = join(directory, existing);
        await writeFile(latestPath, content);
        const write = vi.fn(async () => undefined);
        const pipeline = createPipeline({ htmlReporter: { write }, jsonReporter: { write } });

        await expect(
          pipeline.execute(report, { html, json, outputDirectory: directory }),
        ).rejects.toThrow("Report output belongs to another project");
        expect(write).not.toHaveBeenCalled();
        expect(await readFile(latestPath, "utf8")).toBe(content);
        expect(await readdir(directory)).toEqual([existing]);
      } finally {
        await rm(directory, { force: true, recursive: true });
      }
    },
  );

  it("keeps legacy and foreign archives on disk while omitting them from the timeline", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-foreign-history-"));
    try {
      const history = join(directory, "history");
      await mkdir(history);
      await writeFile(join(history, "analysis-own.json"), previousAnalysis);
      const foreign = previousAnalysis.replace('"id":"project"', '"id":"other-project"');
      const legacy = JSON.stringify({
        metadata: { generatedAt: "2026-07-17T10:30:45.123Z" },
        summary: { overallScore: 80 },
      });
      await writeFile(join(history, "analysis-foreign.json"), foreign);
      await writeFile(join(history, "analysis-legacy.json"), legacy);
      await writeFile(join(directory, "analysis.json"), legacy);
      const pipeline = createPipeline({
        jsonReporter: {
          write: async (path, _report, options) => {
            expect(options.history).toEqual([
              { generatedAt: "2026-07-17T10:30:45.123Z", overallScore: 70 },
            ]);
            await writeFile(path, "current json");
          },
        },
      });
      await pipeline.execute(report, { json: true, outputDirectory: directory });
      expect(await readFile(join(history, "analysis-foreign.json"), "utf8")).toBe(foreign);
      expect(await readFile(join(history, "analysis-legacy.json"), "utf8")).toBe(legacy);
      expect(await readFile(join(history, archivedJson), "utf8")).toBe(legacy);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("archives the requested pair and reads legacy archives in place", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-history-"));
    const legacyJson = "analysis-2026-07-16T10-30-45-123Z.json";
    const legacyHtml = "report-2026-07-16T10-30-45-123Z.html";
    try {
      await writeFile(join(directory, "analysis.json"), previousAnalysis);
      await writeFile(join(directory, "report.html"), htmlArtifact(previousAnalysis));
      await writeFile(join(directory, legacyJson), previousAnalysis);
      await writeFile(join(directory, legacyHtml), htmlArtifact(previousAnalysis));
      const pipeline = createPipeline({
        jsonReporter: {
          write: async (path, _report, options) => {
            expect(options.history?.map((point) => point.reportPath)).toEqual([
              legacyHtml,
              `history/${archivedHtml}`,
            ]);
            await writeFile(path, "current json");
          },
        },
      });

      await pipeline.execute(report, { html: true, json: true, outputDirectory: directory });

      expect(await readFile(join(directory, "history", archivedJson), "utf8")).toBe(
        previousAnalysis,
      );
      expect(await readFile(join(directory, "history", archivedHtml), "utf8")).toBe(
        htmlArtifact(previousAnalysis),
      );
      expect(await readFile(join(directory, legacyJson), "utf8")).toBe(previousAnalysis);
      expect(await readFile(join(directory, legacyHtml), "utf8")).toBe(
        htmlArtifact(previousAnalysis),
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("keeps timeline points without linking HTML from another project or run", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-pairing-"));
    try {
      const history = join(directory, "history");
      await mkdir(history);
      await writeFile(join(directory, "analysis.json"), previousAnalysis);
      await writeFile(join(directory, "report.html"), "unverifiable HTML");
      for (const [suffix, html] of [
        ["foreign", previousAnalysis.replace('"id":"project"', '"id":"foreign"')],
        ["older-run", previousAnalysis.replace("2026-07-17", "2026-07-16")],
      ] as const) {
        await writeFile(join(history, `analysis-${suffix}.json`), previousAnalysis);
        await writeFile(join(history, `report-${suffix}.html`), htmlArtifact(html));
      }
      const pipeline = createPipeline({
        jsonReporter: {
          write: async (path, _report, options) => {
            expect(options.history).toEqual(
              Array(3).fill({ generatedAt: "2026-07-17T10:30:45.123Z", overallScore: 70 }),
            );
            await writeFile(path, "current json");
          },
        },
      });
      await pipeline.execute(report, { html: true, json: true, outputDirectory: directory });
      expect(await readFile(join(history, archivedHtml), "utf8")).toBe("unverifiable HTML");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("bounds timeline reads while retaining recent valid points in generation order", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-history-window-"));
    const history = join(directory, "history");
    const date = (day: number): string => new Date(Date.UTC(2026, 4, day)).toISOString();
    const suffix = (day: number): string => date(day).replaceAll(":", "-").replace(".", "-");
    const archive = (overallScore: number, generatedAt: string): string =>
      JSON.stringify({
        metadata: { generatedAt },
        project: { id: project.id },
        summary: { overallScore },
      });
    try {
      await mkdir(history);
      for (let day = 1; day <= 45; day++) {
        const content =
          day === 45
            ? "not JSON"
            : day === 44
              ? "{}"
              : archive(day === 43 ? 101 : day, date(day === 41 ? 1 : day));
        await writeFile(join(history, `analysis-${suffix(day)}.json`), content);
      }
      const legacyHtml = `report-${suffix(46)}.html`;
      await writeFile(join(directory, `analysis-${suffix(46)}.json`), archive(96, date(46)));
      await writeFile(join(directory, legacyHtml), htmlArtifact(archive(96, date(46))));
      const pipeline = createPipeline({
        jsonReporter: {
          write: async (path, _report, options) => {
            const points = options.history ?? [];
            expect(points.map(({ overallScore }) => overallScore)).toEqual([
              36, 37, 38, 39, 40, 42, 96,
            ]);
            expect(points.at(-1)?.reportPath).toBe(legacyHtml);
            expect(points.at(-2)?.reportPath).toBeUndefined();
            await writeFile(path, "current json");
          },
        },
      });

      vi.mocked(readFile).mockClear();
      await pipeline.execute(report, { json: true, outputDirectory: directory });
      const reads = vi.mocked(readFile).mock.calls.map(([path]) => path);
      expect(reads.filter((path) => String(path).endsWith(".json"))).toHaveLength(32);
      expect(reads.filter((path) => String(path).endsWith(".html"))).toEqual([
        join(directory, legacyHtml),
      ]);
      expect(reads).not.toContain(join(history, `analysis-${suffix(1)}.json`));
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("archives only the selected format and leaves unrelated output files in place", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-selective-"));
    try {
      await writeFile(join(directory, "analysis.json"), previousAnalysis);
      await writeFile(join(directory, "report.html"), "previous html");
      await writeFile(join(directory, "report-finance.html"), "finance html");
      const pipeline = createPipeline({
        jsonReporter: {
          write: async (path, _report, options) => {
            expect(options.history).toEqual([
              { generatedAt: "2026-07-17T10:30:45.123Z", overallScore: 70 },
            ]);
            await writeFile(path, "current json");
          },
        },
      });

      await pipeline.execute(report, { json: true, outputDirectory: directory });

      expect(await readFile(join(directory, "analysis.json"), "utf8")).toBe("current json");
      expect(await readFile(join(directory, "report.html"), "utf8")).toBe("previous html");
      expect(await readFile(join(directory, "report-finance.html"), "utf8")).toBe("finance html");
      expect(await readdir(join(directory, "history"))).toEqual([archivedJson]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("keeps artifacts from different analyses separate when archiving both formats", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-unpaired-"));
    try {
      const olderHtmlData = previousAnalysis.replace("2026-07-17", "2026-07-16");
      await writeFile(join(directory, "analysis.json"), previousAnalysis);
      await writeFile(
        join(directory, "report.html"),
        `<script>window.__ARCOVIA_ANALYSIS__=${olderHtmlData};</script>`,
      );
      const pipeline = createPipeline({
        jsonReporter: {
          write: async (path, _report, options) => {
            expect(options.history).toEqual([
              { generatedAt: "2026-07-17T10:30:45.123Z", overallScore: 70 },
            ]);
            await writeFile(path, "current json");
          },
        },
      });

      await pipeline.execute(report, { html: true, json: true, outputDirectory: directory });
      expect((await readdir(join(directory, "history"))).sort()).toEqual([
        archivedJson,
        "report-2026-07-18T10-30-45-123Z-2.html",
      ]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("keeps existing reports and history when the second renderer fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-failure-"));
    try {
      await mkdir(join(directory, "history"));
      await writeFile(join(directory, "analysis.json"), previousAnalysis);
      await writeFile(join(directory, "report.html"), "previous html");
      const pipeline = createPipeline({
        htmlReporter: {
          write: async (path) => {
            await writeFile(path, "partial report");
            throw new Error("render failed");
          },
        },
      });

      await expect(
        pipeline.execute(report, { html: true, json: true, outputDirectory: directory }),
      ).rejects.toThrow("render failed");

      expect(await readFile(join(directory, "analysis.json"), "utf8")).toBe(previousAnalysis);
      expect(await readFile(join(directory, "report.html"), "utf8")).toBe("previous html");
      expect(await readdir(join(directory, "history"))).toEqual([]);
      expect((await readdir(directory)).some((name) => name.startsWith(".arcovia-pending"))).toBe(
        false,
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("preserves a live writer's staging and reclaims it after the writer is killed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-staging-"));
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
          import { mkdtempSync, writeFileSync } from "node:fs";
          import { join } from "node:path";
          const staging = mkdtempSync(join(process.argv[1], ".arcovia-pending-" + process.pid + "-"));
          writeFileSync(join(staging, "analysis.json"), "unfinished report");
          process.send(staging);
          setInterval(() => {}, 1000);
        `,
        directory,
      ],
      { stdio: ["ignore", "ignore", "inherit", "ipc"] },
    );
    const exited = once(child, "exit");
    try {
      const [staging] = await Promise.race([
        once(child, "message"),
        exited.then(() => {
          throw new Error("Staging fixture exited before claiming the output.");
        }),
      ]);
      if (typeof staging !== "string") throw new Error("Expected a staging path.");
      const options = { json: true, outputDirectory: directory };
      const pipeline = createPipeline();

      await expect(pipeline.execute(report, options)).rejects.toThrow("Report output is busy");
      expect(await readFile(join(staging, "analysis.json"), "utf8")).toBe("unfinished report");

      expect(child.kill("SIGKILL")).toBe(true);
      await exited;
      await pipeline.execute(report, options);

      expect(await readFile(join(directory, "analysis.json"), "utf8")).toBe("current json");
      expect(await readdir(directory)).toEqual(["analysis.json"]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited.catch(() => undefined);
      await rm(directory, { force: true, recursive: true });
    }
  });

  it.each([true, false])(
    "rolls back a SIGKILL between report replacements (previous reports: %s)",
    async (hasPrevious) => {
      const directory = await mkdtemp(join(tmpdir(), "arcovia-report-sigkill-"));
      try {
        const json = join(directory, "analysis.json");
        const html = join(directory, "report.html");
        const history = join(directory, "history");
        if (hasPrevious) {
          await writeFile(json, previousAnalysis);
          await writeFile(html, "previous html");
        }
        const source = await readFile(
          new URL("../src/core/report-publication.ts", import.meta.url),
          "utf8",
        );
        const publication = ts.transpileModule(source, {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText;
        const child = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "--eval",
            `
              import fs from "node:fs/promises";
              import { syncBuiltinESMExports } from "node:module";
              import { join } from "node:path";
              const [directory, hasPrevious, publication] = process.argv.slice(1);
              const json = join(directory, "analysis.json");
              const rename = fs.rename;
              fs.rename = async (source, target) => {
                await rename(source, target);
                if (target === json) process.kill(process.pid, "SIGKILL");
              };
              syncBuiltinESMExports();
              const staging = await fs.mkdtemp(join(directory, ".arcovia-pending-" + process.pid + "-"));
              await fs.writeFile(join(staging, "analysis.json"), "interrupted json");
              await fs.writeFile(join(staging, "report.html"), "interrupted html");
              const { publishReports } = await import(publication);
              await publishReports(directory, staging, ["analysis.json", "report.html"].map(filename => ({
                filename,
                ...(hasPrevious === "true" ? { archiveSuffix: "2026-07-18T10-30-45-123Z" } : {}),
              })));
            `,
            directory,
            String(hasPrevious),
            `data:text/javascript,${encodeURIComponent(publication)}`,
          ],
          { timeout: 4000 },
        );
        expect(child.error).toBeUndefined();
        expect(child.status).not.toBe(0);
        expect(await readFile(json, "utf8")).toBe("interrupted json");
        const pipeline = createPipeline({
          jsonReporter: {
            write: async (path, _report, options) => {
              if (hasPrevious) {
                expect(await readFile(json, "utf8")).toBe(previousAnalysis);
                expect(await readFile(html, "utf8")).toBe("previous html");
                expect(await readdir(history)).toEqual([]);
              } else {
                await expect(readFile(json, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
                await expect(readFile(html, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
              }
              expect(options.history).toHaveLength(hasPrevious ? 1 : 0);
              await writeFile(path, "current json");
            },
          },
        });
        await pipeline.execute(report, { html: true, json: true, outputDirectory: directory });
        expect(await readFile(json, "utf8")).toBe("current json");
        expect(await readFile(html, "utf8")).toBe("current html");
        if (hasPrevious)
          expect((await readdir(history)).sort()).toEqual([archivedJson, archivedHtml]);
      } finally {
        await rm(directory, { force: true, recursive: true });
      }
    },
  );

  it("leaves old ownerless staging in place when it cannot prove the writer is gone", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-ownerless-"));
    try {
      const staging = join(directory, ".arcovia-pending");
      await mkdir(staging);
      const pendingReport = join(staging, "analysis.json");
      await writeFile(pendingReport, "possibly active report");

      await expect(
        createPipeline().execute(report, { json: true, outputDirectory: directory }),
      ).rejects.toThrow("Cannot verify the owner");
      expect(await readFile(pendingReport, "utf8")).toBe("possibly active report");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("restores the first report if publishing the second one fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-report-rollback-"));
    try {
      await writeFile(join(directory, "analysis.json"), previousAnalysis);
      await writeFile(join(directory, "report.html"), "previous html");
      const pipeline = createPipeline({
        htmlReporter: { write: async () => undefined },
      });

      await expect(
        pipeline.execute(report, { html: true, json: true, outputDirectory: directory }),
      ).rejects.toMatchObject({ code: "ENOENT" });

      expect(await readFile(join(directory, "analysis.json"), "utf8")).toBe(previousAnalysis);
      expect(await readFile(join(directory, "report.html"), "utf8")).toBe("previous html");
      expect(await readdir(join(directory, "history"))).toEqual([]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
});
