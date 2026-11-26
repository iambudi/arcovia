import * as ts from "typescript";

const ROUTER_PACKAGES = new Set(["react-router", "react-router-dom", "react-router-native"]);
const HOOK_NAME = /^use[A-Z0-9]/u;

interface ImportBinding {
  readonly source: string;
  readonly name: string;
}

export function unwrapExpression(expression: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression)
  ) {
    expression = expression.expression;
  }
  return expression;
}

function importBinding(
  identifier: ts.Identifier,
  checker: ts.TypeChecker,
  allowType = false,
): ImportBinding | undefined {
  const declaration = checker.getSymbolAtLocation(identifier)?.declarations?.[0];
  if (declaration === undefined) return undefined;
  let clause: ts.ImportClause;
  let name: string;
  if (ts.isImportSpecifier(declaration)) {
    if (!allowType && declaration.isTypeOnly) return undefined;
    clause = declaration.parent.parent;
    name = declaration.propertyName?.text ?? declaration.name.text;
  } else if (ts.isNamespaceImport(declaration)) {
    clause = declaration.parent;
    name = "*";
  } else if (ts.isImportClause(declaration)) {
    clause = declaration;
    name = "default";
  } else {
    return requireBinding(declaration, checker);
  }
  const source = clause.parent.moduleSpecifier;
  return (allowType || !clause.isTypeOnly) && ts.isStringLiteral(source)
    ? { source: source.text, name }
    : undefined;
}

function requireBinding(
  declaration: ts.Declaration,
  checker: ts.TypeChecker,
): ImportBinding | undefined {
  let variable: ts.VariableDeclaration;
  let name = "*";
  if (ts.isVariableDeclaration(declaration)) {
    variable = declaration;
  } else if (
    ts.isBindingElement(declaration) &&
    ts.isObjectBindingPattern(declaration.parent) &&
    ts.isVariableDeclaration(declaration.parent.parent) &&
    declaration.dotDotDotToken === undefined
  ) {
    const property = declaration.propertyName ?? declaration.name;
    if (!ts.isIdentifier(property) && !ts.isStringLiteral(property)) return undefined;
    name = property.text;
    variable = declaration.parent.parent;
  } else {
    return undefined;
  }
  const expression =
    variable.initializer === undefined ? undefined : unwrapExpression(variable.initializer);
  if (
    expression === undefined ||
    !ts.isCallExpression(expression) ||
    !ts.isIdentifier(expression.expression) ||
    expression.expression.text !== "require"
  )
    return undefined;
  const require = checker.getSymbolAtLocation(expression.expression)?.valueDeclaration;
  const source = expression.arguments[0];
  return require?.getSourceFile() !== expression.getSourceFile() &&
    source !== undefined &&
    ts.isStringLiteral(source)
    ? { source: source.text, name }
    : undefined;
}

function importedName(node: ts.Node, checker: ts.TypeChecker): ImportBinding | undefined {
  if (ts.isIdentifier(node)) return importBinding(node, checker);
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const base = importBinding(node.expression, checker);
    if (base?.name === "*" || (base?.name === "default" && base.source === "react")) {
      return { source: base.source, name: node.name.text };
    }
  }
  return undefined;
}

export function reactName(node: ts.Node, checker: ts.TypeChecker): string | undefined {
  const binding = importedName(node, checker);
  return binding?.source === "react" ? binding.name : undefined;
}

export function hasReactType(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  accepted: readonly string[],
): boolean {
  if (type === undefined) return false;
  if (ts.isUnionTypeNode(type))
    return type.types.some((entry) => hasReactType(entry, checker, accepted));
  if (!ts.isTypeReferenceNode(type)) return false;
  const name = type.typeName;
  if (ts.isIdentifier(name)) {
    const binding = importBinding(name, checker, true);
    return binding?.source === "react" && accepted.includes(binding.name);
  }
  if (!ts.isIdentifier(name.left)) return false;
  const binding = importBinding(name.left, checker, true);
  return (
    binding?.source === "react" &&
    (binding.name === "*" || binding.name === "default") &&
    accepted.includes(name.right.text)
  );
}

