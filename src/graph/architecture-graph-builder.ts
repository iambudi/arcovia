import { createHash } from "node:crypto";
import { posix } from "node:path";

import {
  type ArchitectureGraph,
  EdgeType,
  type GraphCycle,
  type GraphEdge,
  type GraphNode,
  type GraphStatistics,
  type ImportStatement,
  type Module,
  NodeType,
  type ProjectModel,
} from "../domain/index.js";

import { GraphValidationError } from "./graph-validation-error.js";
import {
  createDependencyResolver,
  type DependencyResolution,
  type DependencyResolver,
} from "./module-resolver.js";

/** Builds the serializable import layer of Arcovia's architecture graph. */
export class ArchitectureGraphBuilder {
  /** Builds and validates a graph from a parsed project model. */
  public build(
    model: ProjectModel,
    projectRoot?: string,
    resolveDependency = createDependencyResolver(model.modules, projectRoot),
  ): ArchitectureGraph {
    const moduleByFileId = new Map(model.modules.map((module) => [module.fileId, module]));
    const nodes = new Map(model.modules.map((module) => [module.id, createModuleNode(module)]));
    const { edges, eagerEdgeIds, runtimeEdgeIds } = buildEdges(
      [...model.imports, ...reExportDependencies(model)],
      moduleByFileId,
      resolveDependency,
      nodes,
    );
    const immutableNodes = [...nodes.values()].sort(sortById);
    const immutableEdges = [...edges.values()].sort(sortById);
    validateGraph(immutableNodes, immutableEdges);
    const adjacency = createAdjacency(immutableNodes, immutableEdges);
    const allEdgesEager = eagerEdgeIds.size === immutableEdges.length;
    const walk = traceDependencies(adjacency, allEdgesEager);
    const structure = findComponents(adjacency, walk.finished);
    const { maxDepth, maxDepthPath } = calculateDepthAndPath(adjacency, structure);
    const eagerCycles = allEdgesEager
      ? walk.cycles
      : traceDependencies(
          createAdjacency(
            immutableNodes,
            immutableEdges.filter((edge) => eagerEdgeIds.has(edge.id)),
          ),
        ).cycles;
    let cycles = eagerCycles;
    if (eagerEdgeIds.size < runtimeEdgeIds.size) {
      const runtimeEdges = immutableEdges.filter((edge) => runtimeEdgeIds.has(edge.id));
      const allEdgesRuntime = runtimeEdges.length === immutableEdges.length;
      const runtime = allEdgesRuntime ? adjacency : createAdjacency(immutableNodes, runtimeEdges);
      const components = allEdgesRuntime
        ? structure
        : findComponents(runtime, traceDependencies(runtime, false).finished);
      cycles = [
        ...eagerCycles,
        ...findLazyCycles(runtime, runtimeEdges, eagerEdgeIds, components.componentByNode),
      ].sort(sortById);
    }
    const orphans = immutableNodes
      .filter(
        (node) =>
          (adjacency.children.get(node.id)?.size ?? 0) === 0 &&
          (adjacency.parents.get(node.id)?.size ?? 0) === 0,
      )
      .map((node) => node.id);

    return {
      cycles,
      edges: immutableEdges,
      maxDepthPath,
      nodes: immutableNodes,
      orphans,
      statistics: createStatistics(
        immutableNodes,
        immutableEdges,
        cycles,
        orphans,
        adjacency,
        maxDepth,
      ),
    };
  }
}

interface Adjacency {
  readonly children: ReadonlyMap<string, ReadonlySet<string>>;
  readonly parents: ReadonlyMap<string, ReadonlySet<string>>;
}

interface ResolvedTarget {
  readonly id: string;
  readonly isBroken: boolean;
  readonly isExternal: boolean;
  readonly node: GraphNode;
}

function buildEdges(
  imports: readonly ImportStatement[],
  moduleByFileId: ReadonlyMap<string, Module>,
  resolveModule: DependencyResolver,
  nodes: Map<string, GraphNode>,
): {
  readonly edges: Map<string, GraphEdge>;
  readonly eagerEdgeIds: ReadonlySet<string>;
  readonly runtimeEdgeIds: ReadonlySet<string>;
} {
  const edges = new Map<string, GraphEdge>();
  const eagerEdgeIds = new Set<string>();
  const runtimeEdgeIds = new Set<string>();
  for (const statement of imports) {
    const source = moduleByFileId.get(statement.fileId);
    if (source === undefined) continue;
    const target = resolveTarget(
      statement,
      source.path,
      resolveModule(statement.source, source.path, statement.isDynamic, statement.isRequire),
    );
    if (!nodes.has(target.id)) nodes.set(target.id, target.node);
    const edgeKey = `${source.id}:${target.id}`;
    const existing = edges.get(edgeKey);
    const id = existing?.id ?? createId(`edge:${edgeKey}`);
    if (!statement.isTypeOnly) {
      runtimeEdgeIds.add(id);
      if (!statement.isDynamic || statement.isTopLevelAwaited) eagerEdgeIds.add(id);
    }
    edges.set(edgeKey, {
      id,
      isBroken: target.isBroken,
      isDynamic: existing?.isDynamic === true || statement.isDynamic,
      isExternal: target.isExternal,
      source: source.id,
      target: target.id,
      type: EdgeType.Import,
    });
  }
  return { edges, eagerEdgeIds, runtimeEdgeIds };
}

