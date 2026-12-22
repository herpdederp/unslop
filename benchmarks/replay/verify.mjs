// The default command reads only the bundled ledger. No Git or Docker.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const digest = (input) => createHash("sha256").update(input).digest("hex");
const data = readFileSync(new URL("cases.json", import.meta.url), "utf8").replaceAll("\r\n", "\n");
assert.equal(digest(data), "f06ea2ad28aab50d0d936bd862798ba482332e3b1739f5bddfeefdf772c262b7");
export const study = JSON.parse(data);
const object = /^[a-f0-9]{40}$/;

export function expand() {
  const changes = new Map(),
    rows = [],
    refs = new Set(),
    projects = new Set();
  for (const [
    sample,
    repo,
    original,
    repair,
    link,
    bits,
    scope,
    path,
    test,
    fn,
    ids,
    cases,
  ] of study.rows) {
    assert(["priority", "external", "field"].includes(sample));
    assert(["both", "named", "title"].includes(link));
    assert(["function", "module"].includes(scope));
    assert.match(original, object);
    assert.match(repair, object);
    assert.equal(ids.length, 4);
    for (const [i, oid] of ids.entries()) if (i || oid !== null) assert.match(oid, object);
    for (const name of [path, test]) {
      assert(!/[\0\r\n\\]/.test(name));
      assert(!name.split("/").some((part) => !part || part === "." || part === ".."));
    }
    assert.match(bits, /^[01]+$/);
    assert.equal(bits.length, study.bits.length);
    const budget = Object.fromEntries(study.bits.map((k, i) => [k, Number(bits[i])]));
    const key = [sample, repo, scope, bits].join(":");
    if (changes.has(original)) assert.equal(changes.get(original), key);
    changes.set(original, key);
    projects.add(repo);
    assert(cases.length);
    for (const [line, run, hash] of cases) {
      assert(Number.isSafeInteger(line) && line > 0);
      assert.match(run, /^[pf?me-]{4}$/);
      assert.match(hash, /^[0-9a-f]{64}$/);
      const id = JSON.stringify([original, repair, path, test, fn, line]);
      assert(!refs.has(id));
      refs.add(id);
      rows.push({ repo, original, repair, link, budget, scope, path, test, fn, ids, line, run, hash });
    }
  }
  assert.equal(rows.length, study.calls);
  assert.equal(projects.size, study.projects);
  assert.equal(changes.size, study.changes);
  return rows;
}

export function summarize(rows) {
  const keys = [
    "linked",
    "tokenRules",
    "tokenBaseline",
    "rawBpe",
    "bpeCount",
    "changeWords",
    "tokenChanges",
  ];
  const category = {
    attempted: () => true,
    "Three comparable results": (t) => /^[pf]{3}$/.test(t.run.slice(1)),
    "Mismatch twice, then match": (t) => t.run.endsWith("ffp"),
    "  Already different": (t) => t.run === "fffp",
    "  Unavailable or missing": (t) => /^[m-]ffp$/.test(t.run),
    "  Error before change": (t) => t.run === "effp",
    "  Matched before change": (t) => t.run === "pffp",
  };
  return Object.fromEntries(
    Object.entries(category).map(([label, filter]) => {
      const items = rows.filter(filter);
      const byChange = [...new Map(items.map((r) => [r.original, r])).values()];
      return [
        label,
        {
          calls: items.length,
          changes: byChange.length,
          projects: new Set(items.map((r) => r.repo)).size,
          ...Object.fromEntries(keys.map((k) => [k, byChange.reduce((s, t) => s + t.budget[k], 0)])),
        },
      ];
    }),
  );
}

if (import.meta.main) {
  for (const [scope, rows] of Map.groupBy(expand(), (t) => t.scope)) {
    console.log(scope, "| each row counts unique original changes independently");
    console.table(summarize(rows));
    for (const [sha, items] of Map.groupBy(
      rows.filter((t) => t.run === "pffp"),
      (t) => t.original,
    )) {
      const t = items[0],
        base = "https://github.com/" + t.repo;
      console.log(
        items.length,
        base + "/commit/" + sha,
        base + "/blob/" + t.repair + "/" + t.test + "#L" + t.line,
      );
    }
  }
}
