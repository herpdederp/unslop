import ts from "typescript";
import { canonical, digest, unique } from "../core.js";
import { numberValue, ownNodes, type Named } from "./syntax.js";
import type { Data } from "./model.js";

// A deliberately closed subset. No mock object is invented for an unknown
// interface, callback, generic constraint or imported opaque type.
export type Shape =
  | { kind: "number" | "string" | "boolean" | "undefined" }
  | { kind: "constant"; value: string | number | boolean | null }
  | { kind: "array"; item: Shape }
  | { kind: "tuple" | "union"; items: Shape[] }
  | { kind: "object"; fields: { name: string; optional: boolean; value: Shape }[] };
export type Arg = { name: string; shape: Shape; optional: boolean; defaulted: boolean };
export type Domain = {
  params: Arg[];
  output?: Shape;
  strings: string[];
  numbers: number[];
  stateCompatible?: boolean;
};
const unsupported =
  ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never | ts.TypeFlags.TypeParameter;
const unsafe = (s: string) => ["__proto__", "constructor", "prototype"].includes(s);
function describe(checker: ts.TypeChecker, root: ts.Type): Shape | undefined {
  let budget = 140;
  function shape(type: ts.Type, depth: number): Shape | undefined {
    if (--budget < 0 || depth > 6 || type.flags & unsupported) return;
    if (type.flags & ts.TypeFlags.Null) return { kind: "constant", value: null };
    if (type.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return { kind: "undefined" };
    if (type.isLiteral())
      return typeof type.value === "object" ? undefined : { kind: "constant", value: type.value };
    if (type.flags & ts.TypeFlags.BooleanLiteral)
      return { kind: "constant", value: checker.typeToString(type) === "true" };
    if (type.flags & ts.TypeFlags.Boolean) return { kind: "boolean" };
    if (type.flags & ts.TypeFlags.String) return { kind: "string" };
    if (type.flags & ts.TypeFlags.Number) return { kind: "number" };
    if (type.isUnion() || checker.isTupleType(type)) {
      const members = type.isUnion() ? type.types : checker.getTypeArguments(type as ts.TypeReference);
      if (!members.length || members.length > 48) return;
      const list = members.map((t) => shape(t, depth + 1));
      if (list.some((s) => !s)) return;
      const items = list as Shape[];
      if (type.isUnion())
        items.sort((a, b) => (canonical(a) < canonical(b) ? -1 : canonical(a) === canonical(b) ? 0 : 1));
      return { kind: type.isUnion() ? "union" : "tuple", items };
    }
    if (!(type.flags & ts.TypeFlags.Object) && !type.isIntersection()) return;
    if (checker.isArrayType(type)) {
      const item = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      const nested = item && shape(item, depth + 1);
      return nested ? { kind: "array", item: nested } : undefined;
    }
    if (
      type.getCallSignatures().length ||
      type.getConstructSignatures().length ||
      type.getStringIndexType() ||
      type.getNumberIndexType() ||
      type.isClass()
    )
      return;
    const props = type.getProperties();
    if (!props.length || props.length > 32) return;
    const fields = [];
    for (const prop of props) {
      if (unsafe(prop.name) || prop.name.startsWith("__@")) return;
      const value = shape(checker.getTypeOfSymbol(prop), depth + 1);
      const optional = !!(prop.flags & ts.SymbolFlags.Optional);
      if (!value) return;
      fields.push({ name: prop.name, optional, value });
    }
    return {
      kind: "object",
      fields: fields.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    };
  }
  return shape(root, 0);
}
export function domain(f: Named, checker: ts.TypeChecker): Domain | undefined {
  if (!f.fn.parameters.length || f.fn.parameters.length > 6 || f.fn.typeParameters?.length) return;
  const params: Arg[] = [];
  for (const p of f.fn.parameters) {
    if (p.dotDotDotToken || p.name.getText() === "this") return;
    const type = checker.getTypeAtLocation(p);
    const shape = describe(checker, type);
    if (!shape || shape.kind === "undefined") return;
    params.push({
      name: ts.isIdentifier(p.name) ? p.name.text : "input",
      shape,
      optional: !!(p.questionToken || p.initializer),
      defaulted: !!p.initializer,
    });
  }
  const numbers: number[] = [],
    strings: string[] = [];
  ownNodes(f.fn, (n) => {
    if (ts.isBinaryExpression(n) && /^(?:[<>]=?|[!=]==?)$/.test(n.operatorToken.getText())) {
      for (const part of [n.left, n.right]) {
        const val = numberValue(part);
        if (val !== undefined && Number.isFinite(val) && Math.abs(val) < 100000)
          numbers.push(val - 1, val, val + 1);
        if (ts.isStringLiteralLike(part) && part.text.length < 64) strings.push(part.text);
      }
    }
    if (ts.isCaseClause(n) && ts.isStringLiteralLike(n.expression) && n.expression.text.length < 64)
      strings.push(n.expression.text);
  });
  const sig = checker.getSignatureFromDeclaration(f.fn);
  const returnType = sig && checker.getAwaitedType(checker.getReturnTypeOfSignature(sig));
  const output = f.fn.type && returnType ? describe(checker, returnType) : undefined;
  const state = checker.getTypeAtLocation(f.fn.parameters[0]!);
  const stateCompatible =
    !!returnType &&
    !(returnType.flags & unsupported) &&
    params.length === 2 &&
    (checker.isTypeAssignableTo(returnType, state) || checker.isTypeAssignableTo(state, returnType));
  return {
    params,
    output,
    stateCompatible,
    strings: unique(strings).slice(0, 32),
    numbers: unique(numbers).slice(0, 36),
  };
}
export function accepts(shape: Shape, x: unknown): boolean {
  switch (shape.kind) {
    case "undefined":
      return x === undefined;
    case "constant":
      return shape.value === x;
    case "union":
      return shape.items.some((t) => accepts(t, x));
    case "array":
      return Array.isArray(x) && x.every((v) => accepts(shape.item, v));
    case "tuple":
      return (
        Array.isArray(x) && shape.items.length === x.length && shape.items.every((t, i) => accepts(t, x[i]))
      );
    case "object":
      return (
        typeof x === "object" &&
        x !== null &&
        !Array.isArray(x) &&
        shape.fields.every((f) =>
          Object.hasOwn(x, f.name) ? accepts(f.value, (x as Record<string, unknown>)[f.name]) : f.optional,
        )
      );
    default:
      return typeof x === shape.kind;
  }
}
const numeric = [
  1, 0, -1, 2, 10, 0.5, 99, 100, 101, 59, 60, 23, 24, 7, 28, 30, 31, 365, -0.01, 1.25, 12.5, 0.1, 1000,
];
const strings = [
  "a",
  "",
  " ",
  "ABC",
  "0",
  "1",
  "abc ",
  "A  B",
  " - ",
  "foo-bar",
  "null",
  "a@b.invalid",
  "\\",
  "/",
  "x+y",
  "é",
  "a,b",
  "a/b",
  "a.b",
  "a_b",
  "01",
  "00",
  "  x\\ny  ",
  "A\u00a0B",
  "2.5",
  "NaN",
  "123456",
  "a:b",
  "😀",
  "  a   b ",
  "10:30",
  "12/31/2025",
];
const dates = [
  "2026-01-01",
  "2026-02-28",
  "2024-02-29",
  "2026-12-31",
  "2026-03-01",
  "2000-02-29",
  "2026-01-01T00:00:00Z",
  "2026-03-08",
  "2026-11-01",
  "2026-01-01T23:59:59Z",
  "2025-02-29",
  "2026-02-30",
  "2026-13-01",
];
function pick<T>(values: T[], index: number): T {
  return values[index % values.length]!;
}
function sample(s: Shape, name: string, index: number, d: Domain): Data | undefined {
  switch (s.kind) {
    case "undefined":
      return undefined;
    case "constant":
      return s.value;
    case "number":
      return pick([...numeric.slice(0, 6), ...d.numbers, ...numeric.slice(6)], index);
    case "string": {
      const prefix = /date|time|day|start|end|stamp|(?:ed|s)At$|^at$|iso/i.test(name)
        ? dates
        : /(?:^id$|Id$|Key$|^key$)/.test(name)
          ? ["item-1", "item-2", "item-3"]
          : /(?:^email$|Email$)/.test(name)
            ? ["x@example.invalid", "Y@example.invalid"]
            : /^(?:url|href|path)$/i.test(name)
              ? ["/test", "/other?p=1", "https://example.invalid"]
              : [];
      return pick([...prefix, ...d.strings, ...strings, ...dates], index);
    }
    case "boolean":
      return index % 2 === 0;
    case "union": {
      const variants = s.items.filter((t) => t.kind !== "undefined");
      return variants.length
        ? sample(pick(variants, index), name, Math.floor(index / variants.length), d)
        : undefined;
    }
    case "tuple":
      return s.items.map((v, i) => sample(v, name, index + i, d) ?? null);
    case "array": {
      const length = pick([2, 0, 1, 3, 2, 4], index);
      return Array.from({ length }, (_, i) => sample(s.item, name, index + i, d) ?? null);
    }
    case "object": {
      const fields: [string, Data][] = [];
      for (const [i, f] of s.fields.entries()) {
        if (f.optional && (index === 0 || (index + i) % 4 === 1)) continue;
        const value = sample(f.value, f.name, index + (index > 2 ? i : 0), d);
        if (value !== undefined) fields.push([f.name, value]);
      }
      return Object.fromEntries(fields);
    }
  }
}
function compact(x: Data) {
  return JSON.stringify(x).length <= 8192;
}
export function samples(d: Domain, budget: number, seed: number) {
  const rows = new Map<string, Data[]>();
  const { params } = d;
  // A fixed prefix covers defaults and common edges. The seed permutes later interactions.
  const add = (indices: number[], length = params.length) => {
    if (rows.size >= budget) return;
    const row = params.slice(0, length).map((p, i) => sample(p.shape, p.name, indices[i]!, d));
    if (!row.every((v, i) => v !== undefined && accepts(params[i]!.shape, v))) return;
    if (compact(row as Data[])) rows.set(canonical(row), row as Data[]);
  };
  const base = params.map(() => 0);
  add(base);
  for (let n = params.length; n > 0 && params[n - 1]!.optional; n--) add(base, n - 1);
  for (let j = 1; j <= Math.min(10, budget); j++) {
    for (let i = 0; i < params.length; i++) add(base.with(i, j));
    add(params.map(() => j));
  }
  let rand = seed || 1;
  for (let i = 0; rows.size < budget && i < budget * 3; i++) {
    if (i % 2 === 0) add(params.map((_, j) => 11 + i / 2 + j));
    add(
      params.map(() => {
        rand ^= rand << 13;
        rand ^= rand >>> 17;
        rand ^= rand << 5;
        return (rand >>> 0) % 97;
      }),
    );
  }
  return [...rows.values()];
}
export function signature(d: Domain) {
  return digest(d.params.map((p) => [p.shape, p.optional]));
}
