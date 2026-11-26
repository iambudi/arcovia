import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FrameworkType } from "../src/domain/index.js";
import { ArchitectureGraphBuilder } from "../src/graph/index.js";
import { ProjectParser } from "../src/parser/index.js";
import { INITIAL_RULES } from "../src/rules/index.js";
import { ProjectScanner } from "../src/scanner/index.js";
import { Logger } from "../src/shared/index.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map(async (directory) => rm(directory, { force: true, recursive: true })),
  );
});

async function createProject(files: Readonly<Record<string, string>>): Promise<string> {
  const projectPath = await mkdtemp(join(tmpdir(), "arcovia-parser-"));
  temporaryDirectories.push(projectPath);

  for (const [relativePath, content] of Object.entries(files)) {
    const destination = join(projectPath, relativePath);
    await mkdir(join(destination, ".."), { recursive: true });
    await writeFile(destination, content);
  }

  return projectPath;
}

describe("ProjectParser", () => {
  it.each([
    {
      name: "inherited options",
      overrides: {},
      expected: ["src/other.ts", "src/selected.ts"],
    },
    {
      name: "local override",
      overrides: { allowJs: true },
      expected: ["src/legacy.js", "src/other.ts", "src/selected.ts"],
    },
  ])("keeps scanner-selected roots with $name", async ({ overrides, expected }) => {
    const projectPath = await createProject({
      "package.json": '{"name":"inherited-config"}',
      "tsconfig.json": JSON.stringify({
        extends: "./configs/intermediate.json",
        compilerOptions: overrides,
        include: ["src/selected.ts"],
      }),
      "configs/intermediate.json": '{"extends":"./base.json"}',
      "configs/base.json": '{"compilerOptions":{"allowJs":false}}',
      "src/legacy.js": "export const legacy = true;",
      "src/other.ts": "export const other = true;",
      "src/selected.ts": "export const selected = true;",
    });
    const project = await new ProjectScanner().scan({ projectPath });
    expect(project.files.map(({ relativePath }) => relativePath)).toContain("src/legacy.js");

    const model = new ProjectParser().parse({ project });
    expect(model.modules.map(({ path }) => path).sort()).toEqual(expected);
  });

  it("extracts imports, exports, components, hooks, contexts, routes, and symbols in one model", async () => {
    const projectPath = await createProject({
      "package.json": '{"name":"react-example","dependencies":{"react":"19.0.0"}}',
      "src/app.tsx": [
        'import type { Props } from "./types";',
        'import React, { createContext, useContext, useState } from "react";',
        'import { Route } from "react-router-dom";',
        "const Deferred = await import(`./deferred`);",
        "const AppContext = createContext(null);",
        "export const App = () => {",
        "  const [count] = useState(0);",
        '  return <Route path="/home" />;',
        "};",
        "export default function Button({ label }: Props) {",
        "  useContext(AppContext);",
        "  return <button>{label}</button>;",
        "}",
        "export { Deferred };",
      ].join("\n"),
    });
    const project = await new ProjectScanner().scan({ projectPath });

    const model = new ProjectParser().parse({ project });

    expect(model.modules).toHaveLength(1);
    expect(model.imports.map((entry) => entry.source)).toEqual([
      "./types",
      "react",
      "react-router-dom",
      "./deferred",
    ]);
    expect(model.imports[0]?.isTypeOnly).toBe(true);
    expect(model.imports[3]?.isDynamic).toBe(true);
    expect(model.exports.map((entry) => entry.name)).toEqual(["App", "Button", "Deferred"]);
    expect(model.components.map((component) => component.name).sort()).toEqual(["App", "Button"]);
    expect(model.components.find((component) => component.name === "App")?.hooks).toEqual([
      "useState",
    ]);
    expect(model.hooks.map((hook) => hook.name).sort()).toEqual(["useContext", "useState"]);
    expect(model.contexts.map((context) => context.kind).sort()).toEqual(["create", "use"]);
    expect(model.routes[0]?.path).toBe("/home");
    expect(model.symbols.map((symbol) => symbol.name)).toContain("App");
  });

  it("records only literal calls to CommonJS require", async () => {
    const projectPath = await createProject({
      "package.json": '{"name":"require-calls","type":"module"}',
      "script.cjs": [
        'const target = "./computed";',
        "require(target);",
        'function local(require) { require("./shadowed"); }',
        '({ require() {} }).require("./method");',
        'require("./real.cjs");',
      ].join("\n"),
      "script.cts": "require(`./real.cts`);",
      "script.js": 'require("./esm.js");',
    });
    const project = await new ProjectScanner().scan({ projectPath });

    const model = new ProjectParser().parse({ project });

    expect(model.imports.map(({ source }) => source).sort()).toEqual(["./real.cjs", "./real.cts"]);
    expect(model.imports.every(({ isDynamic, isTypeOnly }) => !isDynamic && !isTypeOnly)).toBe(
      true,
    );
  });

  it("records anonymous default React components in both export forms", async () => {
    const projectPath = await createProject({
      "package.json": '{"name":"anonymous-components"}',
      "src/arrow.tsx": "export default () => <main />;",
      "src/function.tsx": "export default function () { return <main />; }",
      "src/value.ts": "export default () => 42;",
      "src/commonjs.ts": "const value = 42; export = value;",
    });
    const project = await new ProjectScanner().scan({ projectPath });
    const model = new ProjectParser().parse({ project });

    expect(model.components.map(({ name, type }) => [name, type]).sort()).toEqual([
      ["default", "arrow"],
      ["default", "function"],
    ]);
    const paths = new Map(project.files.map(({ id, relativePath }) => [id, relativePath]));
    expect(model.exports.map(({ fileId }) => paths.get(fileId)).sort()).toEqual([
      "src/arrow.tsx",
      "src/function.tsx",
      "src/value.ts",
    ]);
    expect(model.exports.every(({ isDefault, isAnonymous }) => isDefault && isAnonymous)).toBe(
      true,
    );
  });

  it("uses React and Router bindings and returned UI to classify architecture signals", async () => {
    const projectPath = await createProject({
      "package.json": '{"name":"react-bindings","dependencies":{"react":"19.0.0"}}',
      "src/app.tsx": [
        'import React, { createElement as element, useState as state, memo as wrap } from "react";',
        'import type { FC as View } from "react";',
        'import { Route as Page } from "react-router-dom";',
        'import * as Router from "react-router";',
        'import { useRemote as remote } from "./hooks";',
        "const obj = { user() {}, usePretend() {}, memo(f: unknown) { return f; } };",
        "function Route() { return null; }",
        "function useLocal() { return 1; }",
        "function Factory() { const incidental = <div />; return { incidental }; }",
        "const Fake = obj.memo(() => <p />);",
        "class Utility {}",
        "class EmptyView extends React.Component { render() { return null; } }",
        "const TypedView: View = () => null;",
        'const Wrapped = wrap(function View() { return element("span"); });',
        'function shadow(Page: any, state: () => void) { state(); return <Page path="/shadow" />; }',
        "export function App() {",
        "  obj.user(); obj.usePretend(); state(0); React.useEffect(() => {}); remote(); useLocal();",
        '  const ui = <><Route path="/fake" /><Page path="/named" /><Router.Route path={"/namespace"} /></>;',
        "  return ui;",
        "}",
      ].join("\n"),
      "src/hooks.ts": "export function useRemote() { return 1; }",
      "src/legacy.js": [
        'const { createElement: h, useReducer: reducer } = require("react");',
        'function Legacy() { reducer(() => 0, 0); return h("div"); }',
      ].join("\n"),
    });
    const project = await new ProjectScanner().scan({ projectPath });
    const model = new ProjectParser().parse({ project });
    const hooks = ["useEffect", "useLocal", "useRemote", "useState"];

    expect(model.components.map(({ name }) => name).sort()).toEqual([
      "App",
      "EmptyView",
      "Legacy",
      "TypedView",
      "Wrapped",
    ]);
    expect(model.hooks.map(({ name }) => name).sort()).toEqual([...hooks, "useReducer"].sort());
    expect(model.components.find(({ name }) => name === "App")?.hooks).toEqual(hooks);
    expect(model.routes.map(({ path }) => path).sort()).toEqual(["/named", "/namespace"]);
  });

  it("tracks unused exports by resolved module identity across aliases and barrels", async () => {
    const projectPath = await createProject({
      "package.json": '{"name":"export-usage"}',
      "src/origin.ts": "export const token = 1, forwarded = 2, shadowed = 3, unused = 4;",
      "src/other.ts": "export const token = 1;",
      "src/wild.ts": "export const reached = 1;",
      "src/tools.ts": "export const helper = 1;",
      "src/barrel.ts": [
        'export { forwarded as visible } from "./origin.js";',
        'export * from "./origin";',
        'export * from "./wild";',
        'export * as Tools from "./tools";',
        "export const shadowed = 0;",
      ].join("\n"),
      "src/consumer.ts": [
        'import { token as localToken } from "./origin";',
        'import { visible, shadowed, reached, Tools } from "./barrel";',
      ].join("\n"),
    });
    const project = await new ProjectScanner().scan({ projectPath });
    const model = new ProjectParser().parse({ project });
    const rule = INITIAL_RULES.find(({ id }) => id === "unused-export");
    if (rule === undefined) throw new Error("Unused export rule is missing.");
    const findings = await rule.execute({
      configuration: { rules: {} },
      graph: new ArchitectureGraphBuilder().build(model, project.root),
      logger: new Logger({ level: "ERROR" }),
      model,
      project,
    });

    expect(
      findings.map(({ location, evidence }) => `${location.file}:${evidence[0]?.value}`).sort(),
    ).toEqual(["src/origin.ts:shadowed", "src/origin.ts:unused", "src/other.ts:token"]);
  });

  it("discovers Next.js app-router routes", async () => {
    const projectPath = await createProject({
      "app/dashboard/page.tsx": "export default function Dashboard() { return <main />; }",
      "package.json": '{"name":"next-example","dependencies":{"next":"15.0.0"}}',
    });
    const project = await new ProjectScanner().scan({ projectPath });

    const model = new ProjectParser().parse({ project });

    expect(project.framework).toBe(FrameworkType.Next);
    expect(model.routes).toHaveLength(1);
    expect(model.routes[0]?.kind).toBe("next-app");
    expect(model.routes[0]?.path).toBe("/dashboard");
  });

  it("does not classify Next.js route handlers as React components", async () => {
    const projectPath = await createProject({
      "app/api/jobs/route.ts": [
        "export async function GET() { return Response.json({ jobs: [] }); }",
        "export async function POST() { return Response.json({ created: true }); }",
      ].join("\n"),
      "package.json": '{"name":"next-route-handlers","dependencies":{"next":"15.0.0"}}',
    });
    const project = await new ProjectScanner().scan({ projectPath });

    const model = new ProjectParser().parse({ project });

    expect(model.components).toEqual([]);
    expect(model.symbols.map((symbol) => symbol.name).sort()).toEqual(["GET", "POST"]);
  });

  it("keeps imported child components distinct from their parent component", async () => {
    const projectPath = await createProject({
      "package.json": '{"name":"component-imports","dependencies":{"react":"19.0.0"}}',
      "src/modules/landing-new/final-cta/index.tsx":
        "export default function FinalCTA() { return <section />; }",
      "src/modules/landing-new/index.tsx": [
        'import FinalCTA from "./final-cta";',
        "export default function LandingNew() { return <FinalCTA />; }",
      ].join("\n"),
    });
    const project = await new ProjectScanner().scan({ projectPath });

    const model = new ProjectParser().parse({ project });

    expect(model.components.map((component) => component.name).sort()).toEqual([
      "FinalCTA",
      "LandingNew",
    ]);
  });

  it("normalizes root App Router and Pages Router routes", async () => {
    const projectPath = await createProject({
      "app/page.tsx": "export default function Home() { return <main />; }",
      "package.json": '{"name":"next-routes","dependencies":{"next":"15.0.0"}}',
      "pages/index.tsx": "export default function LegacyHome() { return <main />; }",
    });
    const project = await new ProjectScanner().scan({ projectPath });

    const model = new ProjectParser().parse({ project });

    expect(model.routes.map((route) => route.path).sort()).toEqual(["/", "/"]);
  });

  it("records syntax diagnostics and continues parsing other files", async () => {
    const projectPath = await createProject({
      "package.json": '{"name":"broken-example"}',
      "src/broken.ts": "const = ;",
      "src/valid.tsx": "export function Valid() { return <main />; }",
    });
    const project = await new ProjectScanner().scan({ projectPath });

    const model = new ProjectParser().parse({ project });

    expect(model.parseErrors).not.toHaveLength(0);
    expect(model.modules).toHaveLength(2);
    expect(model.components.map((component) => component.name)).toContain("Valid");
  });
});