function reExportDependencies(model: ProjectModel): readonly ImportStatement[] {
  return (model.reExports ?? model.exports).flatMap((entry) =>
    entry.source === undefined
      ? []
      : [
          {
            fileId: entry.fileId,
            isDynamic: false,
            isTypeOnly: entry.isTypeOnly,
            line: entry.line,
            source: entry.source,
            specifiers: [],
            type: entry.source.startsWith(".") ? "relative" : "package",
          },
        ],
  );
}

function resolveTarget(
  statement: ImportStatement,
  sourcePath: string,
  resolution: DependencyResolution,
): ResolvedTarget {
  const resolvedModule = resolution.module;
  if (resolvedModule !== undefined) {
    return {
      id: resolvedModule.id,
      isBroken: false,
      isExternal: false,
      node: createModuleNode(resolvedModule),
    };
  }
  if (statement.type === "relative" || (statement.isDynamic && resolution.isLocal)) {
    const id = createId(`missing:${sourcePath}:${statement.source}`);
    return {
      id,
      isBroken: true,
      isExternal: false,
      node: {
        id,
        label: statement.source,
        metadata: { missing: true },
        path: statement.source,
        type: NodeType.Missing,
      },
    };
  }
  const id = createId(`package:${statement.source}`);
  return {
    id,
    isBroken: false,
    isExternal: true,
    node: {
      id,
      label: statement.source,
      metadata: {},
      path: statement.source,
      type: NodeType.Package,
    },
  };
}

function createModuleNode(module: Module): GraphNode {
  return {
    id: module.id,
    label: posix.basename(module.path),
    metadata: {
      fileId: module.fileId,
      functionCount: module.functionCount,
      lineCount: module.lineCount,
    },
    path: module.path,
    type: NodeType.Module,
  };
}

function createAdjacency(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Adjacency {
  const children = new Map(nodes.map((node) => [node.id, new Set<string>()]));
  const parents = new Map(nodes.map((node) => [node.id, new Set<string>()]));
  for (const edge of edges) {
    children.get(edge.source)?.add(edge.target);
    parents.get(edge.target)?.add(edge.source);
  }
  return { children, parents };
}

function traceDependencies(
  adjacency: Adjacency,
  collectCycles = true,
): {
  readonly cycles: readonly GraphCycle[];
  readonly finished: readonly string[];
} {
  const visited = new Set<string>();
  const active = new Map<string, number>();
  const finished: string[] = [];
  const cycles = new Map<string, GraphCycle>();
  const stack: { node: string; children: Iterator<string, undefined> }[] = [];
  const enter = (node: string): void => {
    visited.add(node);
    active.set(node, stack.length);
    stack.push({ node, children: (adjacency.children.get(node) ?? new Set<string>()).values() });
  };
  for (const root of adjacency.children.keys()) {
    if (visited.has(root)) continue;
    enter(root);
    for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
      const next = frame.children.next();
      if (next.done) {
        finished.push(frame.node);
        active.delete(frame.node);
        stack.pop();
        continue;
      }
      const child = next.value;
      // A self import stays visible as an edge without becoming a multi-module cycle.
      if (child === frame.node) continue;
      const index = active.get(child);
      if (index !== undefined) {
        if (collectCycles) {
          const nodes = canonicalizeCycle(stack.slice(index).map(({ node }) => node));
          const id = createId(`cycle:${nodes.join(":")}`);
          cycles.set(id, { id, length: nodes.length, nodes });
        }
      } else if (!visited.has(child)) {
        enter(child);
      }
    }
  }
  return { cycles: [...cycles.values()].sort(sortById), finished };
}

function canonicalizeCycle(nodes: readonly string[]): readonly string[] {
  let first = 0;
  for (const [index, node] of nodes.entries()) {
    if (node.localeCompare(nodes[first] ?? "") < 0) first = index;
  }
  return [...nodes.slice(first), ...nodes.slice(0, first)];
}

function createStatistics(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  cycles: readonly GraphCycle[],
  orphans: readonly string[],
  adjacency: Adjacency,
  maxDepth: number,
): GraphStatistics {
  const nodeCount = nodes.length;
  return {
    averageFanIn: nodeCount === 0 ? 0 : edges.length / nodeCount,
    averageFanOut: nodeCount === 0 ? 0 : edges.length / nodeCount,
    connectedComponents: countConnectedComponents(adjacency),
    cycles: cycles.length,
    edges: edges.length,
    maxDepth,
    nodes: nodeCount,
    orphans: orphans.length,
  };
}

