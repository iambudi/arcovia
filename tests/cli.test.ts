import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";
import { createDefaultDependencies } from "../src/cli/default-dependencies.js";
import type {
  AnalysisReport,
  AnalyzeProjectInput,
  CliDependencies,
  CommandRunner,
  Spinner,
} from "../src/cli/index.js";
import { ExitCode, isCliEntrypoint, run } from "../src/cli/index.js";
import { FrameworkType, PackageManager, WorkspaceType } from "../src/domain/index.js";
import type { AnalysisJsonFile } from "../src/reporters/index.js";
import { Logger } from "../src/shared/index.js";

class RecordingSpinner implements Spinner {
  public readonly messages: string[] = [];

  public fail(text: string): void {
    this.messages.push(`fail:${text}`);
  }

  public start(text: string): void {
    this.messages.push(`start:${text}`);
  }

  public succeed(text: string): void {
    this.messages.push(`success:${text}`);
  }
}

function createDependencies(overrides: Partial<CliDependencies> = {}): {
  readonly dependencies: CliDependencies;
  readonly output: string[];
  readonly spinner: RecordingSpinner;
} {
  const output: string[] = [];
  const spinner = new RecordingSpinner();
  const commandRunner: CommandRunner = {
    analyze: async (input) => createReport(input.projectPath),
  };
  const writer = { write: (message: string) => output.push(message) };

  return {
    dependencies: {
      commandRunner,
      configuration: { debug: false },
      createSpinner: () => spinner,
      currentDirectory: () => "/workspace",
      fileSystem: { stat: async () => ({ isDirectory: () => true }) },
      logger: new Logger({ level: "ERROR", writer }),
      standardError: writer,
      standardOutput: writer,
      version: "0.1.0",
      ...overrides,
    },
    output,
    spinner,
  };
}

