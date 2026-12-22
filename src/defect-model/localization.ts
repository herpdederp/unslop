import { readFileSync } from "node:fs";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { z } from "zod";
import { landings } from "../audit/history.js";
import { gitSha } from "../core.js";
import { checkEvidence } from "../evidence/check.js";
import { gitTests } from "../evidence/test-context.js";
import { git } from "../source.js";
import { cohort, type Label, type Project } from "./cohort.js";
import { patches } from "./diff.js";
import { locations, type Location } from "./lines.js";
import { budgets, chance, rank } from "./metrics.js";
import { compare } from "./paired.js";
import { repairLinks, type Replacement } from "./repairs.js";

type Mark = { path: string; line?: number; side?: string };
const methods = [
  "focus",
  "characters",
  "matched",
  "tokens",
  "subwords",
  "words",
  "fileSize",
  "order",
  "exact",
  "file",
  "nearby",
] as const;
type Method = (typeof methods)[number];
type Budget = { n: number; hits: number; expected: number; chance: number };
type Performance = { ap: number; auc: number; budgets: Record<string, Budget> };
type Trial = Pick<Label, "commit" | "repo" | "time" | "product"> & {
  total: number;
  repaired: number;
  clipped: number;
  methods: Record<Method, Performance>;
};
const id = (x: { path: string; line: number }) => x.path + "\0" + x.line;

// A PR is eligible only if the linked follow-up changed at least one,
// but not every, eligible added line. Rank all eligible additions together.
export function measureLines(
  label: Label,
  lines: Location[],
  control: Location[],
  marks: Mark[],
  repaired: Set<string>,
): Trial {
  const files = Map.groupBy(lines, (l) => l.path),
    flags = Map.groupBy(marks, (m) => m.path);
  if (
    lines.length !== control.length ||
    lines.length < 10 ||
    !repaired.size ||
    repaired.size >= lines.length
  )
    throw new Error("Invalid localization sample");
  const rows = lines.map((l, i) => {
    const matched = control[i]!;
    if (id(l) !== id(matched) || l.subwords === undefined) throw new Error("Unaligned line measurements");
    const all = flags.get(l.path) ?? [];
    let exact = 0,
      close = 0;
    for (const m of all)
      if (m.side !== "before" && m.line !== undefined) {
        if (m.line === l.line) exact++;
        if (Math.abs(m.line - l.line) <= 3) close++;
      }
    return {
      commit: String(i).padStart(12, "0"),
      positive: repaired.has(id(l)),
      scores: {
        lines: 1,
        focus: l.score,
        characters: l.chars,
        matched: matched.score,
        tokens: l.tokens,
        subwords: l.subwords,
        words: l.words,
        fileSize: files.get(l.path)!.length,
        order: -i,
        exact,
        file: all.length,
        nearby: 100 * exact + 10 * close + all.length,
      },
    };
  });
  if (rows.filter((r) => r.positive).length !== repaired.size)
    throw new Error("Missing tracked source location");
  const results = {} as Record<Method, Performance>;
  for (const key of methods) {
    const r = rank(rows, key);
    const b: Record<string, Budget> = {};
    for (const level of budgets) {
      const x = r.review(Math.ceil((rows.length * level) / 100));
      b[level] = { n: x.n, hits: x.hits, expected: x.expected, chance: x.chance() };
    }
    results[key] = { ap: r.ap!, auc: r.auc!, budgets: b };
  }
  const { commit, repo, time, product } = label;
  return {
    commit,
    repo,
    time,
    product,
    total: rows.length,
    repaired: repaired.size,
    clipped: lines.filter((l) => l.clipped).length,
    methods: results,
  };
}

// Do not infer a fix from a similar title or nearby edit. An issue with
// no named first-parent repair can establish a PR outcome, not a line.
export function linkedCommits(labels: Label[], first: Set<string>, map: Record<string, string>) {
  let listed = 0,
    exact = 0;
  const refs = new Map<string, Set<string>>();
  for (const row of labels) {
    const fixes = new Set<string>();
    for (const ref of row.sources) {
      if (ref.startsWith("issues/")) continue;
      const sha = gitSha.parse(ref.startsWith("commit/") ? ref.slice(7) : map[ref]);
      listed++;
      if (first.has(sha)) {
        exact++;
        fixes.add(sha);
      }
    }
    if (fixes.size) refs.set(row.commit, fixes);
  }
  const matched: Replacement[] = [];
  function observe(e: Replacement) {
    if (refs.get(e.commit)?.has(e.repair)) matched.push(e);
  }
  return { listed, exact, refs, matched, observe };
}

const fixes = z.record(z.string(), z.record(z.string().regex(/^pull\/[1-9]\d*$/), gitSha));

