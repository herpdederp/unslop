import ts from "typescript";
import { exported, has, lexicalBinding, visit } from "./syntax.js";

// Limit this comparison to one unconditional, synchronous construction before
// test registration. The original syntax tree retains all lexical bindings.
export function factoryBody(scope: ts.Node): scope is ts.Block {
  if (!ts.isBlock(scope)) return false;
  const fn = scope.parent;
  return (
    ts.isFunctionDeclaration(fn) &&
    ts.isSourceFile(fn.parent) &&
    exported(fn) &&
    !fn.parameters.length &&
    !fn.asteriskToken &&
    !has(fn, ts.SyntaxKind.AsyncKeyword)
  );
}

export function firstConstruction(source: ts.SourceFile) {
  const step = source.statements.find(
    (s) =>
      !ts.isImportDeclaration(s) &&
      !ts.isFunctionDeclaration(s) &&
      !ts.isTypeAliasDeclaration(s) &&
      !ts.isInterfaceDeclaration(s) &&
      !ts.isEmptyStatement(s),
  );
  if (!step || !ts.isVariableStatement(step) || exported(step)) return;
  const list = step.declarationList;
  const d = list.declarations[0];
  if (!(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1 || !d) return;
  const call = d.initializer;
  if (
    !call ||
    !ts.isCallExpression(call) ||
    !ts.isIdentifier(call.expression) ||
    call.questionDotToken ||
    call.arguments.length
  )
    return;
  return { declaration: d, name: call.expression };
}

// The only supported return is a literal record of local constants/functions
// and transparent reads of live state. Destructuring a getter would take a
// snapshot before the first hook runs and cannot replace a read in a test.
export function factoryBindings(declaration: ts.VariableDeclaration, body: ts.Block) {
  // An arrow can start capturing a different receiver or arguments object
  // when it is moved inside a function.
  function captures(node: ts.Node): boolean {
    if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) return false;
    if (node.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(node) && node.text === "arguments"))
      return true;
    return !!node.forEachChild(captures);
  }
  if (captures(body)) return;
  const result = body.statements.at(-1);
  if (
    !result ||
    !ts.isReturnStatement(result) ||
    !result.expression ||
    !ts.isObjectLiteralExpression(result.expression)
  )
    return;
  const fields = new Map<string, { id: ts.Identifier; live: boolean }>();
  for (const part of result.expression.properties) {
    if (
      !part.name ||
      !ts.isIdentifier(part.name) ||
      fields.has(part.name.text) ||
      part.name.text === "__proto__"
    )
      return;
    let id: ts.Identifier;
    const live = ts.isGetAccessorDeclaration(part);
    if (live) {
      const stmt = part.body?.statements[0];
      if (
        part.body?.statements.length !== 1 ||
        !stmt ||
        !ts.isReturnStatement(stmt) ||
        !stmt.expression ||
        !ts.isIdentifier(stmt.expression) ||
        stmt.expression.text !== part.name.text
      )
        return;
      id = stmt.expression;
    } else {
      if (!ts.isShorthandPropertyAssignment(part) || part.objectAssignmentInitializer) return;
      id = part.name;
    }
    const value = lexicalBinding(id);
    if (!value) return;
    if (ts.isVariableDeclaration(value)) {
      const list = value.parent;
      if (
        !ts.isVariableDeclarationList(list) ||
        list.parent.parent !== body ||
        (!live && !(list.flags & ts.NodeFlags.Const))
      )
        return;
    } else if (!ts.isFunctionDeclaration(value) || value.parent !== body) return;
    fields.set(part.name.text, { id, live });
  }
  const members = new Map<ts.Identifier, ts.Identifier>();
  const bindings = new Map<ts.BindingElement, ts.Identifier>();
  const skip = new Set<ts.VariableDeclaration>([declaration]);
  function extract(d: ts.VariableDeclaration) {
    if (!ts.isObjectBindingPattern(d.name)) return false;
    for (const e of d.name.elements) {
      if (e.dotDotDotToken || e.initializer || e.propertyName || !ts.isIdentifier(e.name)) return false;
      const field = fields.get(e.name.text);
      if (!field || field.live) return false;
      bindings.set(e, field.id);
    }
    skip.add(d);
    return true;
  }
  if (ts.isIdentifier(declaration.name)) {
    let valid = true;
    visit(declaration.getSourceFile(), (id) => {
      if (!valid || !ts.isIdentifier(id) || id === declaration.name || lexicalBinding(id) !== declaration)
        return;
      const next = id.parent;
      if (ts.isPropertyAccessExpression(next) && next.name === id) return;
      if (
        ts.isVariableDeclaration(next) &&
        next.initializer === id &&
        ts.isVariableDeclarationList(next.parent) &&
        next.parent.flags & ts.NodeFlags.Const &&
        ts.isVariableStatement(next.parent.parent) &&
        !exported(next.parent.parent) &&
        ts.isSourceFile(next.parent.parent.parent)
      ) {
        valid = extract(next);
        return;
      }
      if (
        !ts.isPropertyAccessExpression(next) ||
        next.questionDotToken ||
        !ts.isIdentifier(next.name) ||
        !fields.get(next.name.text)?.live ||
        lexicalBinding(next.name, id.parent)
      ) {
        valid = false;
        return;
      }
      // Reject writes and calls that could depend on the object's receiver.
      let access: ts.Expression = next;
      while (
        ts.isParenthesizedExpression(access.parent) ||
        ts.isAsExpression(access.parent) ||
        ts.isNonNullExpression(access.parent) ||
        ts.isTypeAssertionExpression(access.parent)
      )
        access = access.parent;
      const use = access.parent;
      if (
        (ts.isBinaryExpression(use) &&
          use.left === access &&
          use.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          use.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
        (ts.isCallExpression(use) && use.expression === access) ||
        (ts.isTaggedTemplateExpression(use) && use.tag === access) ||
        ((ts.isForOfStatement(use) || ts.isForInStatement(use)) && use.initializer === access) ||
        ts.isDeleteExpression(use) ||
        ts.isPostfixUnaryExpression(use) ||
        ts.isPrefixUnaryExpression(use)
      )
        valid = false;
      else members.set(id, fields.get(next.name.text)!.id);
    });
    if (!valid) return;
  } else if (!extract(declaration)) return;
  if (!bindings.size && !members.size) return;
  return { members, bindings, skip };
}
