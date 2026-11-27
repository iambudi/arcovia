import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type {
  ExportStatement,
  ImportStatement,
  Module,
  ProjectModel,
} from "../src/domain/index.js";
import { ArchitectureGraphBuilder, GraphTraversal } from "../src/graph/index.js";
import { createDependencyResolver } from "../src/graph/module-resolver.js";

function createModule(id: string, fileId: string, path: string): Module {
  return {
    dependencies: [],
    exports: [],
    fileId,
    functionCount: 0,
    id,
    imports: [],
    lineCount: 1,
    path,
  };
}

function createImport(fileId: string, source: string, dynamic = false): ImportStatement {
  return {
    fileId,
    isDynamic: dynamic,
    isTypeOnly: false,
    line: 1,
    source,
    specifiers: [],
    type: dynamic ? "dynamic" : source.startsWith(".") ? "relative" : "package",
  };
}

function createReExport(fileId: string, source: string): ExportStatement {
  return {
    fileId,
    isAnonymous: false,
    isDefault: false,
    isTypeOnly: false,
    line: 1,
    name: "*",
    source,
  };
}

function createModel(
  modules: readonly Module[],
  imports: readonly ImportStatement[],
  exports: readonly ExportStatement[] = [],
): ProjectModel {
  return {
    components: [],
    contexts: [],
    exports,
    hooks: [],
    imports,
    modules,
    parseErrors: [],
    routes: [],
    symbols: [],
  };
}

