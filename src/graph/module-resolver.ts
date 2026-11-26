import { dirname, extname, join, resolve } from "node:path";
import * as ts from "typescript";

import type { Module } from "../domain/index.js";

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
  const root = resolve(projectRoot ?? ".");
  const canonical = (path: string) =>
    ts.sys.useCaseSensitiveFileNames ? path : path.toLowerCase();
  const absolute = (path: string) => resolve(root, path).replaceAll("\\", "/");
  const key = (path: string) => canonical(absolute(path));
  const moduleByPath = new Map(modules.map((module) => [key(module.path), module]));
  const options = loadResolutionOptions(projectRoot === undefined ? undefined : root);
  const host: ts.ModuleResolutionHost = {
    fileExists: (path) =>
      moduleByPath.has(key(path)) || (projectRoot !== undefined && ts.sys.fileExists(path)),
    readFile: (path) => (projectRoot === undefined ? undefined : ts.sys.readFile(path)),
  };
  const cache = ts.createModuleResolutionCache(root, canonical, options);

  return (source, sourcePath, isDynamic = false) => {
    const containingFile = absolute(sourcePath);
    const mode = isDynamic
      ? ts.ModuleKind.ESNext
      : ts.getImpliedNodeFormatForFile(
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
      return resolved.isExternalLibraryImport
        ? undefined
        : moduleByPath.get(key(resolved.resolvedFileName));
    }
    if (source.startsWith(".") && extname(source) === "") {
      // TypeScript does not try .mts for extensionless imports. Arcovia has
      // historically recognized those project-local dependencies.
      const target = resolve(dirname(containingFile), source);
      return (
        moduleByPath.get(key(`${target}.mts`)) ?? moduleByPath.get(key(join(target, "index.mts")))
      );
    }
    if (!source.startsWith("@/") || hasPathMapping(source, options.paths)) return undefined;

    // Preserve Arcovia's conventional @/ alias for projects without a matching path mapping.
    const alias = `src/${source.slice(2)}`;
    const matches = modules.filter((module) => {
      const path = module.path.replace(/\.(?:[cm]?[jt]sx?)$/u, "");
      return path === alias || path.endsWith(`/${alias}`);
    });
    return matches.length === 1 ? matches[0] : undefined;
  };
}

function loadResolutionOptions(root: string | undefined): ts.CompilerOptions {
  if (root !== undefined) {
    const configPath = ["tsconfig.json", "jsconfig.json"]
      .map((name) => join(root, name))
      .find(ts.sys.fileExists);
    if (configPath !== undefined) {
      const config = ts.getParsedCommandLineOfConfigFile(
        configPath,
        {},
        {
          ...ts.sys,
          onUnRecoverableConfigFileDiagnostic: () => undefined,
          readDirectory: () => [],
        },
      );
      if (config !== undefined) return config.options;
    }
  }
  return { moduleResolution: ts.ModuleResolutionKind.Bundler };
}

function hasPathMapping(source: string, paths: ts.CompilerOptions["paths"]): boolean {
  return Object.keys(paths ?? {}).some((pattern) => {
    const wildcard = pattern.indexOf("*");
    return wildcard < 0
      ? pattern === source
      : source.startsWith(pattern.slice(0, wildcard)) &&
          source.endsWith(pattern.slice(wildcard + 1));
  });
}