export function isRouterRoute(tag: ts.JsxTagNameExpression, checker: ts.TypeChecker): boolean {
  const binding = importedName(tag, checker);
  return binding?.name === "Route" && ROUTER_PACKAGES.has(binding.source);
}

export function hookName(expression: ts.Expression, checker: ts.TypeChecker): string | undefined {
  const binding = importedName(expression, checker);
  if (binding !== undefined) return HOOK_NAME.test(binding.name) ? binding.name : undefined;
  if (!ts.isIdentifier(expression) || !HOOK_NAME.test(expression.text)) return undefined;
  const declarations = checker.getSymbolAtLocation(expression)?.declarations ?? [];
  return declarations.some(
    (declaration) =>
      ts.isFunctionDeclaration(declaration) ||
      (ts.isVariableDeclaration(declaration) &&
        declaration.initializer !== undefined &&
        isFunctionExpression(unwrapExpression(declaration.initializer))),
  )
    ? expression.text
    : undefined;
}

export function isFunctionExpression(
  expression: ts.Expression,
): expression is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(expression) || ts.isFunctionExpression(expression);
}

export function isReactClass(
  node: ts.ClassDeclaration | ts.ClassExpression,
  checker: ts.TypeChecker,
): boolean {
  return (
    (node.heritageClauses ?? []).some(
      (clause) =>
        clause.token === ts.SyntaxKind.ExtendsKeyword &&
        clause.types.some((type) =>
          ["Component", "PureComponent"].includes(reactName(type.expression, checker) ?? ""),
        ),
    ) ||
    node.members.some(
      (member) =>
        ts.isMethodDeclaration(member) &&
        ts.isIdentifier(member.name) &&
        member.name.text === "render" &&
        returnsReactOutput(member.body, checker),
    )
  );
}

export function returnsReactOutput(
  body: ts.ConciseBody | undefined,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): boolean {
  if (body === undefined) return false;
  if (!ts.isBlock(body)) return rendersReact(body, checker, seen);
  const visit = (node: ts.Node): boolean | undefined => {
    if (ts.isFunctionLike(node)) return undefined;
    if (ts.isReturnStatement(node)) {
      return node.expression !== undefined && rendersReact(node.expression, checker, seen)
        ? true
        : undefined;
    }
    return ts.forEachChild(node, visit);
  };
  return ts.forEachChild(body, visit) === true;
}

function rendersReact(
  expression: ts.Expression,
  checker: ts.TypeChecker,
  seen: Set<ts.Node>,
): boolean {
  const node = unwrapExpression(expression);
  if (seen.has(node)) return false;
  seen.add(node);
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node))
    return true;
  if (ts.isIdentifier(node)) {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return (
      declaration !== undefined &&
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined &&
      rendersReact(declaration.initializer, checker, seen)
    );
  }
  if (ts.isConditionalExpression(node)) {
    return (
      rendersReact(node.whenTrue, checker, seen) || rendersReact(node.whenFalse, checker, seen)
    );
  }
  if (ts.isBinaryExpression(node)) {
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.AmpersandAmpersandToken:
        return rendersReact(node.right, checker, seen);
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken:
        return rendersReact(node.left, checker, seen) || rendersReact(node.right, checker, seen);
    }
  }
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.some((entry) =>
      rendersReact(ts.isSpreadElement(entry) ? entry.expression : entry, checker, seen),
    );
  }
  if (!ts.isCallExpression(node)) return false;
  if (["createElement", "cloneElement"].includes(reactName(node.expression, checker) ?? ""))
    return true;
  const callback = node.arguments[0];
  return (
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "map" &&
    callback !== undefined &&
    isFunctionExpression(callback) &&
    returnsReactOutput(callback.body, checker, seen)
  );
}
