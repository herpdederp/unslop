import { canonical } from "../core.js";
import { jsonData, record } from "./json-config.js";

export type Ratchet = {
  direction: "added" | "tightened" | "unchanged" | "loosened";
  before?: number;
  after: number;
};
type Part = { form: "number" | "map" | "list"; total: number; kind?: string; values: Map<string, number> };
type Measurement = { form: string; total: number; parts: Part[] };

const allowance = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const totalKeys =
  /^(?:total|count|totalCount|bytes|maxBytes|sizeBytes|limit|max|budget|allowed|errors|violations|cycles)$/;
const collections =
  /^(?:counts|byFile|byRule|byPackage|files|entries|items|exceptions|allowlist|errors|violations|cycles|budgets|limits)$/;

// A named violation contributes one item, or its explicit count. Line and
// column numbers locate the violation and never add to the allowance.
function listEntry(item: unknown, cycles: boolean) {
  if (typeof item === "string" && item.trim()) return { id: item, kind: "name", weight: 1 };
  if (cycles && Array.isArray(item) && item.length && item.every((v) => typeof v === "string" && v.trim()))
    return { id: canonical(item), kind: "cycle", weight: 1 };
  if (!record(item)) return;
  const { count, ...identity } = item;
  if (!["file", "path", "id", "fingerprint"].some((key) => Object.hasOwn(identity, key))) return;
  for (const [key, v] of Object.entries(identity)) {
    if (key === "line" || key === "column") {
      if (!allowance(v)) return;
    } else if (
      !/^(?:file|path|id|fingerprint|rule|ruleId|message|code)$/.test(key) ||
      typeof v !== "string" ||
      !v.trim()
    )
      return;
  }
  if (count !== undefined && !allowance(count)) return;
  return { id: canonical(identity), kind: count === undefined ? "entry" : "count", weight: count ?? 1 };
}

// Preserve identities separately from totals. A new exception or a higher
// allowance on one file must not be paid for by dropping a different one.
function measure(data: unknown, key?: string, files = false): Part | undefined {
  if (allowance(data)) return { form: "number", total: data, values: new Map([["", data]]) };
  const values = new Map<string, number>();
  let total = 0,
    kind: string | undefined;
  if (Array.isArray(data)) {
    for (const item of data) {
      const entry = listEntry(item, key === undefined || key === "cycles");
      if (!entry || (kind && kind !== entry.kind) || values.has(entry.id)) return;
      values.set(entry.id, entry.weight);
      kind = entry.kind;
      total += entry.weight;
    }
    if (allowance(total)) return { form: "list", total, kind, values };
    return;
  }
  if (!record(data)) return;
  function collect(map: Record<string, unknown>, path: string[]): boolean {
    for (const [name, value] of Object.entries(map)) {
      if (!name.trim()) return false;
      if (record(value)) {
        // Only an explicitly named collection or a rule -> file map
        // establishes the units. Keep unknown lower bounds protected.
        if (files && /^(?:coverage|minimum|min|thresholds?|version|schemaVersion|total)$/i.test(name))
          return false;
        if (!collect(value, [...path, name])) return false;
      } else {
        if (!allowance(value) || (files && !/[/\\]|\.[a-z0-9]+$/i.test(name))) return false;
        const depth = String(path.length);
        if (kind && kind !== depth) return false;
        kind = depth;
        values.set(canonical([...path, name]), value);
        total += value;
      }
    }
    return true;
  }
  if (collect(data, []) && allowance(total)) return { form: "map", total, kind, values };
  return;
}

