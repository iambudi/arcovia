import * as ts from "typescript";

import type { ImportStatement, ReExportStatement } from "../domain/index.js";

export function createImportStatement(
  node: ts.ImportDeclaration,
  sourceFile: ts.SourceFile,
  fileId: string,
  verbatimModuleSyntax: boolean,
): ImportStatement {
  const source = ts.isStringLiteral(node.moduleSpecifier)
    ? node.moduleSpecifier.text
    : node.moduleSpecifier.getText(sourceFile);
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return {
    column: position.character + 1,
    fileId,
    importedNames: getImportedNames(node.importClause),
    isDynamic: false,
    isTypeOnly: isTypeOnlyImport(node.importClause, verbatimModuleSyntax),
    line: position.line + 1,
    source,
    specifiers: getImportSpecifiers(node.importClause),
    type: dependencyType(source),
  };
}

function isTypeOnlyImport(
  clause: ts.ImportClause | undefined,
  verbatimModuleSyntax: boolean,
): boolean {
  if (clause === undefined) return false;
  if (clause.isTypeOnly) return true;
  // Verbatim emit retains an empty import for an inline type-only list.
  const bindings = clause.namedBindings;
  return (
    !verbatimModuleSyntax &&
    clause.name === undefined &&
    bindings !== undefined &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((specifier) => specifier.isTypeOnly)
  );
}

export function createRequireImportStatement(
  node: ts.CallExpression,
  sourceFile: ts.SourceFile,
  fileId: string,
  checker: ts.TypeChecker,
): ImportStatement | undefined {
  const callee = node.expression;
  const argument = node.arguments[0];
  if (
    !ts.isIdentifier(callee) ||
    callee.text !== "require" ||
    node.arguments.length !== 1 ||
    argument === undefined ||
    !ts.isStringLiteralLike(argument)
  ) {
    return undefined;
  }
  const declarations = checker.getSymbolAtLocation(callee)?.declarations ?? [];
  // Node supplies require even when the project lacks Node's ambient types.
  if (declarations.some((declaration) => !declaration.getSourceFile().isDeclarationFile)) {
    return undefined;
  }
  const source = argument.text;
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return {
    column: position.character + 1,
    fileId,
    isDynamic: false,
    isRequire: true,
    isTypeOnly: false,
    line: position.line + 1,
    source,
    specifiers: [],
    type: dependencyType(source),
  };
}

export function isCommonJsSourceFile(sourceFile: ts.SourceFile): boolean {
  const format =
    sourceFile.impliedNodeFormat ??
    ts.getImpliedNodeFormatForFile(sourceFile.fileName, undefined, ts.sys, {
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
    });
  return format === ts.ModuleKind.CommonJS;
}

export function createDynamicImportStatement(
  node: ts.CallExpression,
  sourceFile: ts.SourceFile,
  fileId: string,
): ImportStatement | undefined {
  const argument = node.arguments[0];
  if (argument === undefined || !ts.isStringLiteralLike(argument)) return undefined;
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return {
    fileId,
    isDynamic: true,
    ...(isTopLevelAwaited(node) ? { isTopLevelAwaited: true } : {}),
    isTypeOnly: false,
    line: position.line + 1,
    source: argument.text,
    specifiers: [],
    type: "dynamic",
  };
}

function isTopLevelAwaited(node: ts.CallExpression): boolean {
  let parent = node.parent;
  while (
    ts.isParenthesizedExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isTypeAssertionExpression(parent) ||
    ts.isNonNullExpression(parent) ||
    ts.isSatisfiesExpression(parent)
  ) {
    parent = parent.parent;
  }
  if (!ts.isAwaitExpression(parent)) return false;
  for (let scope = parent.parent; !ts.isSourceFile(scope); scope = scope.parent) {
    if (ts.isFunctionLike(scope)) return false;
  }
  return true;
}

export function createReExportStatement(
  node: ts.ExportDeclaration,
  moduleSpecifier: ts.Expression,
  sourceFile: ts.SourceFile,
  fileId: string,
): ReExportStatement {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return {
    column: position.character + 1,
    fileId,
    isTypeOnly: node.isTypeOnly,
    line: position.line + 1,
    source: ts.isStringLiteral(moduleSpecifier)
      ? moduleSpecifier.text
      : moduleSpecifier.getText(sourceFile),
  };
}

function dependencyType(source: string): ImportStatement["type"] {
  return source.startsWith(".") ? "relative" : "package";
}

function getImportSpecifiers(clause: ts.ImportClause | undefined): readonly string[] {
  if (clause === undefined) return [];
  const names = clause.name === undefined ? [] : [clause.name.text];
  if (clause.namedBindings === undefined) return names;
  if (ts.isNamespaceImport(clause.namedBindings))
    return [...names, `* as ${clause.namedBindings.name.text}`];
  return [...names, ...clause.namedBindings.elements.map((element) => element.name.text)];
}

function getImportedNames(clause: ts.ImportClause | undefined): readonly string[] {
  if (clause === undefined) return [];
  const names = clause.name === undefined ? [] : ["default"];
  const bindings = clause.namedBindings;
  if (bindings === undefined) return names;
  if (ts.isNamespaceImport(bindings)) return [...names, "*"];
  return [
    ...names,
    ...bindings.elements.map((entry) => entry.propertyName?.text ?? entry.name.text),
  ];
}
