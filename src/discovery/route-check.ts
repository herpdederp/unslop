import { z } from "zod";
import { requireThat } from "../core.js";
import { collectInputs, type InputTarget } from "./examples.js";
import type { Receipt } from "./model.js";
import { snapshot } from "./snapshot.js";

const route = z.object({
  route: z.string().regex(/^\/(?!\/)[\w./-]*$/),
  key: z.string().regex(/^[\w-]+$/),
  caller: z.object({
    name: z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$]*$/),
    position: z.int().min(0).max(5),
  }),
});

// Serialized into a generated test. Keep the probe independent of framework
// or application-specific field names and check two IDs on fresh arguments.
async function links(
  fn: (...args: unknown[]) => unknown,
  rows: unknown[][],
  position: number,
  path: string,
  key: string,
) {
  function read(value: unknown, field: string, depth: number, found: Map<string, URL>) {
    if (depth > 6) return;
    if (typeof value === "string" && /^\/(?!\/)/.test(value) && (!field || /href$/i.test(field))) {
      found.set(field, new URL(value, "https://fixture.invalid"));
    } else if (value && typeof value === "object") {
      for (const [name, child] of Object.entries(value))
        read(child, field ? field + "." + name : name, depth + 1, found);
    }
  }
  const contexts = ["item-1", "item-2"];
  const controls: string[] = [],
    targets: string[] = [],
    missing: string[] = [];
  for (const [index, row] of rows.entries()) {
    const observations: Map<string, URL>[] = [];
    for (const id of contexts) {
      const args = structuredClone(row);
      args[position] = id;
      const result = await fn(...args);
      const found = new Map<string, URL>();
      read(result, "", 0, found);
      observations.push(found);
    }
    for (const [field, a] of observations[0]!) {
      const b = observations[1]!.get(field);
      if (!b || a.pathname !== b.pathname) continue;
      const label = index + " " + field;
      if (a.searchParams.get(key) === contexts[0] && b.searchParams.get(key) === contexts[1])
        controls.push(label);
      if (a.pathname === path) {
        targets.push(label);
        if (!a.searchParams.has(key) && !b.searchParams.has(key)) missing.push(label);
      }
    }
  }
  return { controls, targets, missing };
}

export function routeTests(r: Receipt, dir: string) {
  if (!r.settings.examples || !r.scope.examples) return [];
  const routes = r.findings.flatMap((f) => {
    if (
      f.engine !== "flow" ||
      f.rule !== "missing-route-context" ||
      f.priority < 80 ||
      /[#%]/.test(f.subject.path)
    )
      return [];
    const parsed = route.safeParse(f.witness);
    if (!parsed.success) return [];
    const target: InputTarget = {
      loc: { ...f.subject, name: parsed.data.caller.name },
      public: true,
      examples: new Map(),
    };
    return [{ ...parsed.data, id: f.id, target }];
  });
  if (!routes.length) return [];
  const { tree, tests, info } = snapshot(dir, r.settings.head, r.settings.scope, true);
  requireThat(
    info.sourceHash === r.scope.sourceHash && info.examples?.sourceHash === r.scope.examples.sourceHash,
    "changed-route-inputs",
  );
  const unique = new Map(
    routes.map((x) => [JSON.stringify([x.target.loc.path, x.target.loc.name]), x.target]),
  );
  const targets = [...unique.values()];
  collectInputs(tree, tests, targets, r.settings.cases);
  return routes.flatMap((item) => {
    const { id, caller, key, route } = item;
    const target = unique.get(JSON.stringify([item.target.loc.path, item.target.loc.name]))!;
    const examples = [...target.examples.values()]
      .filter(
        (ex) =>
          ex.row.length >= caller.position &&
          (ex.row[caller.position] == null || typeof ex.row[caller.position] === "string"),
      )
      .slice(0, 40);
    if (!examples.length) return [];
    const config = JSON.stringify(JSON.stringify(examples.map((ex) => ex.row)));
    const lines = [
      'import {it,expect,beforeAll} from "vitest";',
      "import * as builder from " + JSON.stringify("./" + target.loc.path) + ";",
      "const inspect=" + links.toString() + ";",
      "let evidence:Awaited<ReturnType<typeof inspect>>;",
      "beforeAll(async()=>{",
      "  evidence=await inspect(builder[" +
        JSON.stringify(caller.name) +
        "],JSON.parse(" +
        config +
        ")," +
        caller.position +
        "," +
        JSON.stringify(route) +
        "," +
        JSON.stringify(key) +
        ");",
      "});",
      'it("a sibling link tracks both IDs",()=>{ expect(evidence.controls.length).toBeGreaterThan(0); });',
      'it("the destination appears under both IDs",()=>{ expect(evidence.targets.length).toBeGreaterThan(0); });',
      'it("proposed context preservation",()=>{',
      "  expect(evidence.missing).toEqual([]);",
      "});",
    ];
    const source = lines.join("\n") + "\n";
    return [
      {
        kind: "route" as const,
        id,
        route,
        key,
        examples: examples.map((ex) => ex.loc),
        file: "unslop-route-" + id.slice(0, 16) + ".test.ts",
        source,
        line: source.slice(0, source.lastIndexOf("expect(evidence.missing)")).split("\n").length,
      },
    ];
  });
}