// Require a known, lower-is-stricter unit. Do not infer polarity for
// arbitrary JSON numbers such as minimum coverage, versions or dates.
export function measureBaseline(text: string, allowEmptyMap = false): Measurement | undefined {
  const data = jsonData(text);
  if (!record(data)) {
    const part = measure(data);
    if (part) return { form: part.form, total: part.total, parts: [part] };
    return;
  }
  const { version, schemaVersion, $schema, generatedAt, ...fields } = data;
  if (
    (version !== undefined && !allowance(version) && typeof version !== "string") ||
    (schemaVersion !== undefined && !allowance(schemaVersion) && typeof schemaVersion !== "string") ||
    ($schema !== undefined && typeof $schema !== "string") ||
    (generatedAt !== undefined && typeof generatedAt !== "string")
  )
    return;
  const schema = canonical({ version, schemaVersion, $schema });
  const keys = Object.keys(fields).sort();
  // Only another recognized file map can establish the units of an
  // empty map. A metadata-only object is still an unknown schema.
  if (!keys.length && Object.keys(data).length) return;
  if (!keys.length || !keys.every((k) => totalKeys.test(k) || collections.test(k))) {
    const map = measure(fields, undefined, true);
    if (map && (map.values.size || allowEmptyMap))
      return { form: schema + "/files", total: map.total, parts: [map] };
    return;
  }
  const forms: string[] = [];
  const parts: Part[] = [];
  let total: number | undefined;
  for (const key of keys) {
    const part = measure(fields[key], key);
    if (!part || !(part.form === "number" ? totalKeys : collections).test(key)) return;
    // A total alongside a breakdown describes the same allowances twice.
    // If the views disagree, the file needs ordinary protected review.
    if (total !== undefined && total !== part.total) return;
    total = part.total;
    forms.push(key + "/" + part.form);
    parts.push(part);
  }
  if (total !== undefined) return { form: schema + "/" + forms.join(","), total, parts };
  return;
}

type Bound = { part: number; key: string; limit?: number };
export type AllowanceWatch = { form: string; kinds: (string | undefined)[]; raised: Bound[] };

function compareAllowances(before: string, after: string) {
  const prior = measureBaseline(before, true),
    next = measureBaseline(after, true);
  if (!prior || !next || prior.form !== next.form) return;
  if (prior.form.endsWith("/files") && !prior.parts[0]!.values.size && !next.parts[0]!.values.size) return;
  const raised: Bound[] = [];
  let lower = false;
  const breakdown = next.parts.some((p) => p.form !== "number");
  for (const [i, part] of next.parts.entries()) {
    const old = prior.parts[i]!;
    if (old.kind && part.kind && old.kind !== part.kind) return;
    if (breakdown && part.form === "number") continue;
    for (const [name, amount] of part.values) {
      const was = old.values.get(name);
      if (was === undefined || amount > was) raised.push({ part: i, key: name, limit: was });
      else if (amount < was) lower = true;
    }
    for (const name of old.values.keys()) if (!part.values.has(name)) lower = true;
  }
  const ratchet: Ratchet = {
    direction: raised.length ? "loosened" : lower ? "tightened" : "unchanged",
    before: prior.total,
    after: next.total,
  };
  return {
    ratchet,
    watch: { form: next.form, kinds: next.parts.map((p, i) => p.kind ?? prior.parts[i]!.kind), raised },
  };
}

// Each finding owns only the increases in its landing. A later addition
// elsewhere opens its own finding and cannot keep an unrelated one open.
export function watchAllowances(before: string, after: string) {
  return compareAllowances(before, after)?.watch;
}

export function allowanceStatus(watch: AllowanceWatch, current?: Measurement) {
  if (
    !current ||
    watch.form !== current.form ||
    current.parts.some((p, i) => p.kind && watch.kinds[i] && p.kind !== watch.kinds[i])
  )
    return "unknown";
  for (const { part, key, limit } of watch.raised) {
    const value = current.parts[part]!.values.get(key);
    if (value !== undefined && (limit === undefined || value > limit)) return "outstanding";
  }
  return "resolved";
}

export function ratchetChange(before?: string, after?: string): Ratchet | undefined {
  if (after === undefined) return;
  if (before !== undefined) return compareAllowances(before, after)?.ratchet;
  const next = measureBaseline(after);
  if (next) return { direction: "added", after: next.total };
  return;
}

export function ratchetReason(r: Ratchet) {
  if (r.direction === "added")
    return "Baseline added with an initial allowance of " + r.after + ". Verify the starting point.";
  if (r.direction === "unchanged") return "Baseline allowances unchanged at " + r.after + ".";
  if (r.direction === "loosened" && r.after <= r.before!)
    return (
      "Baseline loosened. An allowance increased or a new entry appeared. The total " +
      (r.after === r.before ? "stayed at " + r.after : "fell from " + r.before + " to " + r.after) +
      "."
    );
  if (r.direction === "tightened" && r.before === r.after)
    return "Baseline tightened. An entry was removed with the total unchanged at " + r.after + ".";
  return "Baseline " + r.direction + " from " + r.before + " to " + r.after + ".";
}
