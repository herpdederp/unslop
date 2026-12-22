// Supplementary, blind source inspection. Draw from the Git/mention
// fixtures independently of any score. Only the report reads rankings.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { selectEditReviews } from "../dist/src/edit-api.js";
import { read, repositories } from "./token-data.mjs";
import { checkLocks, frozen, sha256 } from "./token-renew.mjs";

const limits = { unmentioned: 200, named: 60 };
const statuses = ["regression", "new", "prior", "unrelated", "unclear"];
const methods = [
  "tokenRules",
  "tokenBaseline",
  "rawBpe",
  "bpeCount",
  "bpeChars",
  "tokenPast",
  "bpeHistory",
  "tfidfHistory",
  "changeSizeWords",
  "changeWords",
  "tokenEdits",
  "tokenChanges",
];

export function draw(owners, matches, repairs) {
  const named = new Set(matches.map((r) => r.commit + "/" + r.repair));
  const pool = [];
  for (const { repo, repair, origins, before, after } of repairs) {
    if (before === null || after === null || after <= before) continue;
    assert.match(repair, /^[0-9a-f]{40}$/);
    for (const commit of origins) {
      assert.match(commit, /^[0-9a-f]{40}$/);
      const row = owners.get(commit);
      assert(row);
      assert.equal(row.repo, repo);
      const id = commit + "/" + repair;
      const linked = named.has(id);
      if (linked) assert(row.mentioned);
      if (!linked && row.mentioned) continue;
      pool.push({
        repo,
        commit,
        repair,
        group: linked ? "named" : "unmentioned",
        order: sha256("review-1/" + id),
      });
    }
  }
  const changes = new Set(),
    followups = new Set(),
    projects = new Map();
  const chosen = [],
    counts = { named: 0, unmentioned: 0 };
  for (const { commit, repair, repo, group } of pool.sort((a, b) =>
    a.order < b.order ? -1 : a.order > b.order ? 1 : 0,
  )) {
    const key = group + "/" + repo;
    if (
      changes.has(commit) ||
      followups.has(repair) ||
      counts[group] >= limits[group] ||
      projects.get(key) === 4
    )
      continue;
    changes.add(commit);
    followups.add(repair);
    projects.set(key, 1 + (projects.get(key) ?? 0));
    counts[group]++;
    chosen.push({ repo, commit, repair, group });
  }
  return chosen;
}

function sample(dir, groups) {
  const refs = frozen("renew-references");
  const owners = new Map();
  for (const { repo, ids } of groups) {
    const [digest, codes] = refs[repo];
    assert.equal(codes.length, ids.length);
    assert.match(codes, /^[012]+$/);
    assert.equal(digest, sha256(ids.join("")));
    for (const [i, commit] of ids.entries()) {
      assert(!owners.has(commit));
      owners.set(commit, { repo, mentioned: codes[i] !== "0" });
    }
  }
  const { matches } = read(join(dir, "renew-replacement-edges.json"));
  const { repairs } = read(join(dir, "renew-title-repairs.json"));
  return draw(owners, matches, repairs);
}

export function inspectReport(groups, primary, cases, ledger) {
  const identity = ({ repo, commit, repair }) => ({ repo, commit, repair });
  assert.deepEqual(ledger.map(identity), cases.map(identity));
  for (const r of ledger) {
    assert(statuses.includes(r.status));
    assert(typeof r.reason === "string" && r.reason.trim());
  }
  const selected = new Map(methods.map((k) => [k, new Set()]));
  for (const group of groups) {
    for (const [method, take] of selected) {
      const { rows } = selectEditReviews(
        group.map(({ commit, scores }) => ({
          commit,
          score: scores[method],
          lines: scores.lines,
        })),
      );
      const inQueue = new Set(rows.map((r) => r.commit));
      for (const r of group) if (inQueue.has(r.commit)) take.add(r.commit);
    }
  }
  for (const [method, take] of selected)
    assert.equal(sha256([...take].join("")), primary.stats[method].selectedSha256);
  const result = {};
  for (const key of Object.keys(limits)) {
    const items = ledger.filter((_, i) => cases[i].group === key);
    const count = (rows) => ({
      total: rows.length,
      projects: new Set(rows.map((r) => r.repo)).size,
      hits: Object.fromEntries(
        [...selected].map(([k, ids]) => [k, rows.filter((r) => ids.has(r.commit)).length]),
      ),
    });
    result[key] = {
      all: count(items),
      introduced: count(items.filter((r) => r.status === "new" || r.status === "regression")),
      ...Object.fromEntries(statuses.map((s) => [s, count(items.filter((r) => r.status === s))])),
    };
  }
  return result;
}

function verifyLedger(dir) {
  const lock = frozen("renew-inspection-lock");
  const audit = (file) => sha256(readFileSync(file, "utf8").replaceAll("\r\n", "\n"));
  for (const key of ["outcomes", "analysis", "inspections", "references"]) {
    const name = "benchmarks/renew-" + key + ".json";
    assert.equal(audit(new URL("../" + name, import.meta.url)), lock.digests[name], name);
  }
  assert.equal(audit(join(dir, "renew-draw.json")), lock.draw);
  const ledger = frozen("renew-inspections");
  assert.equal(ledger.length, lock.pairs);
  return ledger;
}

if (import.meta.main) {
  const [mode, dir = "reports/token-defects", locations] = process.argv.slice(2);
  if (mode === "draw" && locations) {
    const repos = repositories(locations);
    function* groups() {
      for (const pin of checkLocks()) {
        const { labels } = cohort(repos[pin.repo], pin);
        yield { repo: pin.repo, ids: labels.map((r) => r.commit) };
      }
    }
    const items = sample(dir, groups()).map(({ repo, commit, repair }) => ({ repo, commit, repair }));
    writeFileSync(join(dir, "renew-draw.json"), JSON.stringify(items, null, 2) + "\n");
    console.log("Review pairs", items.length);
  } else if (mode === "report") {
    const { fromDisk } = await import("./token-renew-report.mjs");
    const { groups } = fromDisk(dir);
    const cases = sample(
      dir,
      groups.map((g) => ({ repo: g[0].repo, ids: g.map((r) => r.commit) })),
    );
    const primary = read(join(dir, "renew-primary.json"));
    const ledger = verifyLedger(dir);
    const result = inspectReport(groups, primary, cases, ledger);
    writeFileSync(join(dir, "renew-inspection.json"), JSON.stringify(result, null, 2) + "\n");
    for (const [key, group] of Object.entries(result))
      console.log(key, group.introduced.total, group.all.total);
  } else throw Error("Use draw RESULTS REPOS.json or report RESULTS");
}
