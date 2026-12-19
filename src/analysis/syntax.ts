import ts from "typescript";
import { posix } from "node:path";
import { distinct, matches, unique, type Tree } from "../core.js";
import type { RiskMap } from "../policy.js";

export const isSource = (path: string) => /\.[cm]?[jt]sx?$/i.test(path);
export const isTest = (path: string) =>
  isSource(path) && /(?:^|\/)(?:__tests__|tests?|specs?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path);
export const parseSource = (path: string, text: string) =>
  ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
export function visit(node: ts.Node, fn: (n: ts.Node) => void) {
  fn(node);
  node.forEachChild((child) => visit(child, fn));
}
export function has(node: ts.Node, kind: ts.SyntaxKind) {
  return ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((m) => m.kind === kind);
}
export const exported = (node: ts.Node) => has(node, ts.SyntaxKind.ExportKeyword);
export function identifiers(n: ts.BindingName): string[] {
  if (ts.isIdentifier(n)) return [n.text];
  return n.elements.flatMap((part) => (ts.isOmittedExpression(part) ? [] : identifiers(part.name)));
}
export function imported(file: ts.SourceFile) {
  const targets: string[] = [];
  let dynamic = false;
  visit(file, (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    )
      targets.push(node.moduleSpecifier.text);
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(file) === "require")
    ) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg)) targets.push(arg.text);
      else dynamic = true;
    }
  });
  return { targets: unique(targets), dynamic };
}
export function resolveFrom(tree: Tree, path: string, specifier: string) {
  if (!specifier.startsWith(".")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(path), specifier));
  const stem = base.replace(/\.[cm]?jsx?$/, "");
  return [
    base,
    ...[".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"].flatMap((ext) => [
      stem + ext,
      stem + "/index" + ext,
    ]),
  ].find((p) => Object.hasOwn(tree, p));
}
export function exportNames(file: ts.SourceFile) {
  const symbols: { name: string; node: ts.Node }[] = [];
  for (const statement of file.statements) {
    const add = (name: string) => symbols.push({ name, node: statement });
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (!clause) add("* from " + statement.moduleSpecifier?.getText(file));
      else if (ts.isNamespaceExport(clause)) add(clause.name.text);
      else for (const element of clause.elements) add(element.name.text);
    } else if (ts.isExportAssignment(statement) || has(statement, ts.SyntaxKind.DefaultKeyword))
      add("default");
    else if (exported(statement)) {
      if (ts.isVariableStatement(statement))
        for (const d of statement.declarationList.declarations) identifiers(d.name).forEach(add);
      else if (
        ts.isClassDeclaration(statement) ||
        ts.isFunctionDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isModuleDeclaration(statement)
      ) {
        const name = statement.name;
        if (name) add(name.getText(file));
      }
    }
  }
  return symbols;
}
export function symbolIndex(tree: Tree) {
  return Object.keys(tree)
    .filter((p) => isSource(p) && !isTest(p))
    .sort()
    .flatMap((path) => {
      const file = parseSource(path, tree[path]!);
      return exportNames(file).map(({ name, node }) => {
        const summary = ts
          .getJSDocCommentsAndTags(node)
          .map((d) =>
            d
              .getText(file)
              .replace(/(^\/\*\*|\*\/$|\s*\n\s*\*)/g, " ")
              .trim(),
          )
          .join(" ");
        const signature = node.getText(file).split(/[\n{]/, 1)[0]!;
        return {
          name,
          path,
          line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
          purpose: (summary || signature.trim()).slice(0, 240),
        };
      });
    });
}
const aliases = new WeakMap<ts.SourceFile, Map<string, string>>();
export function frameworkName(id: ts.Identifier) {
  const file = id.getSourceFile();
  let names = aliases.get(file);
  if (!names) {
    names = new Map();
    aliases.set(file, names);
    for (const s of file.statements) {
      if (
        !ts.isImportDeclaration(s) ||
        !ts.isStringLiteralLike(s.moduleSpecifier) ||
        !/^(?:vitest|@jest\/globals|node:test|@playwright\/test)$/.test(s.moduleSpecifier.text)
      )
        continue;
      const bindings = s.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const e of bindings.elements) if (e.propertyName) names.set(e.name.text, e.propertyName.text);
      }
    }
  }
  return names.get(id.text) ?? id.text;
}
// Only count the invocation with the title, not the builder in it.each(rows)(...).
export function testName(call: ts.CallExpression) {
  let callee = call.expression;
  const modifiers: string[] = [];
  while (true) {
    if (ts.isPropertyAccessExpression(callee)) {
      modifiers.push(callee.name.text);
      callee = callee.expression;
    } else if (ts.isCallExpression(callee)) callee = callee.expression;
    else if (ts.isTaggedTemplateExpression(callee)) callee = callee.tag;
    else break;
  }
  if (!ts.isIdentifier(callee)) return;
  const text = frameworkName(callee);
  const name = call.arguments[0];
  if (
    !/^(?:[fx]?(?:test|it|describe)|suite)$/.test(text) ||
    modifiers.some(
      (m) => !/^(skip|only|todo|concurrent|sequential|fails|skipIf|runIf|each|for)$/.test(m),
    ) ||
    (ts.isPropertyAccessExpression(call.expression) &&
      /^(each|for|skipIf|runIf)$/.test(call.expression.name.text))
  )
    return;
  const title = name && ts.isStringLiteralLike(name) ? name.text : "<dynamic>";
  const group = /^(?:[fx]?describe|suite)\b/.test(text);
  const disabled =
    modifiers.some((m) => /^(skip|todo|fails|skipIf|runIf)$/.test(m)) || text.startsWith("x");
  const only = modifiers.includes("only") || text.startsWith("f");
  return { title, group, disabled, only };
}
export function testScope(node: ts.Node) {
  const scopes: string[] = [];
  for (let n: ts.Node | undefined = node; n; n = n.parent)
    if (ts.isCallExpression(n)) {
      const t = testName(n);
      if (t) scopes.unshift(t.title);
    }
  return scopes.join(" > ");
}
export function testsIn(path: string, text: string) {
  const tests: string[] = [],
    inactive: string[] = [];
  const file = parseSource(path, text);
  let uncertain = false;
  visit(file, (n) => {
    if (!ts.isCallExpression(n)) return;
    const t = testName(n);
    if (!t) return;
    const name = path + " > " + testScope(n);
    if (t.disabled || t.only) inactive.push(name);
    if (!t.group) tests.push(name);
    if (t.title === "<dynamic>" || n.expression.getText().includes(".each")) uncertain = true;
  });
  return { tests, inactive, uncertain: uncertain || !distinct(tests) };
}
export function modulePath(path: string, map: RiskMap) {
  return (
    map.packages
      .filter((p) => path === p || path.startsWith(p + "/"))
      .sort((a, b) => b.length - a.length)[0] ?? path.split("/")[0]!
  );
}
export const snapshotFile = (p: string, m: Pick<RiskMap, "snapshots">) =>
  matches(p, m.snapshots) || /\.(snap|golden)$/.test(p);
