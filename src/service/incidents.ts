import { regressionMatches } from "../analysis/diff.js";
import { digest, requireThat, type Tree } from "../core.js";
import type { GitHub } from "../github.js";
import { registerRepair, sweep, type Queued } from "../line/incidents.js";
import { changeById, type Incident, type State } from "../line/state.js";
import type { Policy, RegressionRule } from "../policy.js";
import { fetchExact, git, gitTreeId, readTree, temporary } from "../source.js";
import { loadJob } from "./records.js";
import type { Transaction } from "./transactions.js";

type Pair = { before: Tree; after: Tree; modes: Record<string, string> };
function openIncident(s: State, id: string) {
  const incident = s.incidents.find((i) => i.id === id && !i.closed);
  requireThat(incident, "no-open-incident");
  return incident;
}
async function pair(t: Transaction, execution: string) {
  const data = await t.j.latest<Pair>("candidate/" + execution);
  const job = await loadJob(t.j, execution);
  requireThat(
    data && gitTreeId(data.after, data.modes) === job.execution.binding.tree,
    "missing-sweep-input",
  );
  return data;
}
function introduced({ before, after }: Pair, rule: RegressionRule) {
  return regressionMatches(after, rule).filter((path) => {
    const occurrences = (text: string) => text.split(rule.literal).length - 1;
    return occurrences(after[path]!) > occurrences(before[path] ?? "");
  });
}
export async function verifyRepair(
  t: Transaction,
  id: string,
  repair: string,
  gate: string,
  check: string,
) {
  const { s } = t,
    incident = openIncident(s, id);
  const source = changeById(s, incident.source),
    fix = changeById(s, repair);
  const rule = s.policy.regressions.find((r) => r.id === check);
  requireThat(
    rule && source.merged && fix.merged && fix.merged.at >= source.merged.at,
    "repair-must-follow-escape",
  );
  const escaped = await pair(t, source.merged.execution),
    repaired = await pair(t, fix.merged.execution);
  const original = introduced(escaped, rule);
  requireThat(
    original.length && original.every((path) => !repaired.after[path]?.includes(rule.literal)),
    "regression-must-detect-original-and-pass-repair",
  );
  registerRepair(s, incident, repair, gate, check);
  await t.j.save("incident/" + id, "repair-verified", { repair, gate, rule: digest(rule), original }, t.at);
}
export async function fetchMain(api: GitHub, p: Policy, commit: string) {
  const tmp = temporary("main");
  try {
    git(tmp.path, ["init", "--bare", "--quiet", "."]);
    fetchExact(tmp.path, p.product, commit, await api.tokens.token(p.product, { contents: "read" }));
    const { files, tree } = readTree(tmp.path, commit);
    return { files, tree, commit };
  } finally {
    tmp.close();
  }
}
async function findOwners(t: Transaction, incident: Incident, rule: RegressionRule, paths: string[]) {
  const owners = new Map<string, string>();
  const start = changeById(t.s, incident.source).merged!.at;
  const merged = Object.values(t.s.changes)
    .filter((c) => c.merged && c.merged.at >= start)
    .sort((a, b) => b.merged!.at - a.merged!.at);
  for (const c of merged) {
    if (owners.size === paths.length) break;
    const changes = await pair(t, c.merged!.execution);
    for (const path of introduced(changes, rule))
      if (paths.includes(path) && !owners.has(path)) owners.set(path, c.id);
  }
  requireThat(owners.size === paths.length, "unattributed-copy");
  return owners;
}
export async function runSweep(
  t: Transaction,
  api: GitHub,
  id: string,
  read: typeof fetchMain = fetchMain,
) {
  const { s, j, at } = t,
    incident = openIncident(s, id),
    product = s.policy.product;
  const rule = s.policy.regressions.find((r) => r.id === incident.check);
  requireThat(rule && incident.repair && incident.approver, "repair-before-sweep");
  const main = () => api.ref(product, "heads/" + product.branch);
  const commit = await main(),
    base = await read(api, s.policy, commit);
  requireThat(
    base.commit === commit && (await api.commit(product, commit)).tree.sha === base.tree,
    "incorrect-base",
  );
  const detect = (tree: Tree) => regressionMatches(tree, rule);
  const hits = detect(base.files);
  const owners = await findOwners(t, incident, rule, hits);
  const queue: Record<string, Queued> = {},
    excluded = new Set<string>();
  // A copy on main is itself an escape. Save it before attempting the queued scans.
  if (!hits.length)
    for (const c of Object.values(s.changes)) {
      if (!c.pending || c.merged || c.abandoned) continue;
      const job = await loadJob(j, c.pending),
        b = job.execution.binding;
      if (job.status === "failed" || job.status === "superseded") {
        excluded.add(c.id);
        continue;
      }
      const live = await api.candidate(product, job.pr);
      requireThat(
        b.base === commit &&
          live.base === commit &&
          live.tree === b.tree &&
          live.head === b.head &&
          b.policy === s.approved,
        "refresh-queued-candidate",
      );
      queue[c.id] = {
        execution: c.pending,
        base: commit,
        tree: b.tree,
        files: (await pair(t, c.pending)).after,
      };
    }
  requireThat((await main()) === commit, "base-moved-during-sweep");
  const result = sweep(s, incident, base, queue, detect, (path) => owners.get(path)!, at, excluded);
  await j.save(
    "incident/" + id,
    "sweep",
    { commit, tree: base.tree, rule: digest(rule), result, owners: Object.fromEntries(owners) },
    at,
  );
  return { commit, tree: base.tree, ...result, paused: s.incidents.some((i) => !i.closed) };
}
