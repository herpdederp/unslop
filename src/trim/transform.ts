import ts from "typescript";
import { requireThat } from "../core.js";
import { exported, has, parseSource, typeTargets, visit } from "../analysis/syntax.js";

export type EditRange = { start: number; end: number; insert: string; reason: string };
function cut(file: ts.SourceFile, node: ts.Node, insert = "", reason = "remove declaration"): EditRange {
  let start = node.getStart(file),
    end = node.getEnd();
  if (!insert) {
    const from = file.text.lastIndexOf("\n", start - 1) + 1;
    const to = file.text.indexOf("\n", end);
    if (!file.text.slice(from, start).trim() && !file.text.slice(end, to < 0 ? undefined : to).trim()) {
      start = from;
      end = to === -1 ? file.text.length : to + 1;
    }
  }
  return { start, end, insert, reason };
}
export function applyRanges(body: string, edits: EditRange[]) {
  let previous = body.length;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    requireThat(edit.start >= 0 && edit.end > edit.start && edit.end <= previous, "overlapping-targets");
    body = body.slice(0, edit.start) + edit.insert + body.slice(edit.end);
    previous = edit.start;
  }
  return body;
}
function diagnostics(path: string, body: string) {
  const file = parseSource(path, body);
  const options: ts.CompilerOptions = {
    noLib: true,
    noResolve: true,
    types: [],
    allowJs: false,
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ESNext,
    noUnusedLocals: true,
    noEmit: true,
    moduleDetection: ts.ModuleDetectionKind.Legacy,
  };
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === path ? file : undefined),
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => undefined,
    getCurrentDirectory: () => "",
    getDirectories: () => [],
    fileExists: (name) => name === path,
    readFile: (name) => (name === path ? body : undefined),
    getCanonicalFileName: (s) => s,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram([path], options, host);
  requireThat(
    ts.isExternalModule(file) && !file.isDeclarationFile && !program.getSyntacticDiagnostics(file).length,
    "not-local-module",
  );
  const unused = program
    .getSemanticDiagnostics(file)
    .filter((d) => [6133, 6192, 6196, 6198].includes(d.code));
  const checker = program.getTypeChecker();
  function prove(name: ts.Identifier, node: ts.Node) {
    const symbol = checker.getSymbolAtLocation(name);
    requireThat(symbol && symbol.declarations?.length === 1, "merged-or-global");
    const diagnostic = unused.find(
      (d) =>
        d.start !== undefined &&
        d.length !== undefined &&
        d.start <= name.getStart(file) &&
        d.start + d.length >= name.getEnd(),
    );
    requireThat(diagnostic, "no-unused-diagnostic");
    let referenced = false;
    visit(file, (n) => {
      if (n === name || !ts.isIdentifier(n) || n.text !== name.text) return;
      if (checker.getSymbolAtLocation(n) === symbol || n.pos > node.end || n.end <= node.pos)
        referenced = true;
    });
    requireThat(!referenced, "reference-found");
    return "TS" + diagnostic.code;
  }
  return { file, prove, unused };
}
export function typeRemoval(path: string, body: string, name: string) {
  const { file, prove } = diagnostics(path, body);
  const targets = typeTargets(file).filter((t) => t.name === name);
  requireThat(targets.length === 1 && !/\bdeclare\s+(?:global|module)\b/.test(body), "merged-or-augmented");
  const node = targets[0]!.node;
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
    requireThat(!has(node, ts.SyntaxKind.DeclareKeyword) && node.parent === file, "not-local");
    return cut(file, node, "", prove(node.name, node));
  }
  const child = ts.isImportSpecifier(node) || ts.isNamespaceImport(node) ? node.name : node;
  requireThat(ts.isIdentifier(child), "unsupported-import");
  const reason = prove(child, node);
  let parent: ts.Node = node;
  while (parent.parent && !ts.isImportDeclaration(parent)) parent = parent.parent;
  requireThat(ts.isImportDeclaration(parent) && parent.importClause, "not-import");
  const clause = parent.importClause;
  if (ts.isImportSpecifier(node) && node.parent.elements.length > 1) {
    const elements = node.parent.elements,
      index = elements.indexOf(node);
    return {
      start: index === 0 ? node.getStart(file) : elements[index - 1]!.end,
      end: index === 0 ? elements[1]!.getStart(file) : node.end,
      insert: "",
      reason,
    };
  }
  requireThat(clause.isTypeOnly && (!clause.name || !clause.namedBindings), "would-change-runtime-import");
  return cut(file, parent, "", reason);
}
function inert(node: ts.Expression): boolean {
  if (
    ts.isLiteralExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  )
    return true;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))
    return inert(node.expression);
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(inert);
  if (ts.isObjectLiteralExpression(node))
    return node.properties.every(
      (p) => ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && inert(p.initializer),
    );
  return false;
}
export function effectFree(path: string, body: string, cluster = false) {
  const file = parseSource(path, body);
  return (
    ts.isExternalModule(file) &&
    file.statements.every((s) => {
      if (ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isFunctionDeclaration(s))
        return true;
      if (ts.isImportDeclaration(s)) return cluster || !!s.importClause?.isTypeOnly;
      if (ts.isExportDeclaration(s)) return !s.moduleSpecifier || s.isTypeOnly || cluster;
      if (ts.isVariableStatement(s))
        return (
          !!(s.declarationList.flags & ts.NodeFlags.Const) &&
          s.declarationList.declarations.every(
            (v) => ts.isIdentifier(v.name) && !!v.initializer && inert(v.initializer),
          )
        );
      return false;
    })
  );
}
function singleValueImport(clause: ts.ImportClause) {
  if (clause.isTypeOnly) return;
  const { name, namedBindings } = clause;
  if (name) return namedBindings ? undefined : name;
  if (namedBindings && ts.isNamespaceImport(namedBindings)) return namedBindings.name;
  if (namedBindings && namedBindings.elements.length === 1 && !namedBindings.elements[0]!.isTypeOnly)
    return namedBindings.elements[0]!.name;
  return undefined;
}
export function runtimeTargets(path: string, body: string) {
  const targets: { name: string; kind: "import" | "local" }[] = [];
  if (!/\.[cm]?tsx?$/.test(path) || /\.d\.[cm]?ts$/.test(path)) return targets;
  const source = parseSource(path, body);
  if (!ts.isExternalModule(source)) return targets;
  const { file, unused } = diagnostics(path, body);
  for (const s of file.statements) {
    const d =
      ts.isVariableStatement(s) &&
      !exported(s) &&
      s.declarationList.flags & ts.NodeFlags.Const &&
      s.declarationList.declarations.length === 1
        ? s.declarationList.declarations[0]
        : undefined;
    const local =
      d && ts.isIdentifier(d.name) && d.initializer
        ? d.name
        : ts.isImportDeclaration(s) && s.importClause
          ? singleValueImport(s.importClause)
          : undefined;
    if (
      local &&
      unused.some(
        (x) =>
          x.start !== undefined &&
          x.length !== undefined &&
          x.start <= local.getStart(file) &&
          x.start + x.length >= local.getEnd(),
      )
    )
      targets.push({ name: local.text, kind: d ? "local" : "import" });
  }
  return targets;
}
export function runtimeRemoval(
  path: string,
  body: string,
  name: string,
  kind: "local" | "import" | "export",
  verbatim: boolean,
) {
  const { file, prove } = diagnostics(path, body);
  requireThat(!/\b(?:eval|with)\b/.test(body), "dynamic-name");
  for (const s of file.statements) {
    if (kind === "export" && exported(s)) {
      const hit = ts.isVariableStatement(s)
        ? s.declarationList.declarations.length === 1 &&
          s.declarationList.declarations[0]!.name.getText(file) === name
        : (ts.isFunctionDeclaration(s) ||
            ts.isInterfaceDeclaration(s) ||
            ts.isClassDeclaration(s) ||
            ts.isTypeAliasDeclaration(s)) &&
          s.name?.text === name;
      if (hit && !has(s, ts.SyntaxKind.DefaultKeyword)) {
        requireThat(s.getFirstToken(file)?.kind === ts.SyntaxKind.ExportKeyword, "unsupported-export");
        const end = s.getStart(file) + "export".length;
        return {
          start: s.getStart(file),
          end: end + (body[end] === " " ? 1 : 0),
          insert: "",
          reason: "strip unused export only",
        };
      }
    }
    if (kind === "import" && ts.isImportDeclaration(s) && s.importClause && !s.importClause.isTypeOnly) {
      const local = singleValueImport(s.importClause);
      if (!local || local.text !== name) continue;
      prove(local, s);
      requireThat(verbatim && !s.attributes, "cannot-prove-value-import");
      return cut(file, s, "import " + s.moduleSpecifier.getText(file) + ";", "preserve module evaluation");
    }
    if (
      kind === "local" &&
      ts.isVariableStatement(s) &&
      !exported(s) &&
      s.declarationList.declarations.length === 1
    ) {
      const d = s.declarationList.declarations[0]!;
      if (!ts.isIdentifier(d.name) || d.name.text !== name) continue;
      const why = prove(d.name, d);
      requireThat(
        !!(s.declarationList.flags & ts.NodeFlags.Const) && !!d.initializer,
        "uncertain-initializer",
      );
      if (inert(d.initializer)) return cut(file, s, "", why);
      requireThat(
        ts.isCallExpression(d.initializer) && ts.isIdentifier(d.initializer.expression),
        "uncertain-initializer",
      );
      return cut(file, s, d.initializer.getText(file) + ";", "preserve initializer evaluation");
    }
  }
  throw new Error("runtime-target-not-proven");
}
export function flagRemoval(path: string, body: string, key: string, value: boolean, method: string) {
  const file = parseSource(path, body),
    edits: EditRange[] = [];
  visit(file, (n) => {
    if (!ts.isIfStatement(n) && !ts.isConditionalExpression(n)) return;
    const condition = ts.isIfStatement(n) ? n.expression : n.condition;
    if (
      !ts.isCallExpression(condition) ||
      condition.expression.getText(file) !== method ||
      condition.arguments.length !== 1
    )
      return;
    const flag = condition.arguments[0]!;
    if (!ts.isStringLiteral(flag) || flag.text !== key) return;
    if (ts.isIfStatement(n)) {
      requireThat(
        ts.isBlock(n.thenStatement) && (!n.elseStatement || ts.isBlock(n.elseStatement)),
        "uncertain-flag-branch",
      );
      const chosen = value ? n.thenStatement : n.elseStatement;
      edits.push(cut(file, n, chosen?.getText(file) ?? "{}", "preserve active branch"));
    } else
      edits.push(
        cut(
          file,
          n,
          "(" + (value ? n.whenTrue : n.whenFalse).getText(file) + ")",
          "preserve active expression",
        ),
      );
  });
  requireThat(edits.length > 0, "flag-branch-not-found");
  return edits;
}