export function traceProject(repo: string, pin: Project) {
  const map = fixes.parse(
    JSON.parse(readFileSync(new URL("../../../benchmarks/defect-fixes.json", import.meta.url), "utf8")),
  )[pin.repo];
  if (!map) throw new Error("Missing fix map for " + pin.repo);
  const { selected, labels } = cohort(repo, pin);
  const first = new Set(
    git(repo, ["--no-lazy-fetch", "rev-list", "--first-parent", pin.head, "--"])
      .toString()
      .trim()
      .split(/\s+/),
  );
  const { listed, exact, refs, matched, observe } = linkedCommits(labels, first, map);
  const links = repairLinks(repo, pin.head, labels, observe);
  const byCommit = Map.groupBy(matched, (r) => r.commit);
  const original = new Map(labels.map((l) => [l.commit, l]));
  const valid = new Map<string, { lines: Location[]; control: Location[]; hits: Set<string> }>();
  const targets = selected.filter((s) => byCommit.has(s.commit));
  for (const { files, commit } of patches(
    repo,
    targets.map((x) => x.commit),
  )) {
    const hits = new Set(byCommit.get(commit)!.map(id));
    const lines = locations(files, false, (s) => encode(s, { disallowedSpecial: new Set() }).length);
    if (lines.filter((x) => hits.has(id(x))).length !== hits.size)
      throw new Error("Incomplete linked repair mapping");
    if (lines.length < 10 || lines.length === hits.size) continue;
    valid.set(commit, { lines, control: locations(files, true), hits });
  }
  const tests = gitTests(repo),
    trials: Trial[] = [];
  for (const r of landings(
    repo,
    targets.filter((s) => valid.has(s.commit)),
  )) {
    if (r.skipped.length) throw new Error("Skipped source in linked cohort");
    const { lines, control, hits } = valid.get(r.commit)!;
    const { findings } = checkEvidence(r.changes, [], false, [], {
      subject: r.subject,
      skipped: 0,
      lookup: tests(r.parent),
    });
    trials.push(measureLines(original.get(r.commit)!, lines, control, findings, hits));
  }
  if (trials.length !== valid.size) throw new Error("Missing linked repair analysis");
  const flow = {
    repo: pin.repo,
    listed,
    exact,
    linked: refs.size,
    exposed: links.exposed.filter((x) => refs.has(x)).length,
    touched: byCommit.size,
    replaced: matched.length,
    eligible: trials.length,
  };
  return { links, flow, trials, matched };
}

function summarize(rows: Trial[], intervals: boolean) {
  const sum = (value: (row: Trial) => number) => rows.reduce((s, r) => s + value(r), 0);
  const results = Object.fromEntries(
    methods.map((key) => {
      const mean = (metric: "ap" | "auc") =>
        rows.length ? sum((r) => r.methods[key][metric]) / rows.length : null;
      const at = Object.fromEntries(
        budgets.map((level) => {
          const get = (r: Trial) => r.methods[key].budgets[level]!;
          return [
            level,
            {
              n: sum((r) => get(r).n),
              hits: sum((r) => get(r).hits),
              found: sum((r) => Number(get(r).hits > 0)),
              expected: sum((r) => get(r).expected),
              tieFound: sum((r) => get(r).chance),
            },
          ];
        }),
      );
      const found = (r: Trial, k: Method) => r.methods[k].budgets[10]!.hits > 0;
      const paired =
        intervals && key !== "focus"
          ? compare(
              rows.map((r) => ({
                repo: r.repo,
                time: r.time,
                first: found(r, "focus"),
                second: found(r, key),
              })),
              "focus",
              key,
            )
          : undefined;
      return [key, { ap: mean("ap"), auc: mean("auc"), budgets: at, paired }];
    }),
  );
  const random = Object.fromEntries(
    budgets.map((level) => {
      const n = (r: Trial) => Math.ceil((r.total * level) / 100);
      return [
        level,
        {
          found: sum((r) => chance(r.total, r.repaired, n(r))),
          hits: sum((r) => (r.repaired * n(r)) / r.total),
        },
      ];
    }),
  );
  return {
    cases: rows.length,
    lines: sum((r) => r.total),
    repaired: sum((r) => r.repaired),
    clipped: sum((r) => r.clipped),
    methods: results,
    random,
  };
}

export function locationReport(rows: Trial[]) {
  return {
    overall: summarize(rows, true),
    product: summarize(
      rows.filter((r) => r.product),
      true,
    ),
    projects: Object.fromEntries(
      [...Map.groupBy(rows, (r) => r.repo)].map(([key, list]) => [key, summarize(list, false)]),
    ),
  };
}
