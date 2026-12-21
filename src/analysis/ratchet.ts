import { canonical } from "../core.js";
import { jsonData, record } from "./json-config.js";

export type Ratchet = {
  direction: "added" | "tightened" | "unchanged" | "loosened";
  before?: number;
  after: number;
};
type Measurement = { form: string; total: number; kind?: string; lists?: Record<string, string> };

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

// Only sum comparable allowance counts. In particular, a list of numbers
// could encode either individual budgets or the identities of exceptions.
function measure(data: unknown, key?: string): Measurement | undefined {
  if (allowance(data)) return { form: "number", total: data };
  if (Array.isArray(data)) {
    const identities = new Set<string>();
    let total = 0,
      kind: string | undefined;
    for (const item of data) {
      const entry = listEntry(item, key === "cycles");
      if (!entry || (kind && kind !== entry.kind) || identities.has(entry.id)) return;
      identities.add(entry.id);
      kind = entry.kind;
      total += entry.weight;
    }
    if (allowance(total)) return { form: "list", total, kind };
    return;
  }
  if (record(data)) {
    const values = Object.values(data);
    if (values.every(allowance)) {
      const total = values.reduce((sum, n) => sum + n, 0);
      if (allowance(total)) return { form: "map", total };
    }
  }
  return;
}

// Require a known, lower-is-stricter unit. Do not infer polarity for
// arbitrary JSON numbers such as minimum coverage, versions or dates.
function baseline(text: string): Measurement | undefined {
  const data = jsonData(text);
  if (!record(data)) return measure(data);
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
  if (!keys.length) return;
  if (keys.every((k) => /[/\\]|\.[a-z0-9]+$/i.test(k))) {
    const map = measure(fields);
    if (map) return { form: schema + "/files", total: map.total };
    return;
  }
  const forms: string[] = [];
  const lists: Record<string, string> = {};
  let total: number | undefined;
  for (const key of keys) {
    const part = measure(fields[key], key);
    if (!part || !(part.form === "number" ? totalKeys : collections).test(key)) return;
    if (part.kind) lists[key] = part.kind;
    // A total alongside a breakdown describes the same allowances twice.
    // If the views disagree, the file needs ordinary protected review.
    if (total !== undefined && total !== part.total) return;
    total = part.total;
    forms.push(key + "/" + part.form);
  }
  if (total !== undefined) return { form: schema + "/" + forms.join(","), total, lists };
  return;
}

export function ratchetChange(before?: string, after?: string): Ratchet | undefined {
  if (after === undefined) return;
  const next = baseline(after);
  if (!next) return;
  if (before === undefined) return { direction: "added", after: next.total };
  const prior = baseline(before);
  if (!prior || prior.form !== next.form) return;
  if (prior.kind && next.kind && prior.kind !== next.kind) return;
  for (const [key, kind] of Object.entries(prior.lists ?? {}))
    if (next.lists?.[key] && next.lists[key] !== kind) return;
  return {
    direction: next.total > prior.total ? "loosened" : next.total < prior.total ? "tightened" : "unchanged",
    before: prior.total,
    after: next.total,
  };
}

export function ratchetReason(r: Ratchet) {
  if (r.direction === "added")
    return "Baseline added with an initial allowance of " + r.after + ". Verify the starting point.";
  if (r.direction === "unchanged")
    return "Baseline total unchanged at " + r.after + ". Check for redistributed allowances.";
  return "Baseline " + r.direction + " from " + r.before + " to " + r.after + ".";
}
