import ts from "typescript";
import { canonical, digest, unique } from "../core.js";
import { numberValue, ownNodes, type Named } from "./syntax.js";
import type { Data } from "./model.js";

// The generator may choose a sound subset of an input type. Return checks
// must understand the complete type. A narrowed generator is never an oracle.
export type Shape =
  | { kind: "number" | "string" | "boolean" | "undefined" | "json" }
  | { kind: "constant"; value: string | number | boolean | null }
  | { kind: "array"; item: Shape }
  | { kind: "dictionary"; item: Shape; numeric: boolean }
  | { kind: "tuple" | "union"; items: Shape[] }
  | { kind: "object"; fields: { name: string; optional: boolean; value: Shape }[] };
export type Arg = { name: string; shape: Shape; optional: boolean; defaulted: boolean; opaque?: boolean };
export type Domain = {
  params: Arg[];
  output?: Shape;
  strings: string[];
  numbers: number[];
  stateCompatible?: boolean;
  partial?: boolean;
  literalOnly?: boolean;
  rest?: boolean;
  overloads?: Domain[];
};
export type Problem = { reason: string; parameter?: string };
const unsupported =
  ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never | ts.TypeFlags.TypeParameter;
const unsafe = (s: string) => ["__proto__", "constructor", "prototype"].includes(s);
function describe(checker: ts.TypeChecker, root: ts.Type, issues?: Set<string>): Shape | undefined {
  let budget = 140;
  const input = !!issues;
  const fail = (why: string) => {
    issues?.add(why);
    return undefined;
  };
  function shape(type: ts.Type, depth: number): Shape | undefined {
    if (--budget < 0 || depth > 6) return fail("type-depth-or-size");
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const constraint = checker.getBaseConstraintOfType(type);
      if (!input || !constraint || constraint === type) return fail("unbound-generic");
      issues.add("generic-constraint");
      return shape(constraint, depth + 1);
    }
    if (type.flags & ts.TypeFlags.Unknown) {
      if (!input) return;
      issues.add("unknown-json-subset");
      return { kind: "json" };
    }
    if (type.flags & ts.TypeFlags.Any)
      return fail(
        (type as { intrinsicName?: string }).intrinsicName === "error" ? "unresolved-type" : "any",
      );
    if (type.flags & ts.TypeFlags.Never) return fail("never");
    if (type.flags & ts.TypeFlags.Null) return { kind: "constant", value: null };
    if (type.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return { kind: "undefined" };
    if (type.isLiteral())
      return typeof type.value === "object" ? fail("bigint") : { kind: "constant", value: type.value };
    if (type.flags & ts.TypeFlags.BooleanLiteral)
      return { kind: "constant", value: checker.typeToString(type) === "true" };
    if (type.flags & ts.TypeFlags.Boolean) return { kind: "boolean" };
    if (type.flags & ts.TypeFlags.String) return { kind: "string" };
    if (type.flags & ts.TypeFlags.Number) return { kind: "number" };
    if (type.isUnion() || checker.isTupleType(type)) {
      const members = type.isUnion() ? type.types : checker.getTypeArguments(type as ts.TypeReference);
      if (!members.length || (members.length > 48 && (!input || !type.isUnion())))
        return fail("variant-count");
      if (members.length > 48) issues?.add("variant-count");
      const items: Shape[] = [];
      if (!type.isUnion()) {
        const flags = ((type as ts.TypeReference).target as ts.TupleType).elementFlags;
        if (flags?.some((flag) => flag !== ts.ElementFlags.Required)) return fail("variadic-tuple");
      }
      for (const member of members.slice(0, 48)) {
        const choice = shape(member, depth + 1);
        if (choice) items.push(choice);
        else if (!type.isUnion() || !input) return;
        else issues.add("partial-union");
      }
      if (
        !items.length ||
        (input && items.every((s) => s.kind === "undefined") && members.length > items.length)
      )
        return;
      if (type.isUnion())
        items.sort((a, b) => (canonical(a) < canonical(b) ? -1 : canonical(a) === canonical(b) ? 0 : 1));
      return { kind: type.isUnion() ? "union" : "tuple", items };
    }
    if (!(type.flags & ts.TypeFlags.Object) && !type.isIntersection()) return fail("non-json-type");
    if (checker.isArrayType(type)) {
      const item = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      const nested = item && shape(item, depth + 1);
      return nested ? { kind: "array", item: nested } : fail("array-element");
    }
    if (type.getCallSignatures().length || type.getConstructSignatures().length) return fail("callable");
    if (type.isClass()) return fail("class-instance");
    const props = type.getProperties();
    const index = type.getStringIndexType() ?? type.getNumberIndexType();
    if (index) {
      if (
        props.length ||
        (type.getStringIndexType() &&
          type.getNumberIndexType() &&
          type.getStringIndexType() !== type.getNumberIndexType())
      )
        return fail("mixed-index");
      const item = shape(index, depth + 1);
      if (!item) return fail("dictionary-value");
      return { kind: "dictionary", item, numeric: !type.getStringIndexType() };
    }
    if (!props.length || props.length > 128 || (!input && props.length > 32)) return fail("object-size");
    const fields = [];
    for (const prop of props) {
      const optional = !!(prop.flags & ts.SymbolFlags.Optional);
      if (input && optional && (depth >= 4 || budget < 4 || fields.length >= 24)) {
        issues.add("bounded-optional");
        continue;
      }
      if (unsafe(prop.name) || prop.name.startsWith("__@")) return fail("unsafe-field");
      const value = shape(checker.getTypeOfSymbol(prop), depth + 1);
      if (!value) {
        if (input && optional) {
          issues.add("omitted-optional-field");
          continue;
        }
        return;
      }
      fields.push({ name: prop.name, optional, value });
    }
    return {
      kind: "object",
      fields: fields.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    };
  }
  return shape(root, 0);
}
function parameters(fn: ts.SignatureDeclaration, checker: ts.TypeChecker, problems: Problem[]) {
  const params: Arg[] = [];
  let literalOnly = false,
    rest = false;
  if (fn.parameters.length > 8) {
    literalOnly = true;
    problems.push({ reason: "parameter-count" });
  }
  if (fn.typeParameters?.length) problems.push({ reason: "generic" });
  for (const [i, p] of fn.parameters.entries()) {
    const name = ts.isIdentifier(p.name) ? p.name.text : "input" + i;
    const issues = new Set<string>();
    const optional = !!(p.questionToken || p.initializer);
    const type = checker.getTypeAtLocation(p);
    const shape = describe(checker, type, issues);
    if (p.dotDotDotToken) {
      rest = true;
      if (shape?.kind !== "array") {
        issues.add("rest-tuple");
        literalOnly = true;
      }
    }
    if (p.name.getText() === "this") {
      issues.add("explicit-this");
      literalOnly = true;
    }
    if (!shape || shape.kind === "undefined") {
      if (!optional || !fn.parameters.slice(i + 1).every((arg) => arg.questionToken || arg.initializer)) {
        literalOnly = true;
      } else issues.add("omitted-optional-parameter");
    }
    for (const reason of issues) problems.push({ reason, parameter: name });
    const opaque = !shape && !["callable", "class-instance", "never", "bigint"].some((s) => issues.has(s));
    params.push({
      name,
      shape: shape ?? { kind: "undefined" },
      optional,
      defaulted: !!p.initializer,
      opaque,
    });
  }
  return { params, rest, literalOnly };
}

