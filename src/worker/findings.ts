import { digest, type Tree } from "../core.js";

export type Tool = "types" | "format" | "lint" | "boundaries";
export type Diagnostic = {
  tool: Tool;
  path: string;
  line: number;
  column: number;
  rule: string;
  message: string;
};
export type Finding = Diagnostic & { fingerprint: string };
export function fingerprint(tree: Tree, diagnostics: Diagnostic[]): Finding[] {
  const occurrences = new Map<string, number>();
  return diagnostics.map((d) => {
    const lines = tree[d.path]?.split(/\r?\n/) ?? [];
    const context = lines.slice(Math.max(0, d.line - 2), d.line + 1);
    const key = digest([d.tool, d.path, d.rule, d.message, d.column, context]);
    const count = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, count);
    return { ...d, fingerprint: digest([key, count]) };
  });
}
export function ratchet(findings: Finding[], baseline: string[], existing?: Finding[]) {
  const protectedKeys = new Set(baseline);
  const previous = new Set(existing?.map((f) => f.fingerprint) ?? baseline);
  const present = new Set(findings.map((f) => f.fingerprint));
  return {
    findings: findings.filter((f) => !protectedKeys.has(f.fingerprint) || !previous.has(f.fingerprint)),
    retained: baseline.filter((b) => present.has(b) && previous.has(b)),
    resolved: baseline.filter((b) => !present.has(b)),
  };
}
