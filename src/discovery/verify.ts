import { tmpdir } from "node:os";
import { routeTests } from "./route-check.js";
import { z } from "zod";
import { canonical, digest, filePath, requireThat } from "../core.js";
import { seal } from "../review/behavior.js";
import { graph, revision, testAsset } from "../review/project.js";
import { reproducible, runtime, vitestRunner } from "../review/runner.js";
import type { Finding, Receipt } from "./model.js";

const anchor = z.object({
  expected: z.json(),
  assertion: z.object({ path: filePath, line: z.int().positive() }),
});
// Only plain JSON values can be rendered faithfully in generated pair tests.
const returned = z.strictObject({ kind: z.literal("return"), value: z.json() });
const evidence = z.object({
  observations: z.object({
    input: z.array(z.json()),
    left: returned,
    right: returned,
    leftExample: anchor.optional(),
    rightExample: anchor.optional(),
  }),
});
// Generate a fresh contract check from evidence, with independent assertions
// for the original example, peer result and proposed common contract. Imports
// are literal paths. No snippet or identifier from a report is evaluated.
export function pairTest(f: Finding) {
  if (
    f.engine !== "differential" ||
    f.rule !== "implementations-disagree" ||
    f.evidence !== "repeated" ||
    f.priority < 80 ||
    f.related.length !== 1
  )
    return;
  const parsed = evidence.safeParse(f.witness);
  if (!parsed.success) return;
  const { observations: w } = parsed.data;
  if (!!w.leftExample === !!w.rightExample) return;
  const source = w.leftExample ?? w.rightExample!;
  const [reference, peer] = w.leftExample ? [f.subject, f.related[0]!] : [f.related[0]!, f.subject];
  const [observed, disagrees] = w.leftExample ? [w.left, w.right] : [w.right, w.left];
  if (
    canonical(observed.value) !== canonical(source.expected) ||
    canonical(disagrees.value) === canonical(source.expected)
  )
    return;
  if (
    [reference, peer].some(
      (loc) =>
        testAsset(loc.path) ||
        !/\.[cm]?[jt]sx?$/.test(loc.path) ||
        /[#%]/.test(loc.path) ||
        !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(loc.name),
    )
  )
    return;
  const literal = (x: unknown) => "JSON.parse(" + JSON.stringify(JSON.stringify(x)) + ")";
  const lines = [
    'import {expect,it} from "vitest";',
    "import * as reference from " + JSON.stringify("./" + reference.path) + ";",
    "import * as peer from " + JSON.stringify("./" + peer.path) + ";",
    "const input=()=>" + literal(w.input) + ";",
    "const referenceValue=()=>" + literal(source.expected) + ";",
    "const peerValue=()=>" + literal(disagrees.value) + ";",
    'it("source example",async()=>{',
    "  const actual=await (reference[" +
      JSON.stringify(reference.name) +
      "] as (...a:unknown[])=>unknown)(...input());",
    "  expect(actual).toStrictEqual(referenceValue());",
    "});",
    'it("peer observation",async()=>{',
    "  const actual=await (peer[" +
      JSON.stringify(peer.name) +
      "] as (...a:unknown[])=>unknown)(...input());",
    "  expect(actual).toStrictEqual(peerValue());",
    "});",
    'it("proposed shared contract",async()=>{',
    "  const actual=await (peer[" +
      JSON.stringify(peer.name) +
      "] as (...a:unknown[])=>unknown)(...input());",
    "  expect(actual).toStrictEqual(referenceValue());",
    "});",
  ];
  return {
    kind: "pair" as const,
    id: f.id,
    reference,
    peer,
    assertion: source.assertion,
    file: "unslop-pair-" + f.id.slice(0, 16) + ".test.ts",
    line: lines.length - 1,
    source: lines.join("\n") + "\n",
  };
}

export function verifyModules(
  r: Receipt,
  dir: string,
  deps = dir,
  scratch = /[#?]/.test(tmpdir()) ? process.cwd() : tmpdir(),
) {
  requireThat(r.settings.execute, "module-check-needs-executed-report");
  const rev = revision(dir, r.settings.head);
  const rt = runtime(deps),
    runner = reproducible(vitestRunner(rt, 45000, scratch));
  const selected = [...r.findings.flatMap((f) => pairTest(f) ?? []), ...routeTests(r, dir)];
  const rank = new Map(r.findings.map((f, i) => [f.id, i]));
  selected.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  const checks = selected.slice(0, 10).map((test) => {
    const g = graph(dir, rev, rev, [], { [test.file]: test.source });
    const observation = runner.observe(g);
    const failure = observation.failures[0];
    const verified =
      observation.status === "assertion" &&
      observation.count === 3 &&
      observation.failures.length === 1 &&
      failure?.path === test.file &&
      failure.line === test.line &&
      failure.name ===
        (test.kind === "pair" ? "proposed shared contract" : "proposed context preservation");
    return {
      test,
      verdict: verified
        ? test.kind === "pair"
          ? "disagreement-reproduced"
          : "missing-context-reproduced"
        : "inconclusive",
      observation,
      files: digest(g.files),
    };
  });
  return seal({
    kind: "unslop-module-checks-v1",
    modelCalls: 0,
    report: r.fingerprint,
    head: r.settings.head,
    runtime: rt.identity,
    invocations: runner.stats.invocations,
    eligible: selected.length,
    checks,
  });
}