export function domain(f: Named, checker: ts.TypeChecker, problems: Problem[] = []): Domain {
  const { params, rest, literalOnly } = parameters(f.fn, checker, problems);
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
  const state = f.fn.parameters[0] && checker.getTypeAtLocation(f.fn.parameters[0]);
  const stateCompatible =
    !!returnType &&
    !(returnType.flags & unsupported) &&
    params.length === 2 &&
    !!state &&
    !problems.length &&
    !rest &&
    (checker.isTypeAssignableTo(returnType, state) || checker.isTypeAssignableTo(state, returnType));
  const boundaries = {
    strings: unique(strings).slice(0, 32),
    numbers: unique(numbers).slice(0, 36),
  };
  // A broad implementation signature can accept combinations absent from
  // every public overload. Generate each declared signature independently.
  const signatures = f.symbol.declarations?.filter(ts.isFunctionDeclaration).filter((d) => !d.body) ?? [];
  if (signatures.length) {
    problems.push({ reason: "overloaded" });
    if (signatures.length > 12) problems.push({ reason: "overload-limit" });
    const overloads = signatures.slice(0, 12).map((fn) => ({
      ...parameters(fn, checker, problems),
      ...boundaries,
      partial: true,
    }));
    return {
      params,
      rest,
      ...boundaries,
      overloads,
      partial: true,
      output,
      literalOnly: overloads.every((s) => s.literalOnly),
    };
  }
  return {
    params,
    output,
    stateCompatible,
    partial: problems.length > 0,
    literalOnly,
    rest,
    ...boundaries,
  };
}
export function accepts(shape: Shape, x: unknown): boolean {
  switch (shape.kind) {
    case "json":
      return x !== undefined;
    case "dictionary":
      return (
        typeof x === "object" &&
        x !== null &&
        !Array.isArray(x) &&
        Object.entries(x).every(
          ([k, v]) => (!shape.numeric || String(Number(k)) === k) && accepts(shape.item, v),
        )
      );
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
    case "json":
      return pick<Data>([null, 1, "", false, {}, [], { value: "a" }, [1], "x", 0, true], index);
    case "dictionary": {
      const entries: [string, Data][] = [];
      const keys = s.numeric ? ["0", "1", "-1"] : ["key", "other", "0"];
      for (const [j, k] of keys.slice(0, index % 4).entries()) {
        const value = sample(s.item, k, index + j, d);
        if (value !== undefined) entries.push([k, value]);
      }
      return Object.fromEntries(entries);
    }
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
  if (d.literalOnly) return [];
  if (d.overloads) {
    const rows = new Map<string, Data[]>();
    const parts = d.overloads.map((part) => samples(part, budget, seed));
    for (let i = 0; i < budget && rows.size < budget; i++) {
      for (const part of parts) {
        const row = part[i];
        if (row && rows.size < budget) rows.set(JSON.stringify(row), row);
      }
    }
    return [...rows.values()];
  }
  if (!d.params.length) return [[]];
  const rows = new Map<string, Data[]>();
  const { params } = d;
  // A fixed prefix covers defaults and common edges. The seed permutes later interactions.
  const add = (indices: number[], length = params.length) => {
    if (rows.size >= budget) return;
    const row = params.slice(0, length).map((p, i) => sample(p.shape, p.name, indices[i]!, d));
    if (!row.every((v, i) => v !== undefined && accepts(params[i]!.shape, v))) return;
    const args = (
      d.rest && Array.isArray(row.at(-1)) ? [...row.slice(0, -1), ...(row.at(-1) as Data[])] : row
    ) as Data[];
    if (compact(args)) rows.set(JSON.stringify(args), args);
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
export function allows(d: Domain, row: Data[], generated = false): boolean {
  if (d.overloads)
    return d.overloads.some((part) => (!generated || !part.literalOnly) && allows(part, row, generated));
  if (!d.rest && row.length > d.params.length) return false;
  return d.params.every((p, i) =>
    d.rest && i === d.params.length - 1
      ? (d.literalOnly && p.opaque) || accepts(p.shape, row.slice(i))
      : i < row.length
        ? (d.literalOnly && p.opaque) || accepts(p.shape, row[i])
        : p.optional,
  );
}
// An actual call can instantiate an otherwise abstract signature. Use only a
// complete instantiation, and never use it as an inferred output contract.
export function concreteParameters(checker: ts.TypeChecker, call: ts.CallExpression) {
  const sig = checker.getResolvedSignature(call);
  if (
    !sig ||
    !sig.parameters.length ||
    sig.parameters.length > 8 ||
    sig.parameters.length !== call.arguments.length
  )
    return;
  const params: Arg[] = [];
  for (const param of sig.parameters) {
    const decl = param.valueDeclaration;
    if (!decl || !ts.isParameter(decl) || decl.dotDotDotToken) return;
    const shape = describe(checker, checker.getTypeOfSymbolAtLocation(param, call));
    if (!shape || shape.kind === "undefined") return;
    params.push({ name: param.name, shape, optional: false, defaulted: false });
  }
  return params;
}
export function signature(d: Domain) {
  return digest(d.params.map((p) => [p.shape, p.optional]));
}
