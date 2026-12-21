import ts from "typescript";
import { posix } from "node:path";
import { visit } from "../analysis/syntax.js";
import type { Recorder, Loc } from "./model.js";
import type { Program } from "./snapshot.js";
import { callerName, deref, enclosing, location, ownNodes, unwrap, type Named } from "./syntax.js";

// A spelling match is insufficient. Both arguments must be the actual bindings
// used to construct the URL and the optional query parameter.
function queryHelper(f: Named, checker: ts.TypeChecker) {
  const [url, context] = f.fn.parameters;
  if (!url || !context || !ts.isIdentifier(url.name) || !ts.isIdentifier(context.name)) return;
  const keys = new Set<string>();
  ownNodes(f.fn, (n) => {
    if (!ts.isTemplateExpression(n) || n.templateSpans.length < 2) return;
    const [first, second] = n.templateSpans;
    const key = /^\?([a-z0-9_-]+)=$/i.exec(first!.literal.text)?.[1];
    if (!key || n.head.text || deref(checker, first!.expression) !== deref(checker, url.name)) return;
    let arg = unwrap(second!.expression);
    if (
      ts.isCallExpression(arg) &&
      ts.isIdentifier(arg.expression) &&
      arg.expression.text === "encodeURIComponent" &&
      arg.arguments.length === 1
    )
      arg = unwrap(arg.arguments[0]!);
    if (!ts.isIdentifier(arg) || deref(checker, arg) !== deref(checker, context.name)) return;
    const output = ts.findAncestor(n, ts.isReturnStatement);
    if (output || (ts.isArrowFunction(f.fn) && !ts.isBlock(f.fn.body))) keys.add(key);
  });
  return keys.size === 1 ? [...keys][0] : undefined;
}
function linkValue(n: ts.Node) {
  if (ts.isPropertyAssignment(n) && /href$/i.test(n.name.getText().replace(/['"]/g, "")))
    return n.initializer;
  if (ts.isJsxAttribute(n) && /href$/i.test(n.name.getText()) && n.initializer)
    return ts.isJsxExpression(n.initializer) ? n.initializer.expression : n.initializer;
  if (
    ts.isCallExpression(n) &&
    (/^(redirect|permanentRedirect)$/.test(n.expression.getText()) ||
      /^(router|navigation)\.(push|replace)$/.test(n.expression.getText()))
  )
    return n.arguments[0];
  return undefined;
}
function route(path: string) {
  if (!/^(?:src\/)?app\/(?:.*\/)?page\.[jt]sx?$/.test(path)) return;
  const segments = path
    .replace(/^(?:src\/)?app\//, "")
    .split("/")
    .slice(0, -1)
    .filter((s) => !/^\([^)]*\)$/.test(s));
  if (segments.some((s) => s.includes("[") || s.includes("@"))) return;
  return "/" + segments.join("/");
}
type Link = { route: string; loc: Loc; helper?: Named; argument?: ts.Symbol; key?: string };
function destinations(files: ts.SourceFile[]) {
  const pages = new Map<string, Map<string, Loc>[]>();
  for (const f of files) {
    const r = route(f.fileName);
    if (r === undefined) continue;
    const keys = new Map<string, Loc>();
    visit(f, (n) => {
      if (
        ts.isVariableDeclaration(n) &&
        n.initializer &&
        ts.isObjectBindingPattern(n.name) &&
        /^(?:await\s+)?(?:\w+\.)?searchParams$/.test(n.initializer.getText(f))
      ) {
        for (const p of n.name.elements)
          if (!p.dotDotDotToken) {
            const key = (p.propertyName ?? p.name).getText(f);
            keys.set(key, location(p, key));
          }
      }
      if (ts.isPropertyAccessExpression(n) && /^(?:\w+\.)?searchParams$/.test(n.expression.getText(f))) {
        if (n.name.text === "get" && ts.isCallExpression(n.parent)) {
          const arg = n.parent.arguments[0];
          if (arg && ts.isStringLiteralLike(arg)) keys.set(arg.text, location(n, arg.text));
        } else keys.set(n.name.text, location(n, n.name.text));
      }
    });
    pages.set(r, [...(pages.get(r) ?? []), keys]);
  }
  return pages;
}

// Learn a field-to-field mapping from the other assignments. Restrict the
// outlier to a duplicated source and an existing field on the same record.
function mapping(n: ts.ObjectLiteralExpression, checker: ts.TypeChecker, r: Recorder) {
  const stat = r.metrics.invariant;
  if (stat.status === "disabled" || n.properties.length < 4) return;
  const pairs: {
    key: string;
    value: string;
    symbol: ts.Symbol;
    source: ts.Identifier;
    item: ts.PropertyAssignment;
  }[] = [];
  for (const item of n.properties) {
    if (ts.isSpreadAssignment(item) || (item.name && ts.isComputedPropertyName(item.name))) return;
    if (!ts.isPropertyAssignment(item) || !ts.isIdentifier(item.name)) continue;
    const a = unwrap(item.initializer);
    if (!ts.isPropertyAccessExpression(a) || !ts.isIdentifier(a.expression)) continue;
    const symbol = deref(checker, a.expression);
    if (symbol) pairs.push({ key: item.name.text, value: a.name.text, symbol, source: a.expression, item });
  }
  if (pairs.length < 4 || new Set(pairs.map((p) => p.key)).size !== pairs.length) return;
  stat.subjects++;
  for (const group of Map.groupBy(pairs, (p) => p.symbol).values()) {
    const same = group.filter((p) => p.key === p.value);
    if (same.length < 3 || same.length / group.length < 0.75) continue;
    stat.checks++;
    for (const p of group) {
      if (p.key === p.value || !same.some((o) => o.key === p.value)) continue;
      const type = checker.getNonNullableType(checker.getTypeAtLocation(p.source));
      if (!type.getProperty(p.key)) continue;
      r.emit({
        engine: "invariant",
        rule: "duplicate-field-source",
        priority: 70,
        evidence: "pattern",
        title: p.key + " reads " + p.value + " even though the source has both fields",
        subject: location(p.item, callerName(enclosing(p.item))),
        related: same.slice(0, 5).map((o) => location(o.item, o.key)),
        assumption: "This record appears to preserve field names. An intentional alias is possible.",
        witness: {
          record: p.source.text,
          field: p.key,
          reads: p.value,
          mirrored: same.length,
          total: group.length,
        },
      });
    }
  }
}

// A closed literal union and near-complete handling in a single switch
// provide positive evidence for the convention as well as the outlier.
function coverage(node: ts.SwitchStatement, checker: ts.TypeChecker, r: Recorder) {
  const clauses = node.caseBlock.clauses;
  const stat = r.metrics.invariant;
  if (stat.status === "disabled" || clauses.length < 4) return;
  const type = checker.getTypeAtLocation(node.expression);
  if (
    !type.isUnion() ||
    type.types.length < 5 ||
    type.types.length > 64 ||
    !type.types.every((x) => x.isStringLiteral())
  )
    return;
  stat.subjects++;
  const domain = new Set(type.types.map((x) => (x as ts.StringLiteralType).value));
  const cases = clauses.filter(ts.isCaseClause);
  if (cases.some((c) => !ts.isStringLiteralLike(c.expression))) return;
  const handled = new Set(cases.map((c) => (c.expression as ts.StringLiteralLike).text));
  if ([...handled].some((k) => !domain.has(k))) return;
  stat.checks++;
  const missing = [...domain].filter((key) => !handled.has(key));
  if (missing.length !== 1) return;
  const key = missing[0]!;
  const fallback = clauses.find(ts.isDefaultClause);
  const throws = fallback?.statements.some(ts.isThrowStatement) ?? false;
  r.emit({
    engine: "invariant",
    rule: "unhandled-variant",
    priority: throws ? 75 : fallback ? 51 : 70,
    evidence: "pattern",
    title: "Only " + JSON.stringify(key) + " lacks a case in this switch",
    assumption:
      "The other variants all have explicit cases. Check for an intentional fallback or an earlier guard.",
    subject: location(node, callerName(enclosing(node))),
    related: fallback ? [location(fallback, "default")] : [],
    witness: { missing: key, handled: [...handled].sort(), default: !!fallback, throws },
  });
}
export function patterns(p: Program, functions: Named[], r: Recorder) {
  const { checker } = p;
  const inv = r.metrics.invariant,
    flow = r.metrics.flow;
  const helpers = new Map<ts.Symbol, { f: Named; key: string }>();
  for (const f of functions) {
    const key = queryHelper(f, checker);
    if (key) helpers.set(f.symbol, { f, key });
  }
  const pages = destinations(p.files);
  const named = new Map<ts.Node, Named>(functions.map((f) => [f.fn, f]));
  for (const file of p.files) {
    const groups = new Map<ts.Node, Link[]>();
    visit(file, (n) => {
      if (ts.isObjectLiteralExpression(n)) mapping(n, checker, r);
      if (ts.isSwitchStatement(n)) coverage(n, checker, r);
      const expr = linkValue(n);
      if (!expr) return;
      let v = unwrap(expr);
      if (ts.isIdentifier(v)) {
        const d = deref(checker, v)?.valueDeclaration;
        if (
          d &&
          ts.isVariableDeclaration(d) &&
          ts.isVariableDeclarationList(d.parent) &&
          d.parent.flags & ts.NodeFlags.Const &&
          d.initializer
        )
          v = unwrap(d.initializer);
      }
      const call = ts.isCallExpression(v) ? v : undefined;
      const url = call ? call.arguments[0] : v;
      if (!url || !ts.isStringLiteralLike(url) || !/^\/(?!\/)[\w./-]*$/.test(url.text)) return;
      const fn = enclosing(n);
      if (!fn) return;
      const link: Link = { route: posix.normalize(url.text), loc: location(n, callerName(fn)) };
      if (call) {
        const arg = call.arguments[1],
          sym = deref(checker, call.expression);
        const h = sym && helpers.get(sym);
        if (!h || !arg || !ts.isIdentifier(arg) || call.arguments.length !== 2) return;
        const argument = deref(checker, arg);
        if (!argument) return;
        Object.assign(link, { helper: h.f, argument, key: h.key });
      }
      const list = groups.get(fn) ?? [];
      list.push(link);
      groups.set(fn, list);
    });
    for (const [enclosingFn, links] of groups) {
      const builder = named.get(enclosingFn);
      const bare = links.filter((x) => !x.helper);
      const wrapped = links.filter((x) => x.helper);
      if (inv.status === "ran") inv.subjects++;
      if (flow.status === "ran") flow.subjects++;
      for (const [arg, scoped] of Map.groupBy(wrapped, (x) => x.argument!)) {
        const position =
          builder?.fn.parameters.findIndex(
            (p) => ts.isIdentifier(p.name) && deref(checker, p.name) === arg,
          ) ?? -1;
        const caller = builder?.public && position >= 0 ? { name: builder.name, position } : null;
        for (const [helper, peers] of Map.groupBy(scoped, (x) => x.helper!)) {
          const key = peers[0]!.key!;
          const majority = peers.length >= 2 && peers.length / links.length >= 0.6;
          if (inv.status === "ran" && peers.length >= 2) inv.checks++;
          for (const [path, missing] of Map.groupBy(bare, (x) => x.route)) {
            const dests = pages.get(path);
            const dest = dests?.length === 1 ? dests[0]!.get(key) : undefined;
            const same = peers.find((x) => x.route === path);
            const first = missing[0]!.loc;
            const witness = {
              route: path,
              key,
              argument: arg.name,
              helper: helper.name,
              wrapped: peers.length,
              links: links.length,
              lines: missing.map((x) => x.loc.line),
              sameRoute: !!same,
            };
            if (flow.status === "ran") flow.checks += missing.length;
            const example = same ?? peers[0]!;
            const trace = [...missing.slice(1).map((x) => x.loc), example.loc, helper.loc];
            // Merge corroborating observations into one actionable route.
            if (dest && (same || peers.length >= 2) && flow.status === "ran") {
              r.emit({
                engine: "flow",
                rule: "missing-route-context",
                basis: "corroborated",
                priority: same ? 94 : 90,
                evidence: "pattern",
                subject: first,
                related: [...trace, dest],
                title: path + " reads " + key + " but these links omit it",
                assumption:
                  "A destination that reads this key may need the same explicit context. Check fallback selection.",
                witness: { ...witness, majority, destination: dest.path, caller },
              });
            } else if (majority && inv.status === "ran") {
              r.emit({
                engine: "invariant",
                rule: "inconsistent-link-context",
                priority: same ? 72 : 40,
                evidence: "pattern",
                subject: first,
                related: trace,
                title: "An exception to the " + helper.name + " link pattern for " + path,
                assumption:
                  "Most links here preserve this argument. Verify whether this destination needs it.",
                witness,
              });
            }
          }
        }
      }
    }
  }
}
