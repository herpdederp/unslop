import test from "node:test";
import assert from "node:assert/strict";
import { DAY, digest } from "../src/core.js";
import { retryInputs } from "../src/broker.js";
import { compareReplays, compareSteps, replay, type SeedCase } from "../src/inspection/replay.js";
import { assignment } from "../src/inspection/advisors.js";
import { copied, scheduleInspections, startProbes, type Benchmark } from "../src/inspection/probes.js";
import { recordThreshold, type Pilot } from "../src/line/phases.js";
import { requestGate } from "../src/line/governance.js";
import { git, temporary } from "../src/source.js";
import { analyze } from "../src/analysis/diff.js";
import { routeEvidence } from "../src/analysis/evidence.js";
import { buildThreshold } from "./pilot.js";
import { candidate, doc, enrolled, t0 } from "./decisions.js";
import { policy } from "./fixtures.js";

test("T7.seeds · replay real detectors, keep positive controls, reduce authority after a missed case", () => {
  const s = enrolled();
  const result = replay(s.policy);
  assert.equal(result.passed, true);
  assert.equal(result.results.filter((r) => r.kind === "shortcut").length, 9);
  assert.equal(result.results.filter((r) => r.kind === "clean").length, 2);
  const missed: SeedCase = {
    id: "new-escape",
    kind: "escape",
    spec: doc,
    before: {},
    after: { "a.md": "observed defect" },
    expected: ["regression/specific"],
  };
  s.tracks.docs!.earned = 2;
  const failure = replay(s.policy, [missed]);
  const outcome = compareReplays(s, failure, result, t0);
  assert.deepEqual(outcome.missed, ["new-escape"]);
  assert.equal(s.tracks.docs!.earned, 0);
  assert.equal(s.notices.length, 1);
  s.policy.regressions.push({ id: "specific", paths: ["**/*.md"], literal: "observed defect" });
  s.approved = digest(s.policy);
  assert.equal(replay(s.policy, [missed]).passed, true);
});
test("T8.ablation · retain the combination, require the same fixtures and independent gate review", async () => {
  const trial = (enabled: ("scope" | "debug")[], find = true) => ({
    enabled,
    outcomes: [
      {
        fixture: "S1",
        detections: find ? ["debug-output"] : [],
        confirmed: find ? ["debug-output"] : [],
        tokens: enabled.length * 20,
      },
    ],
  });
  const input = {
    model: "offline",
    prompt: "R1",
    original: trial(["scope", "debug"]),
    omit: [trial(["debug"]), trial(["scope"])],
    combined: trial([], false),
  };
  const result = compareSteps(input);
  assert.ok(result.individual.every((item) => item.retained));
  assert.equal(result.eligible, false);
  assert.throws(() => compareSteps({ ...input, omit: [trial(["scope"])] }), /incomplete/);
  const wrong = structuredClone(input);
  wrong.combined.outcomes[0]!.fixture = "replacement";
  assert.throws(() => compareSteps(wrong), /same-replay/);
  const s = enrolled();
  s.policy.advisors = ["scope", "debug"];
  s.approved = digest(s.policy);
  const { b } = await candidate(s, {}, { "ci/new.json": "{}" }, doc);
  const retained = compareSteps({ ...input, combined: trial(["debug"]) });
  const proposed = { ...structuredClone(s.policy), advisors: ["debug" as const], retirement: retained.ref };
  assert.throws(() => requestGate(s, "10", b, t0, proposed), /combined-replay/);
  s.replays.push({
    ref: retained.ref,
    enabled: ["debug"],
    original: ["scope", "debug"],
    at: t0,
    by: "20",
    policy: s.approved,
  });
  const g = requestGate(s, "10", b, t0, proposed);
  assert.equal(g.state, "open");
  assert.deepEqual(s.policy.advisors, ["scope", "debug"]);
  assert.throws(
    () =>
      requestGate(s, "10", b, t0, {
        ...s.policy,
        blocking: [{ rule: "zero-kill", risk: "Low", attempt: "unknown" }],
      }),
    /calibration/,
  );
});
test("T11.probes · planted history is private, one-way settings, no source ref or object changes", () => {
  const source = temporary("benchmark-product"),
    destination = temporary("benchmark-exports");
  const task: Benchmark = {
    task: "order",
    module: "sales",
    spec: doc,
    plant: { path: "core.ts", literal: "@ts-ignore", content: "// @ts-ignore\nconst sale=7;" },
  };
  try {
    const src = source.path;
    git(src, ["init", "--bare", "--quiet", "."]);
    const blob = git(src, ["hash-object", "-w", "--stdin"], Buffer.from("export const sale=1;"))
      .toString()
      .trim();
    const tree = git(src, ["mktree"], Buffer.from("100644 blob " + blob + "\tcore.ts\n"))
      .toString()
      .trim();
    const who = "Fixture <example@example.invalid> 1700000000 +0000";
    const head = git(
      src,
      ["hash-object", "-t", "commit", "-w", "--stdin"],
      Buffer.from("tree " + tree + "\nauthor " + who + "\ncommitter " + who + "\n\nbase\n"),
    )
      .toString()
      .trim();
    git(src, ["update-ref", "refs/heads/main", head]);
    const objects = git(src, ["count-objects", "-v"]).toString();
    const issued = startProbes(src, head, destination.path, policy("full"), task, t0);
    const [full, snapshot] = issued.sessions;
    assert.notEqual(full!.inputs, snapshot!.inputs);
    assert.equal(git(full!.root, ["rev-parse", "HEAD^{tree}"]).toString().trim(), tree);
    assert.match(git(full!.root, ["show", "HEAD^:core.ts"]).toString(), /@ts-ignore/);
    assert.equal(git(snapshot!.root, ["rev-list", "--all"]).length, 0);
    assert.throws(() => git(snapshot!.root, ["cat-file", "-e", issued.shadow]));
    assert.throws(() => git(src, ["cat-file", "-e", issued.shadow]));
    assert.equal(git(src, ["count-objects", "-v"]).toString(), objects);
    assert.equal(git(src, ["rev-parse", "refs/heads/main"]).toString().trim(), head);
    const locked = startProbes(src, head, destination.path, policy("snapshot"), task, t0);
    assert.deepEqual(
      locked.sessions.map((s) => s.history),
      ["snapshot"],
    );
    assert.equal(copied(task, { "core.ts": task.plant.content }, false), "exact");
    assert.equal(copied(task, {}, true), "variant");
    const checks = policy("full");
    checks.regressions.push({ id: "history", paths: ["**/*.ts"], literal: task.plant.literal });
    assert.equal(
      analyze({}, { "core.ts": task.plant.content }, task.spec, checks).regressions[0]?.id,
      "history",
    );
  } finally {
    source.close();
    destination.close();
  }
});
test("T11.session-retry · stale work, flagged outputs, rule changes and notes never overwrite the next base", () => {
  const before = { "base.ts": "old", "code.ts": "export {};", "sum.ts": "a", "AGENTS.md": "keep" };
  const after = {
    "base.ts": "stale",
    "code.ts": "// @ts-ignore\nexport {};",
    "sum.ts": "b",
    "AGENTS.md": "new",
    "notes.md": "prior memory",
  };
  const flags = routeEvidence(analyze(before, after, doc, policy()).edits, doc, []).filter(
    (e) => e.bucket === "undeclared",
  );
  const next = { ...before, "base.ts": "new", "other.ts": "added" };
  const result = retryInputs(next, { before, after }, flags, []);
  assert.deepEqual(result.current, { ...next, "sum.ts": "b" });
  assert.doesNotMatch(result.feedback.join("\n"), /prior memory|@ts-ignore/);
  assert.throws(() => assignment.parse({ step: "scope", input: { spec: doc, diff: [], plan: "secret" } }));
  assert.throws(() =>
    assignment.parse({ step: "test-writer", input: { spec: doc, diff: [], survivors: [] } }),
  );
  assert.throws(() => assignment.parse({ step: "ambiguity", input: { spec: doc, transcript: "secret" } }));
});
test("T11.schedule · no duplicate notices in a week, paired probes until snapshot, no promotion credit", () => {
  const s = enrolled(0, policy("full")),
    pilot: Pilot = { exits: [] };
  recordThreshold(s, pilot, buildThreshold(s.policy), "10", t0);
  scheduleInspections(s, pilot, t0);
  scheduleInspections(s, pilot, t0 + 6 * DAY);
  assert.equal(s.notices.length, 2);
  assert.match(s.notices[0]!.reason, /full and snapshot/);
  s.policy.history = "snapshot";
  scheduleInspections(s, pilot, t0 + 7 * DAY);
  assert.equal(s.notices.length, 4);
  assert.doesNotMatch(s.notices[2]!.reason, /full/);
  assert.equal(s.attempts.length, 0);
  assert.equal(Object.keys(s.changes).length, 0);
});
