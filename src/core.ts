import { createHash, createHmac, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { posix } from "node:path";
import { braceExpand, minimatch } from "minimatch";
import { z } from "zod";

export const DAY = 86_400_000;
export class LineError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 422,
  ) {
    super(code);
  }
}
export function requireThat(ok: unknown, code: string, status?: number): asserts ok {
  if (!ok) throw new LineError(code, status);
}
export const id = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s));
export const githubId = z.string().regex(/^[1-9][0-9]{0,19}$/);
export const gitSha = z.string().regex(/^[a-f0-9]{40}$/);
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const instant = z.int().nonnegative();
export const reason = z.string().trim().min(1).max(4000);
export const filePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (s) =>
      posix.normalize(s) === s &&
      !posix.isAbsolute(s) &&
      !/[\0-\x1f\\:*?"<>|]/.test(s) &&
      s
        .split("/")
        .every(
          (p) =>
            p !== "" &&
            !/[ .]$/.test(p) &&
            !/^(?:\.git|\.?git~\d+|con|prn|aux|nul|com\d|lpt\d)(?:$|\.)/i.test(p),
        ),
    "unsafe path",
  );
export const nonce = () => randomBytes(24).toString("hex");
export const sha256 = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
export const mac = (secret: string, v: string | Uint8Array) =>
  createHmac("sha256", secret).update(v).digest("hex");
export function equalSecret(a: string, b: string) {
  const left = Buffer.from(a),
    right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
// Canonicalize JSON objects independently of PostgreSQL JSONB key order.
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    requireThat(typeof v !== "number" || Number.isFinite(v), "non-finite-number");
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((key) => [key, (v as Record<string, unknown>)[key]]),
      );
    }
    return v;
  });
}
export const digest = (value: unknown) => sha256(canonical(value));
export function signed(key: string, value: unknown, signature: string): boolean {
  try {
    return verify(null, Buffer.from(canonical(value)), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}
export const unique = <T>(items: T[]) => [...new Set(items)];
export const distinct = <T>(items: T[]) => items.length === new Set(items).size;
export function sameSet(a: string[], b: string[]) {
  const wanted = new Set(a);
  return a.length === b.length && distinct(b) && b.every((x) => wanted.has(x));
}
export const nonemptyIds = z.array(id).min(1).refine(distinct);
export type Tree = Record<string, string>;
export function paths(before: Tree, after: Tree) {
  return unique([...Object.keys(before), ...Object.keys(after)])
    .sort()
    .filter((p) => !Object.hasOwn(before, p) || !Object.hasOwn(after, p) || before[p] !== after[p]);
}
export function diffOf(before: Tree, after: Tree) {
  return paths(before, after).map((file) => ({
    file,
    before: Object.hasOwn(before, file) ? sha256(before[file]!) : null,
    after: Object.hasOwn(after, file) ? sha256(after[file]!) : null,
  }));
}
export function validTree(tree: Tree) {
  const names = Object.keys(tree);
  requireThat(
    names.every(
      (f) =>
        filePath.safeParse(f).success && typeof tree[f] === "string" && !Object.hasOwn(Object.prototype, f),
    ) && distinct(names.map((f) => f.normalize().toLowerCase())),
    "unsafe-tree",
  );
  return tree;
}
export function matches(path: string, patterns: string[]) {
  return patterns.some((pattern) => posix.matchesGlob(path, pattern));
}
// Node's matcher lets no wildcard match a name that starts with a dot and
// folds letter case on Windows and macOS. A protected pattern must cover hidden
// files and give the same answer on every platform.
const exact = {
  dot: true,
  nocase: false,
  platform: "linux",
  nonegate: true,
  nocomment: true,
  windowsPathsNoEscape: true,
  optimizationLevel: 2,
} as const;
const anyCase = { ...exact, nocase: true } as const;
// A caller's pattern compares letter case exactly. Pass `fold` for a built-in
// list of tool names, which Windows and macOS serve in any letter case.
export function covers(path: string, patterns: string[], fold = false) {
  const options = fold ? anyCase : exact;
  return patterns.some((pattern) => minimatch(path, pattern, options));
}
// The alternatives that the matcher tries for one pattern with braces.
export const alternatives = (pattern: string) => braceExpand(pattern, exact);
// npm, pnpm and Yarn read a manifest that starts with a byte-order mark, so a
// strict parse would call it unreadable while its scripts still run.
export function parseManifest(text: string) {
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}
export function draw(key: string, domain: string) {
  return Number.parseInt(mac(key, domain).slice(0, 13), 16) / 2 ** 52;
}
export type Level = 0 | 1 | 2;
export type Phase = 0 | 1 | 2 | 3 | 4;
export type Risk = "Low" | "Medium" | "High";
export type History = "snapshot" | "full";
export const deletionClasses = ["D1", "D2", "D3", "D4"] as const;
export type Trim = (typeof deletionClasses)[number];
export const risks = {
  docs: ["Low", 2],
  "test-addition": ["Low", 2],
  fix: ["Low", 2],
  refactor: ["Medium", 1],
  "feature-single-package": ["Medium", 1],
  "public-api": ["High", 0],
  "cross-package": ["High", 0],
  migration: ["High", 0],
  authentication: ["High", 0],
  money: ["High", 0],
  "personal-data": ["High", 0],
  gate: ["High", 0],
  "test-deletion": ["High", 0],
  unknown: ["High", 0],
  D1: ["Low", 2],
  D2: ["Medium", 1],
  D3: ["High", 0],
  D4: ["High", 0],
} as const satisfies Record<string, readonly [Risk, Level]>;
export type Class = keyof typeof risks;
export const classes = Object.keys(risks) as Class[];
export const classification = z.enum(classes);
export const maxRisk = (tags: Class[]): Risk =>
  !tags.length || tags.some((c) => risks[c][0] === "High")
    ? "High"
    : tags.some((c) => risks[c][0] === "Medium")
      ? "Medium"
      : "Low";