function countConnectedComponents(adjacency: Adjacency): number {
  const visited = new Set<string>();
  let components = 0;
  for (const node of adjacency.children.keys()) {
    if (visited.has(node)) continue;
    components += 1;
    const queue = [node];
    visited.add(node);
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) continue;
      const neighbours = [
        ...(adjacency.children.get(current) ?? []),
        ...(adjacency.parents.get(current) ?? []),
      ];
      for (const neighbour of neighbours) {
        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          queue.push(neighbour);
        }
      }
    }
  }
  return components;
}

interface Components {
  readonly componentByNode: ReadonlyMap<string, number>;
  readonly components: readonly (readonly string[])[];
}

function findComponents(adjacency: Adjacency, finished: readonly string[]): Components {
  const componentByNode = new Map<string, number>();
  const components: string[][] = [];
  // A reverse walk in decreasing finish order groups mutually reachable nodes
  // and orders those groups from importers to their dependencies.
  for (const root of [...finished].reverse()) {
    if (componentByNode.has(root)) continue;
    const component = components.length;
    const members = [root];
    componentByNode.set(root, component);
    for (const node of members) {
      for (const parent of adjacency.parents.get(node) ?? []) {
        if (!componentByNode.has(parent)) {
          componentByNode.set(parent, component);
          members.push(parent);
        }
      }
    }
    components.push(members);
  }
  return { componentByNode, components };
}

function calculateDepthAndPath(
  adjacency: Adjacency,
  { componentByNode, components }: Components,
): { readonly maxDepth: number; readonly maxDepthPath: readonly (readonly string[])[] } {
  // Count edges between groups. Within a cycle there is no finite chain length.
  const depths = new Map<number, number>();
  const nextGroups = new Map<number, number>();
  let maxDepth = 0;
  let start: number | undefined;
  for (const [component, members] of [...components.entries()].reverse()) {
    let depth = 0;
    for (const node of members) {
      for (const child of adjacency.children.get(node) ?? []) {
        const target = componentByNode.get(child);
        if (target !== undefined && target !== component) {
          const candidate = 1 + (depths.get(target) ?? 0);
          if (candidate > depth) {
            depth = candidate;
            nextGroups.set(component, target);
          }
        }
      }
    }
    depths.set(component, depth);
    if (depth > maxDepth) {
      maxDepth = depth;
      start = component;
    }
  }
  const maxDepthPath: (readonly string[])[] = [];
  for (let current = start; current !== undefined; current = nextGroups.get(current)) {
    const members = components[current];
    if (members !== undefined) maxDepthPath.push(members);
  }
  return { maxDepth, maxDepthPath };
}

function findLazyCycles(
  adjacency: Adjacency,
  runtimeEdges: readonly GraphEdge[],
  eagerEdgeIds: ReadonlySet<string>,
  componentByNode: ReadonlyMap<string, number>,
): readonly GraphCycle[] {
  const cycles = new Map<number, GraphCycle>();
  for (const { id, source, target } of runtimeEdges) {
    if (source === target || eagerEdgeIds.has(id)) continue;
    const component = componentByNode.get(source);
    if (
      component === undefined ||
      component !== componentByNode.get(target) ||
      cycles.has(component)
    ) {
      continue;
    }
    // Find one path back from a deferred edge per mutually reachable group.
    const predecessor = new Map<string, string>();
    const queue = [target];
    predecessor.set(target, target);
    for (const node of queue) {
      if (node === source) break;
      for (const child of adjacency.children.get(node) ?? []) {
        if (componentByNode.get(child) === component && !predecessor.has(child)) {
          predecessor.set(child, node);
          queue.push(child);
        }
      }
    }
    const path = [source];
    for (let node = predecessor.get(source); node !== undefined; node = predecessor.get(node)) {
      path.push(node);
      if (node === target) break;
    }
    const nodes = canonicalizeCycle(path.reverse());
    cycles.set(component, {
      id: createId(`cycle:${nodes.join(":")}`),
      isLazy: true,
      length: nodes.length,
      nodes,
    });
  }
  return [...cycles.values()];
}

function validateGraph(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): void {
  const nodeIds = new Set(nodes.map((node) => node.id));
  if (nodeIds.size !== nodes.length)
    throw new GraphValidationError("Graph contains duplicate node IDs.");
  const edgeIds = new Set<string>();
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) throw new GraphValidationError("Graph contains duplicate edge IDs.");
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target))
      throw new GraphValidationError("Graph contains a broken edge reference.");
    edgeIds.add(edge.id);
  }
}

function createId(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sortById<T extends { readonly id: string }>(left: T, right: T): number {
  return left.id.localeCompare(right.id);
}
