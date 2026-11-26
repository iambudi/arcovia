import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import * as ts from "typescript";

import type { Module } from "../domain/index.js";

interface ResolutionContext {
  readonly cache: ts.ModuleResolutionCache;
  readonly options: ts.CompilerOptions;
  readonly packageRoot: string;
}

export interface DependencyResolution {
  readonly isLocal: boolean;
  readonly module?: Module;
}

export type DependencyResolver = (
  source: string,
  sourcePath: string,
  isDynamic?: boolean,
  isRequire?: boolean,
) => DependencyResolution;

/** Resolves Arcovia's supported project-local import spellings to a parsed module. */
export function resolveLocalModule(
  source: string,
  sourcePath: string,
  modules: readonly Module[],
): Module | undefined {
  return createLocalModuleResolver(modules)(source, sourcePath);
}

export function createLocalModuleResolver(
  modules: readonly Module[],
  projectRoot?: string,
): (source: string, sourcePath: string, isDynamic?: boolean) => Module | undefined {
  const resolveDependency = createDependencyResolver(modules, projectRoot);
  return (source, sourcePath, isDynamic) => resolveDependency(source, sourcePath, isDynamic).module;
}

/** Resolves a dependency and identifies when an unresolved specifier belongs to the project. */
export function createDependencyResolver(
  modules: readonly Module[],
  projectRoot?: string,
): DependencyResolver {
  const root = resolve(projectRoot ?? ".");
  const canonical = (path: string) =>
    ts.sys.useCaseSensitiveFileNames ? path : path.toLowerCase();
  const absolute = (path: string) => resolve(root, path).replaceAll("\\", "/");
  const key = (path: string) => canonical(absolute(path));
  const moduleByPath = new Map(modules.map((module) => [key(module.path), module]));
  const host: ts.ModuleResolutionHost = {
    fileExists: (path) =>
      moduleByPath.has(key(path)) || (projectRoot !== undefined && ts.sys.fileExists(path)),
    readFile: (path) => (projectRoot === undefined ? undefined : ts.sys.readFile(path)),
  };
  const defaultOptions = { moduleResolution: ts.ModuleResolutionKind.Bundler };
  const defaultContext: ResolutionContext = {
    cache: ts.createModuleResolutionCache(root, canonical, defaultOptions),
    options: defaultOptions,
    packageRoot: root,
  };
  const contexts = new Map<string, ResolutionContext>();
  const resolutions = new Map<string, DependencyResolution>();

  function contextFor(directory: string): ResolutionContext {
    if (projectRoot === undefined) return defaultContext;
    const pathFromRoot = relative(root, directory);
    if (isAbsolute(pathFromRoot) || pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`)) {
      return defaultContext;
    }
    const directoryKey = key(directory);
    const cached = contexts.get(directoryKey);
    if (cached !== undefined) return cached;

    const parent = pathFromRoot === "" ? defaultContext : contextFor(dirname(directory));
    const options = loadResolutionOptions(directory);
    const packageRoot = ts.sys.fileExists(join(directory, "package.json"))
      ? directory
      : parent.packageRoot;
    const context =
      options === undefined
        ? { ...parent, packageRoot }
        : {
            cache: ts.createModuleResolutionCache(directory, canonical, options),
            options,
            packageRoot,
          };
    contexts.set(directoryKey, context);
    return context;
  }

  function resolveDependency(
    source: string,
    containingFile: string,
    explicitMode: ts.ResolutionMode,
  ): DependencyResolution {
    const { cache, options, packageRoot } = contextFor(dirname(containingFile));
    const mode =
      explicitMode ??
      ts.getImpliedNodeFormatForFile(
        containingFile,
        cache.getPackageJsonInfoCache(),
        host,
        options,
      );
    const resolved = ts.resolveModuleName(
      source,
      containingFile,
      options,
      host,
      cache,
      undefined,
      mode,
    ).resolvedModule;
    if (resolved !== undefined) {
      if (resolved.isExternalLibraryImport) return { isLocal: false };
      const module = moduleByPath.get(key(resolved.resolvedFileName));
      return module === undefined ? { isLocal: true } : { isLocal: true, module };
    }
    if (source.startsWith(".") && extname(source) === "") {
      // Keep resolving local .mts and .cts files when TypeScript omits them.
      const target = resolve(dirname(containingFile), source);
      const module =
        moduleByPath.get(key(`${target}.mts`)) ??
        moduleByPath.get(key(`${target}.cts`)) ??
        moduleByPath.get(key(join(target, "index.mts"))) ??
        moduleByPath.get(key(join(target, "index.cts")));
      return module === undefined ? { isLocal: true } : { isLocal: true, module };
    }
    const conventional = source.startsWith("@/");
    const isLocal =
      source.startsWith(".") || conventional || hasPathMapping(source, options.paths, false);
    if (!conventional || hasPathMapping(source, options.paths)) return { isLocal };

    // The conventional alias is local to the importing package.
    const aliasPath = source.slice(2);
    if (aliasPath.split(/[\\/]/u).includes("..")) return { isLocal };
    const fromParts = relative(root, dirname(containingFile)).split(sep);
    const sourceDirectory = projectRoot === undefined ? fromParts.indexOf("src") : -1;
    const aliasRoot =
      sourceDirectory < 0 ? packageRoot : join(root, ...fromParts.slice(0, sourceDirectory));
    const alias = key(join(aliasRoot, "src", aliasPath));
    const matches = modules.filter(
      (module) => key(module.path.replace(/\.(?:[cm]?[jt]sx?)$/u, "")) === alias,
    );
    const module = matches.length === 1 ? matches[0] : undefined;
    return module === undefined ? { isLocal } : { isLocal, module };
  }

  return (source, sourcePath, isDynamic = false, isRequire = false) => {
    const containingFile = absolute(sourcePath);
    const explicitMode = isRequire
      ? ts.ModuleKind.CommonJS
      : isDynamic
        ? ts.ModuleKind.ESNext
        : undefined;
    const request = JSON.stringify([canonical(containingFile), source, explicitMode]);
    const existing = resolutions.get(request);
    if (existing !== undefined) return existing;
    const resolution = resolveDependency(source, containingFile, explicitMode);
    resolutions.set(request, resolution);
    return resolution;
  };
}

function loadResolutionOptions(directory: string): ts.CompilerOptions | undefined {
  const configPath = ["tsconfig.json", "jsconfig.json"]
    .map((name) => join(directory, name))
    .find(ts.sys.fileExists);
  if (configPath === undefined) return undefined;
  return ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => undefined,
      readDirectory: () => [],
    },
  )?.options;
}

function hasPathMapping(
  source: string,
  paths: ts.CompilerOptions["paths"],
  includeCatchAll = true,
): boolean {
  return Object.keys(paths ?? {}).some((pattern) => {
    if (!includeCatchAll && pattern === "*") return false;
    const wildcard = pattern.indexOf("*");
    return wildcard < 0
      ? pattern === source
      : source.startsWith(pattern.slice(0, wildcard)) &&
          source.endsWith(pattern.slice(wildcard + 1));
  });
}
