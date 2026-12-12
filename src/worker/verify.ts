import { z } from "zod";
import {
  canonical,
  digest,
  distinct,
  filePath,
  id,
  requireThat,
  sameSet,
  sha256,
  validTree,
  type Tree,
} from "../core.js";
import type { Check, JobPlan } from "../records/contract.js";
import type { Guest } from "./docker.js";

const files = z.record(filePath, z.string());
const archive = z.strictObject({ format: z.literal("unslop-js-v1"), files });
export function artifact(emitted: Tree, source: Tree) {
  const files = Object.fromEntries(
    Object.entries(emitted).filter(([p]) => !p.endsWith(".d.ts") && !/^(?:test|tests)\//.test(p)),
  );
  for (const path of ["package.json", "package-lock.json"]) if (source[path]) files[path] = source[path]!;
  requireThat(
    Object.keys(files).some((p) => /\.[cm]?js$/.test(p)),
    "empty-build",
  );
  return Buffer.from(canonical({ format: "unslop-js-v1", files: validTree(files) }));
}
const expectedRow = z.strictObject({ id: z.string().min(1), cents: z.int() });
const example = z.discriminatedUnion("match", [
  z.strictObject({ match: z.literal("json"), input: z.json(), expected: z.json() }),
  z.strictObject({
    match: z.enum(["csv-membership", "csv-cents"]),
    input: z.json(),
    expected: z.array(expectedRow).refine((rows) => distinct(rows.map((r) => r.id))),
  }),
]);
export const scenarioSchema = z.strictObject({ id, entry: filePath, cases: z.array(example).nonempty() });
export type Scenario = z.infer<typeof scenarioSchema>;
export function evaluateCase(check: z.infer<typeof example>, value: unknown) {
  if (check.match === "json") return canonical(check.expected) === canonical(value);
  if (typeof value !== "string") return false;
  const [header, ...lines] = value.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
  if (header !== "id,cents") return false;
  const rows = lines.map((line) => line.split(","));
  if (
    !rows.every(
      (r) => r.length === 2 && !!r[0] && /^-?\d+$/.test(r[1]!) && Number.isSafeInteger(Number(r[1])),
    )
  )
    return false;
  if (check.match === "csv-membership")
    return sameSet(
      check.expected.map((row) => row.id),
      rows.map((r) => r[0]!),
    );
  const amounts = new Map(check.expected.map((r) => [r.id, r.cents]));
  return (
    rows.length === amounts.size &&
    distinct(rows.map((r) => r[0]!)) &&
    rows.every((r) => amounts.get(r[0]!) === Number(r[1]))
  );
}
export async function verifyArtifact(
  plan: JobPlan,
  bytes: Buffer,
  scenarios: Scenario[],
  guest: Guest,
): Promise<Check> {
  const start = Date.now();
  const tested = sha256(bytes);
  requireThat(
    plan.role === "verify" && plan.artifact === tested && plan.worker === guest.image,
    "artifact-substitution",
  );
  requireThat(
    plan.scenarios?.length &&
      sameSet(
        plan.scenarios,
        scenarios.map((s) => s.id),
      ),
    "scenario-inventory",
  );
  const tree = validTree(archive.parse(JSON.parse(bytes.toString("utf8"))).files);
  const results = [];
  for (const privateCase of scenarios) {
    const scenario = scenarioSchema.parse(privateCase);
    let passed = true;
    for (const item of scenario.cases) {
      try {
        const observed = await guest.run({
          action: "app",
          tree,
          tools: plan.tools,
          entry: scenario.entry,
          input: item.input,
        });
        if (!evaluateCase(item, observed)) passed = false;
      } catch {
        passed = false;
      }
    }
    results.push({ id: scenario.id, passed });
  }
  return {
    check: "holdout",
    start,
    end: Date.now(),
    status: results.every((r) => r.passed) ? "pass" : "fail",
    ref: digest([tested, results]),
    artifact: tested,
    scenarios: results,
  };
}