describe("Arcovia CLI", () => {
  it("writes only summary metrics to stdout and reports progress on stderr without artifacts", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-cli-summary-"));
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await writeFile(join(directory, "package.json"), '{"name":"summary-fixture"}');
      await writeFile(join(directory, "a.ts"), 'import { b } from "./b.js"; export const a = b;');
      await writeFile(join(directory, "b.ts"), 'import { a } from "./a.js"; export const b = a;');
      await writeFile(join(directory, "syntax.ts"), "export const incomplete = ;");
      const stdout: string[] = [];
      const runtime = createDefaultDependencies();
      const { dependencies } = createDependencies({
        commandRunner: runtime.commandRunner,
        createSpinner: runtime.createSpinner,
        currentDirectory: () => directory,
        fileSystem: runtime.fileSystem,
        standardError: process.stderr,
        standardOutput: { write: (message) => stdout.push(message) },
      });

      expect(await run(["node", "arcovia", "analyze", "--summary-json"], dependencies)).toBe(
        ExitCode.Success,
      );
      expect(stdout).toHaveLength(1);
      expect(JSON.parse(stdout.join(""))).toEqual({
        overallScore: expect.any(Number),
        grade: expect.any(String),
        critical: 1,
        errors: 0,
        warnings: expect.any(Number),
      });
      const diagnostics = stderr.mock.calls.map(([message]) => String(message)).join("");
      expect(diagnostics).toContain("Scanning project");
      expect(diagnostics).toContain("Parser Error");
      expect((await readdir(directory)).sort()).toEqual([
        "a.ts",
        "b.ts",
        "package.json",
        "syntax.ts",
      ]);
    } finally {
      stderr.mockRestore();
      await rm(directory, { force: true, recursive: true });
    }
  });

  it.each([["--html"], ["--json"], ["--open"], ["--output", "reports"], ["--benchmark"]])(
    "rejects --summary-json together with %s before analysis",
    async (...flags) => {
      const analyze = vi.fn(async (input: AnalyzeProjectInput) => createReport(input.projectPath));
      const { dependencies, output } = createDependencies({ commandRunner: { analyze } });

      expect(
        await run(["node", "arcovia", "analyze", "--summary-json", ...flags], dependencies),
      ).toBe(ExitCode.InvalidArguments);
      expect(output.join("")).toContain("cannot be used with");
      expect(analyze).not.toHaveBeenCalled();
    },
  );

  it("recognizes a symlinked executable as the CLI entrypoint", () => {
    const realPaths = new Map([
      ["/usr/local/bin/arcovia", "/workspace/dist/cli.js"],
      ["/workspace/dist/cli.js", "/workspace/dist/cli.js"],
    ]);

    expect(
      isCliEntrypoint("/usr/local/bin/arcovia", "/workspace/dist/cli.js", (path) => {
        const resolved = realPaths.get(path);
        if (resolved === undefined) throw new Error("Missing path.");
        return resolved;
      }),
    ).toBe(true);
  });

  it("delegates analyze options to the Core boundary", async () => {
    const calls: AnalyzeProjectInput[] = [];
    const { dependencies, output, spinner } = createDependencies({
      commandRunner: {
        analyze: async (input) => {
          calls.push(input);
          return createReport(input.projectPath);
        },
      },
    });

    const exitCode = await run(
      [
        "node",
        "arcovia",
        "analyze",
        "apps/web",
        "--html",
        "--json",
        "--verbose",
        "--output",
        "reports",
      ],
      dependencies,
    );

    expect(exitCode).toBe(0);
    expect(calls).toEqual([
      {
        generateHtml: true,
        generateJson: true,
        outputPath: resolve("/workspace", "reports"),
        projectPath: resolve("/workspace", "apps/web"),
        verbose: true,
      },
    ]);
    expect(spinner.messages).toEqual([
      "start:Validating project",
      "success:Project validated",
      "start:Scanning project",
      "success:Scanned 0 files (0 modules)",
      "success:Analysis completed in 0 ms",
    ]);
    expect(output.join("")).toContain("🦉 Arcovia v0.1.0");
    expect(output.join("")).toContain(`Report         ${join("reports", "report.html")}`);
    expect(output.join("")).toContain("Click the HTML report to open it in your browser.");
  });

  it("supports the analyse alias and generates reports by default", async () => {
    const calls: AnalyzeProjectInput[] = [];
    const { dependencies } = createDependencies({
      commandRunner: {
        analyze: async (input) => {
          calls.push(input);
          return createReport(input.projectPath);
        },
      },
    });

    expect(await run(["node", "arcovia", "analyse"], dependencies)).toBe(0);
    expect(calls).toEqual([
      {
        generateHtml: true,
        generateJson: true,
        projectPath: resolve("/workspace"),
        verbose: false,
      },
    ]);
  });

  it("rejects the unsupported Markdown flag before starting analysis", async () => {
    const { dependencies, output, spinner } = createDependencies();

    expect(await run(["node", "arcovia", "analyze", "--markdown"], dependencies)).toBe(
      ExitCode.InvalidArguments,
    );
    expect(output.join("")).toContain("unknown option '--markdown'");
    expect(spinner.messages).toEqual([]);
  });

  it("loads root policies and writes the default report at the root when invoked from a subdirectory", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-cli-root-"));
    try {
      const source = join(directory, "src");
      await mkdir(source);
      await writeFile(join(directory, "package.json"), JSON.stringify({ name: "root-fixture" }));
      await writeFile(
        join(directory, ".arcovia.json"),
        JSON.stringify({
          policies: [
            {
              id: "ui-boundary",
              description: "UI must not import the server",
              from: ["src/ui.ts"],
              disallow: ["src/server.ts"],
              severity: "error",
            },
          ],
        }),
      );
      await writeFile(
        join(source, "ui.ts"),
        'import { data } from "./server.js";\nconsole.log(data);',
      );
      await writeFile(join(source, "server.ts"), 'export const data = "server";');

      const runtime = createDefaultDependencies();
      const { dependencies, output } = createDependencies({
        commandRunner: runtime.commandRunner,
        currentDirectory: () => source,
        fileSystem: runtime.fileSystem,
      });
      expect(await run(["node", "arcovia", "analyze"], dependencies)).toBe(0);

      const reportPath = join(directory, ".arcovia-report", "report.html");
      expect(output.join("")).toContain(`Report         ${reportPath}`);
      expect(output.join("")).toContain("Context        Not assessed (5% weight)");
      expect(await readFile(reportPath, "utf8")).toContain("<!doctype html>");
      const artifact: unknown = JSON.parse(
        await readFile(join(directory, ".arcovia-report", "analysis.json"), "utf8"),
      );
      expect(artifact).toMatchObject({
        analysis: {
          policies: [
            expect.objectContaining({ id: "ui-boundary", status: "failed", violationCount: 1 }),
          ],
        },
        findings: expect.arrayContaining([
          expect.objectContaining({
            ruleId: "architecture-policy",
            location: expect.objectContaining({ file: "src/ui.ts", line: 1 }),
          }),
        ]),
      });
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("applies root JSX thresholds without affecting default runs or accepting typos", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-cli-thresholds-"));
    try {
      const source = join(directory, "src");
      const configPath = join(directory, ".arcovia.json");
      await mkdir(source);
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify({ name: "threshold-fixture", dependencies: { react: "*" } }),
      );
      for (const [name, depth] of [
        ["Nine", 9],
        ["Ten", 10],
        ["Eleven", 11],
      ] as const) {
        const jsx = `${"<div>".repeat(depth - 1)}<span />${"</div>".repeat(depth - 1)}`;
        await writeFile(
          join(source, `${name}.tsx`),
          `export function ${name}() { return ${jsx}; }\n`,
        );
      }

      const runtime = createDefaultDependencies();
      const { dependencies, output } = createDependencies({
        commandRunner: runtime.commandRunner,
        currentDirectory: () => source,
        fileSystem: runtime.fileSystem,
      });
      const args = ["node", "arcovia", "analyze", "--json"];
      const jsxFindings = async () => {
        const report = JSON.parse(
          await readFile(join(directory, ".arcovia-report", "analysis.json"), "utf8"),
        ) as AnalysisJsonFile;
        return report.findings
          .filter((finding) => finding.ruleId === "deeply-nested-jsx")
          .map(({ description, evidence }) => [
            description,
            evidence.find(({ metric }) => metric === "threshold")?.actual,
          ]);
      };

      expect(await run(args, dependencies)).toBe(ExitCode.Success);
      expect(await jsxFindings()).toEqual([
        ["Eleven has JSX depth 11.", 8],
        ["Nine has JSX depth 9.", 8],
        ["Ten has JSX depth 10.", 8],
      ]);

      await writeFile(
        configPath,
        JSON.stringify({ rules: { "deeply-nested-jsx": { maxDepth: 10 } } }),
      );
      expect(await run(args, dependencies)).toBe(ExitCode.Success);
      expect(await jsxFindings()).toEqual([["Eleven has JSX depth 11.", 10]]);

      await writeFile(
        configPath,
        JSON.stringify({ rules: { "deeply-nested-jsx": { maxDepht: 10 } } }),
      );
      expect(await run(args, dependencies)).toBe(ExitCode.GeneralFailure);
      expect(output.join("")).toContain(
        "Unknown threshold option: rules.deeply-nested-jsx.maxDepht.",
      );
      expect(await jsxFindings()).toEqual([["Eleven has JSX depth 11.", 10]]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it.each([
    {
      name: "runtime imports",
      dependency: 'import { b } from "./b.js"; export const a = () => b;',
      cycles: 1,
    },
    {
      name: "a type-only import",
      dependency: 'import type { B } from "./b.js"; export const a: B = 1;',
      cycles: 0,
      verbatimModuleSyntax: true,
    },
    {
      name: "inline type specifiers with default emit",
      dependency: 'import { type B } from "./b.js"; export const a: B = 1;',
      cycles: 0,
    },
    {
      name: "inline type specifiers with verbatim emit",
      dependency: 'import { type B } from "./b.js"; export const a: B = 1;',
      cycles: 1,
      verbatimModuleSyntax: true,
    },
    {
      name: "mixed type and value specifiers",
      dependency: 'import { type B, b } from "./b.js"; export const a = () => b;',
      cycles: 1,
    },
    {
      name: "an empty named import with verbatim emit",
      dependency: 'import {} from "./b.js"; export const a = 1;',
      cycles: 1,
      verbatimModuleSyntax: true,
    },
    {
      name: "a side-effect import",
      dependency: 'import "./b.js"; export const a = 1;',
      cycles: 1,
    },
    {
      name: "a type-only re-export",
      dependency: 'export type { B } from "./b.js"; export const a = 1;',
      cycles: 0,
    },
    {
      name: "a lazy dynamic import awaited inside a function",
      dependency: 'export const a = async () => await import("./b.js");',
      cycles: 1,
      lazy: true,
    },
    {
      name: "an unawaited top-level dynamic import",
      dependency: 'export const a = import("./b.js");',
      cycles: 1,
      lazy: true,
    },
    {
      name: "a directly awaited top-level dynamic import",
      dependency: 'export const a = await (import("./b.js"));',
      cycles: 1,
    },
  ])("scores cycles through $name", async (fixture) => {
    const { dependency, cycles, lazy = false, verbatimModuleSyntax } = fixture;
    const directory = await mkdtemp(join(tmpdir(), "arcovia-cli-runtime-cycles-"));
    try {
      await writeFile(
        join(directory, "package.json"),
        '{"name":"runtime-cycle-fixture","type":"module"}',
      );
      await writeFile(
        join(directory, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { module: "NodeNext", verbatimModuleSyntax } }),
      );
      await writeFile(join(directory, "a.ts"), dependency);
      await writeFile(
        join(directory, "b.ts"),
        'import { a } from "./a.js"; export type B = number; export const b = () => a;',
      );

      const runtime = createDefaultDependencies();
      const { dependencies } = createDependencies({
        commandRunner: runtime.commandRunner,
        currentDirectory: () => directory,
        fileSystem: runtime.fileSystem,
      });
      expect(await run(["node", "arcovia", "analyze", "--json"], dependencies)).toBe(
        ExitCode.Success,
      );

      const report = JSON.parse(
        await readFile(join(directory, ".arcovia-report", "analysis.json"), "utf8"),
      ) as AnalysisJsonFile;
      const critical = lazy ? 0 : cycles;
      expect(report.graph.edges).toHaveLength(2);
      expect(report.graph.statistics.cycles).toBe(cycles);
      expect(report.summary.critical).toBe(critical);
      expect(report.score.breakdown.criticalRiskAdjustment).toBe(critical === 0 ? 0 : 10);
      expect(
        report.findings
          .filter(({ ruleId }) => ruleId === "no-circular-imports")
          .map(({ severity }) => severity),
      ).toEqual(critical === 0 ? [] : ["critical"]);
      expect(
        report.findings
          .filter(({ ruleId }) => ruleId === "lazy-import-cycle")
          .map(({ severity }) => severity),
      ).toEqual(lazy ? ["warning"] : []);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("scores a literal CommonJS require cycle as critical", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-cli-commonjs-cycle-"));
    try {
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify({
          name: "commonjs-cycle-fixture",
          type: "commonjs",
          imports: { "#entry": { import: "./decoy.mjs", require: "./a.cjs" } },
        }),
      );
      await writeFile(
        join(directory, "a.cjs"),
        'exports.load = require("./b"); exports.reload = () => require("./b");',
      );
      await writeFile(join(directory, "b.js"), 'exports.load = require("#entry");');
      await writeFile(join(directory, "decoy.mjs"), "export const decoy = true;");

      const runtime = createDefaultDependencies();
      const { dependencies } = createDependencies({
        commandRunner: runtime.commandRunner,
        currentDirectory: () => directory,
        fileSystem: runtime.fileSystem,
      });
      expect(await run(["node", "arcovia", "analyze", "--json"], dependencies)).toBe(
        ExitCode.Success,
      );

      const report = JSON.parse(
        await readFile(join(directory, ".arcovia-report", "analysis.json"), "utf8"),
      ) as AnalysisJsonFile;
      expect(report.graph.edges).toHaveLength(2);
      expect(report.graph.statistics.cycles).toBe(1);
      expect(report.summary.critical).toBe(1);
      expect(report.score.breakdown.criticalRiskAdjustment).toBe(10);
      expect(report.findings).toContainEqual(
        expect.objectContaining({ ruleId: "no-circular-imports", severity: "critical" }),
      );
      expect(report.findings).not.toContainEqual(
        expect.objectContaining({ ruleId: "duplicate-imports" }),
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("distinguishes import kinds, skips pure barrels, and reports a structural dependency path", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-cli-rule-signals-"));
    try {
      const files = {
        "package.json": '{"name":"rule-signals"}',
        ".arcovia.json":
          '{"rules":{"god-module":{"maxScore":0},"deep-dependency-chain":{"maxDepth":1}}}',
        "a.ts": 'import type { B } from "./b.js"; export type A = B;',
        "b.ts": 'import type { C } from "./c.js"; export type B = C;',
        "c.ts": "export type C = string;",
        "leaf.ts": "export const leaf = 1;",
        "barrel.ts": 'export { leaf } from "./leaf.js";',
        "mixed.ts": 'export { leaf } from "./leaf.js"; export const local = 2;',
        "side-effect.ts": 'export { leaf } from "./leaf.js"; import "setup";',
        "type-and-value.ts":
          'import type { Stats } from "node:fs"; import { stat } from "node:fs";',
        "duplicates.ts": [
          'import type { Stats } from "node:fs";',
          'import type { Dirent } from "node:fs";',
          'import { stat } from "node:fs";',
          'import { readFile } from "node:fs";',
        ].join("\n"),
      };
      for (const [file, content] of Object.entries(files)) {
        await writeFile(join(directory, file), content);
      }
      const runtime = createDefaultDependencies();
      const { dependencies, output } = createDependencies({
        commandRunner: runtime.commandRunner,
        currentDirectory: () => directory,
        fileSystem: runtime.fileSystem,
      });
      expect(await run(["node", "arcovia", "analyze", "--json"], dependencies)).toBe(
        ExitCode.Success,
      );
      const report = JSON.parse(
        await readFile(join(directory, ".arcovia-report", "analysis.json"), "utf8"),
      ) as AnalysisJsonFile;

      const duplicates = report.findings.filter(({ ruleId }) => ruleId === "duplicate-imports");
      expect(
        duplicates.map(({ location, description }) => [location.file, location.line, description]),
      ).toEqual([
        ["duplicates.ts", 1, "The module has 2 type-only imports from node:fs."],
        ["duplicates.ts", 3, "The module has 2 value imports from node:fs."],
      ]);
      const godModules = report.findings
        .filter(({ ruleId }) => ruleId === "god-module")
        .map(({ location }) => location.file);
      expect(godModules).toContain("mixed.ts");
      expect(godModules).toContain("side-effect.ts");
      expect(godModules).not.toContain("barrel.ts");
      const chain = report.findings.find(({ ruleId }) => ruleId === "deep-dependency-chain");
      expect(chain?.description).toContain("structural dependency depth is 2");
      expect(chain?.evidence).toContainEqual({
        actual: "a.ts → b.ts → c.ts",
        metric: "dependencyPath",
        recommended: null,
      });
      expect(output.join("")).toContain("Path: a.ts → b.ts → c.ts");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("reports one policy violation per re-export declaration at its starting position", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-cli-policy-reexports-"));
    try {
      await writeFile(join(directory, "package.json"), JSON.stringify({ name: "workspace" }));
      await writeFile(join(directory, "pnpm-workspace.yaml"), "packages: [apps/*]\n");
      await writeFile(
        join(directory, ".arcovia.json"),
        JSON.stringify({
          policies: [
            {
              id: "server-boundary",
              description: "Do not import Web server code",
              from: ["apps/**/src/ui.ts"],
              disallow: ["apps/web/src/server.ts"],
              severity: "error",
            },
          ],
        }),
      );
      for (const name of ["web", "admin"]) {
        const packageRoot = join(directory, "apps", name);
        await mkdir(join(packageRoot, "src"), { recursive: true });
        await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name }));
        await writeFile(
          join(packageRoot, "tsconfig.json"),
          JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
        );
        await writeFile(join(packageRoot, "src", "server.ts"), "export const a = 1, b = 2;\n");
      }
      const firstOnLine = 'export { a as c } from "@/server";';
      const staticImport = 'import { a as local } from "@/server";';
      const webUi = "apps/web/src/ui.ts";
      await writeFile(
        join(directory, webUi),
        [
          "export {",
          "  a,",
          "  b,",
          '} from "@/server";',
          `${firstOnLine} export { b as d } from "@/server";`,
          `${staticImport} export {} from "@/server";`,
        ].join("\n"),
      );
      await writeFile(join(directory, "apps/admin/src/ui.ts"), 'import { a } from "@/server";\n');

      const runtime = createDefaultDependencies();
      const { dependencies } = createDependencies({
        commandRunner: runtime.commandRunner,
        currentDirectory: () => directory,
        fileSystem: runtime.fileSystem,
      });
      expect(await run(["node", "arcovia", "analyze", "--json"], dependencies)).toBe(0);
      const artifact = JSON.parse(
        await readFile(join(directory, ".arcovia-report", "analysis.json"), "utf8"),
      ) as AnalysisJsonFile;
      const violations = artifact.findings.filter(({ ruleId }) => ruleId === "architecture-policy");

      expect(violations).toHaveLength(5);
      expect(new Set(violations.map(({ id }) => id)).size).toBe(5);
      expect(violations.map(({ location }) => location)).toMatchObject([
        { file: webUi, line: 1, column: 1 },
        { file: webUi, line: 5, column: 1 },
        { file: webUi, line: 5, column: firstOnLine.length + 2 },
        { file: webUi, line: 6, column: 1 },
        { file: webUi, line: 6, column: staticImport.length + 2 },
      ]);
      expect(artifact.analysis.policies).toMatchObject([
        { id: "server-boundary", status: "failed", violationCount: 5, files: [webUi] },
      ]);
      expect(artifact.score.breakdown.deductions).toContainEqual(
        expect.objectContaining({ ruleId: "architecture-policy", findingCount: 5 }),
      );
      const admin = artifact.graph.nodes.find(({ path }) => path === "apps/admin/src/ui.ts");
      const adminServer = artifact.graph.nodes.find(
        ({ path }) => path === "apps/admin/src/server.ts",
      );
      expect(admin).toBeDefined();
      expect(adminServer).toBeDefined();
      expect(artifact.graph.edges).toContainEqual(
        expect.objectContaining({ source: admin?.id, target: adminServer?.id, isExternal: false }),
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("opens the generated HTML report when --open is requested", async () => {
    const opened: string[] = [];
    const { dependencies, output } = createDependencies({
      openReport: async (url) => {
        opened.push(url);
      },
    });

    expect(await run(["node", "arcovia", "analyze", "--open"], dependencies)).toBe(0);
    expect(opened).toEqual(["file:///workspace/.arcovia-report/report.html"]);
    expect(output.join("")).toContain("Opening HTML report in your default browser...");
  });

  it("uses Arcovia global quality bands when benchmark is passed without a profile path", async () => {
    const calls: AnalyzeProjectInput[] = [];
    const { dependencies } = createDependencies({
      commandRunner: {
        analyze: async (input) => {
          calls.push(input);
          return createReport(input.projectPath);
        },
      },
    });

    expect(await run(["node", "arcovia", "analyze", "--benchmark"], dependencies)).toBe(0);
    expect(calls[0]?.benchmark).toMatchObject({
      cohort: "Arcovia global quality bands",
      score: { p25: 75, p50: 85, p75: 93 },
    });
  });

  it("reports a missing project without calling Core", async () => {
    const { dependencies, output } = createDependencies({
      fileSystem: {
        stat: async () => {
          throw new Error("ENOENT");
        },
      },
    });

    const exitCode = await run(["node", "arcovia", "analyze", "missing-project"], dependencies);

    expect(exitCode).toBe(4);
    expect(output.join("")).toContain(
      `Project not found: ${resolve("/workspace", "missing-project")}`,
    );
    expect(output.join("")).toContain("Run: arcovia analyze ./project");
  });

  it("reports the project root and framework from a subdirectory", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-doctor-"));
    try {
      await mkdir(join(directory, "src"));
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify({ name: "next-fixture", dependencies: { next: "*" } }),
      );
      const { dependencies, output } = createDependencies({
        currentDirectory: () => join(directory, "src"),
      });

      expect(await run(["node", "arcovia", "doctor"], dependencies)).toBe(ExitCode.Success);
      expect(output.join("")).toBe(
        `Arcovia v0.1.0 on Node.js ${process.version}\nProject root: ${directory}\nDetected framework: next\n`,
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("reports missing projects and invalid manifests with actionable errors", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-doctor-"));
    try {
      const missing = createDependencies({ currentDirectory: () => directory });
      expect(await run(["node", "arcovia", "doctor", "missing"], missing.dependencies)).toBe(
        ExitCode.ProjectNotFound,
      );
      expect(missing.output.join("")).toContain(
        `Arcovia could not find a project root for: ${join(directory, "missing")}`,
      );
      expect(missing.output.join("")).toContain("directory containing package.json");

      await writeFile(join(directory, "package.json"), "{");
      const invalid = createDependencies({ currentDirectory: () => directory });
      expect(await run(["node", "arcovia", "doctor", "."], invalid.dependencies)).toBe(
        ExitCode.ConfigurationError,
      );
      expect(invalid.output.join("")).toContain("Fix the JSON syntax in package.json");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("writes verbose analysis diagnostics to stderr for the requested invocation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-verbose-"));
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.stubEnv("ARCOVIA_DEBUG", "false");
    try {
      await writeFile(join(directory, "package.json"), '{"name":"verbose-fixture"}');
      await writeFile(join(directory, "index.ts"), "export const value = 1;\n");
      const runtime = createDefaultDependencies();
      const { dependencies, output } = createDependencies({
        commandRunner: runtime.commandRunner,
        currentDirectory: () => directory,
        fileSystem: runtime.fileSystem,
      });
      const args = ["node", "arcovia", "analyze", "--json"];

      expect(await run([...args, "--verbose"], dependencies)).toBe(ExitCode.Success);
      expect(stderr).toHaveBeenCalledWith("[DEBUG] Parsing project.\n");
      expect(output.join("")).not.toContain("[DEBUG]");

      stderr.mockClear();
      expect(await run(args, dependencies)).toBe(ExitCode.Success);
      expect(stderr).not.toHaveBeenCalledWith("[DEBUG] Parsing project.\n");

      vi.stubEnv("ARCOVIA_DEBUG", "true");
      const debugRuntime = createDefaultDependencies();
      expect(await run(args, { ...dependencies, commandRunner: debugRuntime.commandRunner })).toBe(
        ExitCode.Success,
      );
      expect(stderr).toHaveBeenCalledWith("[DEBUG] Parsing project.\n");
    } finally {
      vi.unstubAllEnvs();
      stderr.mockRestore();
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("registers init and version commands", async () => {
    for (const [command, expectedOutput] of [
      ["init", "Arcovia does not require project initialization.\n"],
      ["version", "0.1.0\n"],
    ] as const) {
      const { dependencies, output } = createDependencies();

      expect(await run(["node", "arcovia", command], dependencies)).toBe(0);
      expect(output).toEqual([expectedOutput]);
    }
  });

  it("renders help and standard version output", async () => {
    const help = createDependencies();
    const version = createDependencies();

    expect(await run(["node", "arcovia", "--help"], help.dependencies)).toBe(0);
    expect(help.output.join("")).toContain("Usage: arcovia [options] [command]");
    expect(help.output.join("")).toContain("analyze|analyse [options] [project-path]");

    expect(await run(["node", "arcovia", "--version"], version.dependencies)).toBe(0);
    expect(version.output).toEqual(["0.1.0\n"]);
  });
});

function createReport(projectPath: string): AnalysisReport {
  return {
    findings: [],
    generatedAt: "2026-07-18T00:00:00.000Z",
    graph: {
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
    },
    metadata: {
      arcoviaVersion: "0.1.0",
      duration: 0,
      framework: "react",
      generatedAt: "2026-07-18T00:00:00.000Z",
      nodeVersion: "22.17.1",
      packageManager: "pnpm",
    },
    metrics: {
      components: 0,
      contexts: 0,
      cycles: 0,
      dependencies: 0,
      exports: 0,
      hooks: 0,
      imports: 0,
      totalFiles: 0,
    },
    model: {
      components: [],
      contexts: [],
      exports: [],
      hooks: [],
      imports: [],
      modules: [],
      parseErrors: [],
      routes: [],
      symbols: [],
    },
    project: {
      files: [],
      framework: FrameworkType.React,
      id: "project-example",
      metadata: {
        directories: 1,
        hiddenFiles: 0,
        ignoredFiles: 0,
        scanDuration: 0,
        skippedFiles: 0,
        sourceFiles: 0,
        totalFiles: 0,
        workspacePackages: 1,
      },
      name: "example",
      packageManager: PackageManager.Pnpm,
      root: projectPath,
      workspace: WorkspaceType.SinglePackage,
    },
    score: {
      overall: 0,
      grade: "F",
      categories: [],
      breakdown: {
        categoryWeightedScore: 0,
        criticalRiskAdjustment: 0,
        maintenanceBurden: 0,
        contributors: [],
        deductions: [],
        strengths: [],
        summary: "test",
        weaknesses: [],
      },
      metadata: {
        confidence: { reason: "test", value: 0 },
        criticalFindings: 0,
        duplicateFindingsIgnored: 0,
        errorFindings: 0,
        normalizedFindingCount: 0,
        warningFindings: 0,
      },
    },
    version: "v1",
  };
}