describe("ArchitectureGraphBuilder", () => {
  it("keeps unresolved lookups cached separately for static and dynamic imports", () => {
    const resolve = createDependencyResolver([]);
    const staticResult = resolve("./missing", "src/entry.ts");
    const dynamicResult = resolve("./missing", "src/entry.ts", true);

    expect(staticResult).toMatchObject({ isLocal: true });
    expect(dynamicResult).toMatchObject({ isLocal: true });
    expect(resolve("./missing", "src/./entry.ts", false)).toBe(staticResult);
    expect(resolve("./missing", "src/entry.ts", true)).toBe(dynamicResult);
    expect(staticResult).not.toBe(dynamicResult);
  });

  it("builds local, external, dynamic, and broken import edges deterministically", () => {
    const model = createModel(
      [
        createModule("module-a", "file-a", "src/a.ts"),
        createModule("module-b", "file-b", "src/b.ts"),
      ],
      [
        createImport("file-a", "./b"),
        createImport("file-a", "./b", true),
        createImport("file-a", "react"),
        createImport("file-a", "./missing"),
        createImport("file-b", "./a"),
      ],
    );

    const graph = new ArchitectureGraphBuilder().build(model);
    const localEdge = graph.edges.find(
      (edge) => edge.source === "module-a" && edge.target === "module-b",
    );

    expect(graph.nodes).toHaveLength(4);
    expect(graph.edges).toHaveLength(4);
    expect(localEdge?.isDynamic).toBe(true);
    expect(graph.edges.filter((edge) => edge.isExternal)).toHaveLength(1);
    expect(graph.edges.filter((edge) => edge.isBroken)).toHaveLength(1);
    expect(graph.cycles).toHaveLength(1);
    expect(graph.cycles[0]?.nodes).toEqual(["module-a", "module-b"]);
    expect(graph.statistics.connectedComponents).toBe(1);
  });

  it("counts a deduplicated edge as runtime when any declaration loads it at runtime", () => {
    const modules = [
      createModule("a", "file-a", "src/a.ts"),
      createModule("b", "file-b", "src/b.ts"),
      createModule("c", "file-c", "src/c.ts"),
    ];
    const typeOnly = { ...createImport("file-a", "./b"), isTypeOnly: true };
    const runtime = createImport("file-a", "./b");
    const returnEdge = createImport("file-b", "./a");
    const typeOnlyTail = { ...createImport("file-b", "./c"), isTypeOnly: true };
    const builder = new ArchitectureGraphBuilder();

    const graph = builder.build(createModel(modules, [typeOnly, returnEdge, typeOnlyTail]));
    expect(graph.cycles).toEqual([]);
    expect(graph.edges).toHaveLength(3);
    expect(graph.orphans).toEqual([]);
    expect(graph.statistics.maxDepth).toBe(1);

    for (const declarations of [
      [typeOnly, runtime],
      [runtime, typeOnly],
    ]) {
      const mixed = builder.build(
        createModel(modules, [...declarations, returnEdge, typeOnlyTail]),
      );
      expect(mixed.cycles.map(({ nodes }) => nodes)).toEqual([["a", "b"]]);
      expect(mixed.edges).toEqual(graph.edges);
    }
  });

  it("does not classify direct self imports as circular dependencies", () => {
    const model = createModel(
      [
        createModule("self", "file-self", "src/self.ts"),
        createModule("orphan", "file-orphan", "src/orphan.ts"),
      ],
      [createImport("file-self", "./self")],
    );

    const graph = new ArchitectureGraphBuilder().build(model);

    expect(graph.cycles).toEqual([]);
    expect(graph.orphans).toEqual(["orphan"]);
    expect(graph.statistics.orphans).toBe(1);
  });

  it("reports overlapping eager and lazy cycles without downgrading the eager cycle", () => {
    const modules = ["a", "b", "c"].map((id) => createModule(id, id, `src/${id}.ts`));
    const builder = new ArchitectureGraphBuilder();
    const eager = [createImport("a", "./b"), createImport("b", "./a"), createImport("c", "./b")];
    const deferred = createImport("a", "./c", true);
    const graph = builder.build(createModel(modules, [...eager, deferred]));

    expect(graph.cycles.find((cycle) => !cycle.isLazy)?.nodes).toEqual(["a", "b"]);
    expect(graph.cycles.find((cycle) => cycle.isLazy)?.nodes).toEqual(["a", "c", "b"]);
    expect(graph.statistics.cycles).toBe(2);
    expect(graph.statistics.maxDepth).toBe(0);

    const eagerToC = createImport("a", "./c");
    for (const imports of [
      [...eager, deferred, eagerToC],
      [...eager, eagerToC, deferred],
    ]) {
      const mixed = builder.build(createModel(modules, imports));
      expect(mixed.edges).toEqual(graph.edges);
      expect(mixed.cycles.some((cycle) => cycle.isLazy)).toBe(false);
      expect(mixed.cycles.map(({ nodes }) => nodes)).toContainEqual(["a", "b"]);
    }
  });

  it("keeps a deferred cycle with a type-only return path structural only", () => {
    const model = createModel(
      ["a", "b"].map((id) => createModule(id, id, `src/${id}.ts`)),
      [createImport("a", "./b", true), { ...createImport("b", "./a"), isTypeOnly: true }],
    );

    const graph = new ArchitectureGraphBuilder().build(model);

    expect(graph.edges).toHaveLength(2);
    expect(graph.statistics.maxDepth).toBe(0);
    expect(graph.cycles).toEqual([]);
  });

  it("handles deep dependency chains and closes them into one cycle without recursion", () => {
    const length = 15_000;
    const modules = Array.from({ length }, (_, index) =>
      createModule(`module-${index}`, `file-${index}`, `src/m${index}.ts`),
    );
    const imports = modules
      .slice(0, -1)
      .map(({ fileId }, index) => createImport(fileId, `./m${index + 1}`));
    const builder = new ArchitectureGraphBuilder();
    const chain = builder.build(createModel(modules, imports));
    expect(chain.statistics.maxDepth).toBe(length - 1);
    expect(chain.maxDepthPath).toHaveLength(length);
    expect(chain.cycles).toEqual([]);

    const ring = builder.build(
      createModel(modules, [...imports, createImport(`file-${length - 1}`, "./m0")]),
    );
    expect(ring.cycles.map(({ length }) => length)).toEqual([length]);
    expect(ring.statistics.maxDepth).toBe(0);
  });

  it("computes depth between strongly connected groups regardless of node ID order", () => {
    const imports = [
      createImport("file-a", "./b"),
      createImport("file-a", "./c"),
      createImport("file-b", "./a"),
      createImport("file-c", "./d"),
      createImport("file-d", "./c"),
      createImport("file-d", "./e"),
    ];
    const builder = new ArchitectureGraphBuilder();
    for (const ids of [
      ["0", "1", "2", "3", "4"],
      ["4", "3", "2", "1", "0"],
    ]) {
      const modules = ["a", "b", "c", "d", "e"].map((name, index) =>
        createModule(ids[index] ?? name, `file-${name}`, `src/${name}.ts`),
      );
      const graph = builder.build(createModel(modules, imports));
      expect(graph.cycles).toHaveLength(2);
      expect(graph.statistics.maxDepth).toBe(2);
      const labels = new Map(graph.nodes.map(({ id, path }) => [id, path]));
      expect(graph.maxDepthPath?.map((group) => group.map((id) => labels.get(id)).sort())).toEqual([
        ["src/a.ts", "src/b.ts"],
        ["src/c.ts", "src/d.ts"],
        ["src/e.ts"],
      ]);
    }
  });

  it("marks unresolved dynamic local paths as broken and retains external dynamic imports", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-dynamic-graph-"));
    try {
      await writeFile(
        join(directory, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { paths: { "~local/*": ["./src/*"], "*": ["./vendor/*"] } },
        }),
      );
      const graph = new ArchitectureGraphBuilder().build(
        createModel(
          [createModule("app", "file-app", "src/app.ts")],
          [
            createImport("file-app", "./missing", true),
            createImport("file-app", "@/missing", true),
            createImport("file-app", "~local/missing", true),
            createImport("file-app", "react", true),
          ],
        ),
        directory,
      );

      const missing = graph.nodes.filter(({ type }) => type === "missing");
      expect(missing.map(({ path }) => path).sort()).toEqual([
        "./missing",
        "@/missing",
        "~local/missing",
      ]);
      expect(
        graph.edges.filter((edge) => edge.isBroken && edge.isDynamic && !edge.isExternal),
      ).toHaveLength(3);
      expect(
        graph.edges.filter((edge) => edge.isDynamic && edge.isExternal && !edge.isBroken),
      ).toHaveLength(1);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("keeps bare package imports external when their names match local modules", () => {
    const graph = new ArchitectureGraphBuilder().build(
      createModel(
        [createModule("sonner-module", "file-sonner", "src/components/ui/sonner.tsx")],
        [createImport("file-sonner", "sonner")],
      ),
    );

    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        source: "sonner-module",
        isExternal: true,
      }),
    );
    expect(graph.edges.some((edge) => edge.source === edge.target)).toBe(false);
    expect(graph.cycles).toEqual([]);
  });

  it("follows barrel re-exports so a consumed barrel keeps its modules connected", () => {
    const graph = new ArchitectureGraphBuilder().build(
      createModel(
        [
          createModule("app", "file-app", "src/app.ts"),
          createModule("barrel", "file-barrel", "src/constants/index.ts"),
          createModule("constant", "file-constant", "src/constants/community.ts"),
        ],
        [createImport("file-app", "./constants")],
        [createReExport("file-barrel", "./community")],
      ),
    );

    expect(graph.edges).toContainEqual(
      expect.objectContaining({ source: "barrel", target: "constant" }),
    );
    expect(graph.orphans).not.toContain("constant");
  });

  it("resolves JavaScript import and re-export specifiers to their TypeScript sources", () => {
    const model = createModel(
      [
        createModule("app", "app-file", "src/app.ts"),
        createModule("js", "js-file", "src/js.tsx"),
        createModule("esm", "esm-file", "src/esm.mts"),
        createModule("cjs", "cjs-file", "src/cjs.cts"),
      ],
      [createImport("app-file", "./js.js"), createImport("app-file", "./esm.mjs")],
      [createReExport("app-file", "./cjs.cjs")],
    );

    const graph = new ArchitectureGraphBuilder().build(model);
    expect(graph.edges.map((edge) => edge.target).sort()).toEqual(["cjs", "esm", "js"]);
    expect(graph.edges.every((edge) => !edge.isBroken && !edge.isExternal)).toBe(true);
  });

  it.each(["mts", "cts"])("resolves .%s files and indexes without extensions", (extension) => {
    const model = createModel(
      [
        createModule("app", "app-file", "src/app.ts"),
        createModule("service", "service-file", `src/service.${extension}`),
        createModule("utils", "utils-file", `src/utils/index.${extension}`),
      ],
      [createImport("app-file", "./service"), createImport("app-file", "./utils")],
    );

    const graph = new ArchitectureGraphBuilder().build(model);
    expect(graph.edges.map((edge) => edge.target).sort()).toEqual(["service", "utils"]);
    expect(graph.edges.every((edge) => !edge.isBroken && !edge.isExternal)).toBe(true);
  });

  it("resolves path aliases from the project's inherited TypeScript configuration", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-graph-"));
    try {
      await writeFile(
        join(directory, "tsconfig.json"),
        JSON.stringify({ extends: "./tsconfig.base.json" }),
      );
      await writeFile(
        join(directory, "tsconfig.base.json"),
        JSON.stringify({
          compilerOptions: {
            module: "NodeNext",
            paths: { "~internal/*": ["./src/*"] },
          },
        }),
      );
      await writeFile(join(directory, "package.json"), JSON.stringify({ type: "module" }));
      const model = createModel(
        [
          createModule("app", "app-file", "src/app.ts"),
          createModule("service", "service-file", "src/service.ts"),
        ],
        [createImport("app-file", "~internal/service.js")],
      );

      const graph = new ArchitectureGraphBuilder().build(model, directory);
      expect(graph.edges).toEqual([
        expect.objectContaining({
          source: "app",
          target: "service",
          isBroken: false,
          isExternal: false,
        }),
      ]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("resolves the conventional Next.js @/ alias to source modules", () => {
    const graph = new ArchitectureGraphBuilder().build(
      createModel(
        [
          createModule("app", "file-app", "src/app/page.tsx"),
          createModule("constant", "file-constant", "src/common/constants/community.ts"),
        ],
        [createImport("file-app", "@/common/constants/community")],
      ),
    );

    expect(graph.edges).toContainEqual(
      expect.objectContaining({ source: "app", target: "constant", isExternal: false }),
    );
    expect(graph.orphans).not.toContain("constant");
  });

  it("resolves matching aliases using each importing package's closest config", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-workspace-graph-"));
    try {
      const web = join(directory, "apps", "web");
      const admin = join(directory, "apps", "admin");
      await mkdir(web, { recursive: true });
      await mkdir(admin, { recursive: true });
      await writeFile(
        join(directory, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { paths: { "@/*": ["./root/*"] } } }),
      );
      await writeFile(
        join(web, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
      );
      await writeFile(
        join(admin, "jsconfig.json"),
        JSON.stringify({ compilerOptions: { paths: { "@/*": ["./lib/*"] } } }),
      );
      const graph = new ArchitectureGraphBuilder().build(
        createModel(
          [
            createModule("web", "web-file", "apps/web/src/ui/page.ts"),
            createModule("web-db", "web-db-file", "apps/web/src/db.ts"),
            createModule("admin", "admin-file", "apps/admin/src/ui/page.js"),
            createModule("admin-db", "admin-db-file", "apps/admin/lib/db.js"),
            createModule("root-db", "root-db-file", "root/db.ts"),
          ],
          [createImport("web-file", "@/db"), createImport("admin-file", "@/db")],
        ),
        directory,
      );
      expect(graph.edges).toHaveLength(2);
      expect(graph.edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: "web", target: "web-db", isExternal: false }),
          expect.objectContaining({ source: "admin", target: "admin-db", isExternal: false }),
        ]),
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("keeps conventional aliases inside the package even when a target exists elsewhere", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arcovia-workspace-fallback-"));
    try {
      for (const name of ["web", "admin"]) {
        const packageRoot = join(directory, "apps", name);
        await mkdir(packageRoot, { recursive: true });
        await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name }));
      }
      const graph = new ArchitectureGraphBuilder().build(
        createModel(
          [
            createModule("web", "web-file", "apps/web/src/ui/page.ts"),
            createModule("web-db", "web-db-file", "apps/web/src/db.ts"),
            createModule("admin", "admin-file", "apps/admin/src/ui/page.ts"),
          ],
          [
            createImport("web-file", "@/db"),
            createImport("admin-file", "@/db"),
            createImport("admin-file", "@/../../web/src/db"),
          ],
        ),
        directory,
      );
      expect(graph.edges).toHaveLength(3);
      expect(graph.edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: "web", target: "web-db", isExternal: false }),
          expect.objectContaining({ source: "admin", isExternal: true }),
        ]),
      );
      expect(graph.edges.some((edge) => edge.source === "admin" && edge.target === "web-db")).toBe(
        false,
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("provides adjacency-list traversal for dependencies, dependents, and paths", () => {
    const model = createModel(
      [
        createModule("module-a", "file-a", "src/a.ts"),
        createModule("module-b", "file-b", "src/b.ts"),
        createModule("module-c", "file-c", "src/c.ts"),
      ],
      [createImport("file-a", "./b"), createImport("file-b", "./c")],
    );
    const graph = new ArchitectureGraphBuilder().build(model);
    const traversal = new GraphTraversal(graph);

    expect(traversal.getChildren("module-a").map((node) => node.id)).toEqual(["module-b"]);
    expect(traversal.findDependencies("module-a").map((node) => node.id)).toEqual([
      "module-b",
      "module-c",
    ]);
    expect(traversal.findDependents("module-c").map((node) => node.id)).toEqual([
      "module-a",
      "module-b",
    ]);
    expect(traversal.findPath("module-a", "module-c")?.map((node) => node.id)).toEqual([
      "module-a",
      "module-b",
      "module-c",
    ]);
  });
});
