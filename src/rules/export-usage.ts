import type { Module } from "../domain/index.js";
import { createLocalModuleResolver } from "../graph/module-resolver.js";
import type { RuleContext } from "./rule.js";

/** Tracks imports by their resolved source file and original exported name. */
export function collectUsedExports(context: RuleContext): ReadonlyMap<string, ReadonlySet<string>> {
  const { model, project } = context;
  const resolve = createLocalModuleResolver(model.modules, project.root);
  const modules = new Map(model.modules.map((module) => [module.fileId, module]));
  const explicitExports = new Map<string, Set<string>>();
  const starTargets = new Map<string, Module[]>();
  const pending: { readonly target: Module; readonly name: string }[] = [];
  const used = new Map<string, Set<string>>();

  const resolveFrom = (fileId: string, source: string, dynamic = false): Module | undefined => {
    const module = modules.get(fileId);
    if (module === undefined) return undefined;
    const target = resolve(source, module.path, dynamic);
    return target?.fileId === fileId ? undefined : target;
  };

  for (const entry of model.exports) {
    if (entry.name !== "*") {
      const names = explicitExports.get(entry.fileId) ?? new Set<string>();
      names.add(entry.isDefault ? "default" : entry.name.replace(/^\* as /u, ""));
      explicitExports.set(entry.fileId, names);
    }
    if (entry.source === undefined) continue;
    const target = resolveFrom(entry.fileId, entry.source);
    if (target === undefined) continue;
    if (entry.name === "*") {
      const targets = starTargets.get(entry.fileId) ?? [];
      targets.push(target);
      starTargets.set(entry.fileId, targets);
    } else {
      const name = entry.importedName ?? (entry.name.startsWith("* as ") ? "*" : entry.name);
      pending.push({ target, name });
    }
  }

  for (const entry of model.imports) {
    const target = resolveFrom(entry.fileId, entry.source, entry.isDynamic);
    if (target === undefined) continue;
    const names = entry.isDynamic
      ? ["*"]
      : (entry.importedNames ??
        entry.specifiers.map((name) => (name.startsWith("* as ") ? "*" : name)));
    for (const name of names) pending.push({ target, name });
  }

  for (const { target, name } of pending) {
    const names = used.get(target.fileId) ?? new Set<string>();
    if (names.has(name)) continue;
    names.add(name);
    used.set(target.fileId, names);
    if (name === "*") {
      for (const exported of namespaceNames(target, explicitExports, starTargets)) {
        pending.push({ target, name: exported });
      }
    } else if (name !== "default" && !explicitExports.get(target.fileId)?.has(name)) {
      for (const forwarded of starTargets.get(target.fileId) ?? []) {
        pending.push({ target: forwarded, name });
      }
    }
  }
  return used;
}

function namespaceNames(
  target: Module,
  explicitExports: ReadonlyMap<string, ReadonlySet<string>>,
  starTargets: ReadonlyMap<string, readonly Module[]>,
): ReadonlySet<string> {
  const names = new Set<string>();
  const seen = new Set([target.fileId]);
  const modules = [target];
  for (const module of modules) {
    for (const name of explicitExports.get(module.fileId) ?? []) {
      if (name !== "default") names.add(name);
    }
    for (const forwarded of starTargets.get(module.fileId) ?? []) {
      if (!seen.has(forwarded.fileId)) {
        seen.add(forwarded.fileId);
        modules.push(forwarded);
      }
    }
  }
  return names;
}