export function typedStructure(source: ts.SourceFile, omit = new Set<ts.Node>()) {
  // Preserve token spelling inside strings, ignoring comments and trivia only.
  const tokens: string[] = [];
  function walk(n: ts.Node) {
    if (ts.isJSDoc(n) || omit.has(n)) return;
    const children = n.getChildren(source);
    if (!children.length && n.kind !== ts.SyntaxKind.SyntaxList)
      tokens.push(n.kind + ":" + n.getText(source));
    else for (const child of children) walk(child);
  }
  walk(source);
  return JSON.stringify(tokens);
}
// Compare the parsed expression, keeping boundaries and literal values. Whitespace,
// comments, choice of quote, and a trailing argument comma are not evidence edits.
export function syntaxKey(node: ts.Node, omit?: ts.Node): string {
  const tokens: (number | string)[] = [];
  function walk(n: ts.Node) {
    if (n === omit) return;
    tokens.push(n.kind);
    n.forEachChild(walk);
    if (ts.isToken(n)) tokens.push(ts.isStringLiteral(n) ? n.text : n.getText());
    if (ts.isVariableDeclarationList(n)) tokens.push(n.flags & ts.NodeFlags.BlockScoped);
    tokens.push(-1);
  }
  walk(node);
  return JSON.stringify(tokens);
}
// The parser knows where a template, JSX text, or a regexp ends. An independent
// scanner cannot reliably tell which following slashes begin a comment.
export function comments(file: ts.SourceFile) {
  const ranges = new Map<number, ts.CommentRange>();
  function walk(n: ts.Node) {
    if (ts.isJSDoc(n) || ts.isJsxText(n)) return;
    const children = n.getChildren(file);
    if (children.length) return children.forEach(walk);
    if (n.kind === ts.SyntaxKind.SyntaxList || n.pos === n.getStart(file)) return;
    for (const range of [
      ...(ts.getTrailingCommentRanges(file.text, n.pos) ?? []),
      ...(ts.getLeadingCommentRanges(file.text, n.pos) ?? []),
    ])
      if (range.end <= n.getStart(file)) ranges.set(range.pos, range);
  }
  walk(file);
  return [...ranges.values()];
}
// Removing just the newly inserted test statements must reconstruct the old
// file. A helper rewrite or a change to another test is not a pure addition.
export function addsTests(old: ts.SourceFile, next: ts.SourceFile) {
  const existing = new Set<string>(),
    added = new Set<ts.Node>(),
    groups: ts.CallExpression[] = [];
  visit(old, (n) => {
    if (ts.isCallExpression(n) && testName(n)) existing.add(testScope(n));
  });
  visit(next, (n) => {
    if (!ts.isCallExpression(n) || !ts.isExpressionStatement(n.parent)) return;
    const test = testName(n);
    if (!test || test.title === "<dynamic>" || existing.has(testScope(n))) return;
    if (test.group) groups.push(n);
    else added.add(n.parent);
  });
  for (const group of groups.reverse()) {
    const body = group.arguments[1];
    if (
      group.arguments.length === 2 &&
      body &&
      (ts.isArrowFunction(body) || ts.isFunctionExpression(body)) &&
      ts.isBlock(body.body) &&
      body.body.statements.length &&
      body.body.statements.every((s) => added.has(s))
    )
      added.add(group.parent);
  }
  return added.size > 0 && typedStructure(old) === typedStructure(next, added);
}
export function typeTargets(file: ts.SourceFile) {
  const targets: { name: string; node: ts.Node }[] = [];
  for (const s of file.statements) {
    if ((ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) && !exported(s))
      targets.push({ name: s.name.text, node: s });
    if (ts.isImportDeclaration(s) && s.importClause) {
      const imp = s.importClause,
        b = imp.namedBindings;
      if (imp.isTypeOnly && imp.name) targets.push({ name: imp.name.text, node: imp.name });
      if (b && ts.isNamedImports(b))
        for (const e of b.elements) {
          if (imp.isTypeOnly || e.isTypeOnly) targets.push({ name: e.name.text, node: e });
        }
      if (b && ts.isNamespaceImport(b) && imp.isTypeOnly) targets.push({ name: b.name.text, node: b });
    }
  }
  return targets;
}
