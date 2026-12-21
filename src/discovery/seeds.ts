import ts from "typescript";
import { parseSource, visit } from "../analysis/syntax.js";
import type { Tree } from "../core.js";
import { allows, concreteParameters } from "./domains.js";
import { collectInputs, literal, type Example } from "./examples.js";
import type { Data, Receipt } from "./model.js";
import type { Target } from "./plans.js";
import type { Program } from "./snapshot.js";
import { deref, location, type Named } from "./syntax.js";

type Candidate = Target & { named: Named };
export type SeedSources = { tree: Tree; tests: Tree; fixtures: Tree; info: Receipt["scope"]["examples"] };

function store(
  t: Candidate,
  args: (Data | undefined)[],
  source: ts.Node,
  origin: Example["origin"],
  limit: number,
) {
  if (t.examples.size >= limit || !args.every((x) => x !== undefined) || !allows(t.domain, args)) return;
  const key = JSON.stringify(args);
  if (key.length > 8192 || t.examples.has(key)) return;
  t.examples.set(key, { row: args, loc: location(source, t.loc.name), origin });
}

// Use only examples attached to this declaration. Documentation is data, never
// a script. An unrecognized expression cannot contribute a value or assertion.
function examples(t: Candidate, limit: number) {
  const f = t.named;
  const owner = ts.isVariableDeclaration(f.decl) ? f.decl.parent.parent : f.decl;
  for (const tag of ts.getJSDocTags(owner)) {
    if (tag.tagName.text !== "example" || typeof tag.comment !== "string" || tag.comment.length > 4096)
      continue;
    const text = tag.comment
      .split("\n")
      .filter((s) => !s.trimStart().startsWith("\x60\x60\x60"))
      .join("\n");
    const example = parseSource("example.ts", text);
    visit(example, (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === t.loc.name)
        store(
          t,
          n.arguments.map((a) => literal(a)),
          tag,
          "documentation",
          limit,
        );
    });
  }
  if (f.fn.parameters.length && f.fn.parameters.every((p) => p.initializer)) {
    store(
      t,
      f.fn.parameters.map((p) => literal(p.initializer!)),
      f.decl,
      "default",
      limit,
    );
  }
}

// A local JSON schema can supply examples when its title or declaration name
// matches the parameter type. Only values accepted by the input shape survive.
function schemaInputs(file: ts.SourceFile, targets: Candidate[], limit: number) {
  const schemas = new Map<string, { source: ts.Node; values: Data[] }>();
  for (const stmt of file.statements) {
    if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer || !/schema$/i.test(decl.name.text)) continue;
      const obj = literal(decl.initializer);
      if (!obj || typeof obj !== "object" || Array.isArray(obj) || obj.type !== "object") continue;
      const values = Array.isArray(obj.examples) ? obj.examples.slice(0, 8) : [];
      if (Object.hasOwn(obj, "default")) values.push(obj.default!);
      const name = typeof obj.title === "string" ? obj.title : decl.name.text.slice(0, -6);
      if (values.length) schemas.set(name.toLowerCase(), { source: decl, values });
    }
  }
  if (!schemas.size) return;
  for (const t of targets) {
    const type = t.named.fn.parameters[0]?.type;
    if (t.domain.literalOnly || !type || !ts.isTypeReferenceNode(type)) continue;
    const s = schemas.get(type.typeName.getText().toLowerCase());
    if (s) for (const value of s.values) store(t, [value], s.source, "schema", limit);
  }
}

export function collectSeeds(p: Program, candidates: Candidate[], sources: SeedSources, limit: number) {
  const bySymbol = new Map(candidates.map((t) => [t.named.symbol, t]));
  const byPath = Map.groupBy(candidates, (t) => t.loc.path);
  const files = new Map(p.files.map((f) => [f.fileName, f]));
  const exports = new Map<string, Map<string, Candidate>>();
  function exported(path: string, name: string) {
    if (!exports.has(path)) {
      const file = files.get(path),
        mod = file && p.checker.getSymbolAtLocation(file);
      const found = new Map<string, Candidate>();
      if (mod)
        for (const sym of p.checker.getExportsOfModule(mod)) {
          const t = bySymbol.get(sym.flags & ts.SymbolFlags.Alias ? p.checker.getAliasedSymbol(sym) : sym);
          if (t) found.set(sym.name, t);
        }
      exports.set(path, found);
    }
    return exports.get(path)!.get(name);
  }
  if (sources.info)
    collectInputs(sources.tree, sources.tests, candidates, limit, {
      fixtures: sources.fixtures,
      resolve: p.resolve,
      exported,
    });
  for (const file of p.files) {
    const targets = byPath.get(file.fileName);
    if (targets) {
      for (const t of targets) examples(t, limit);
      schemaInputs(file, targets, limit);
    }
    visit(file, (n) => {
      if (!ts.isCallExpression(n) || !n.arguments.length || n.arguments.length > 8 || n.end - n.pos > 4096)
        return;
      const callee = n.expression;
      if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) return;
      const sym = deref(p.checker, callee);
      const t = sym && bySymbol.get(sym);
      if (!t || t.examples.size >= limit) return;
      if (
        t.domain.literalOnly &&
        !t.domain.overloads &&
        t.named.fn.typeParameters?.length &&
        !t.domain.rest
      ) {
        const params = concreteParameters(p.checker, n);
        if (params) {
          t.domain.params = params;
          t.domain.literalOnly = false;
          t.domain.partial = true;
        }
      }
      const objects = new Set<ts.Node>();
      const args = n.arguments.map((a) => {
        if (!ts.isIdentifier(a)) return literal(a, 0, { left: 220, objects });
        const d = deref(p.checker, a)?.valueDeclaration;
        return d &&
          ts.isVariableDeclaration(d) &&
          ts.isVariableDeclarationList(d.parent) &&
          d.parent.flags & ts.NodeFlags.Const &&
          d.initializer
          ? literal(d.initializer, 0, { left: 220, objects })
          : undefined;
      });
      store(t, args, n, "call", limit);
    });
  }
}
