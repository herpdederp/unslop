import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentInput,
  collect,
  exportSession,
  relayable,
  titleFor,
  verificationInputs,
} from "../src/broker.js";
import { digest, type Tree } from "../src/core.js";
import { analyze } from "../src/analysis/diff.js";
import { routeEvidence } from "../src/analysis/evidence.js";
import { bounce, cost } from "../src/line/lifecycle.js";
import { registerChange } from "../src/line/state.js";
import { git, readTree, temporary } from "../src/source.js";
import { exportFiles } from "../src/sandbox.js";
import { doc, enrolled, t0 } from "./decisions.js";
import { key } from "./fixtures.js";

// Construct isolated Git objects without invoking user hooks or writing any workspace ref.
function fixtureObject(repo: string, body: string, message: string, parent?: string) {
  const blob = git(repo, ["hash-object", "-w", "--stdin"], Buffer.from(body)).toString().trim();
  const tree = git(repo, ["mktree"], Buffer.from("100644 blob " + blob + "\tcore.ts\n"))
    .toString()
    .trim();
  const identity = "Fixture <test@example.invalid> 1700000000 +0000";
  const raw =
    "tree " +
    tree +
    "\n" +
    (parent ? "parent " + parent + "\n" : "") +
    "author " +
    identity +
    "\ncommitter " +
    identity +
    "\n\n" +
    message +
    "\n";
  return git(repo, ["hash-object", "-t", "commit", "-w", "--stdin"], Buffer.from(raw)).toString().trim();
}
test("T11.environment · omit environment overrides and credential paths at every directory depth", () => {
  for (const name of [
    ".env",
    ".env.production",
    "lib/.env.local",
    "lib/.ENV.dev",
    ".env.example.local",
    ".env.prod/test",
    ".ssh/id_rsa",
    "node_modules/agent",
    ".git/config",
  ])
    assert.equal(relayable(name), false, name);
  for (const name of [".env.example", "src/.env.example", "src/env.ts", "environments/dev.ts"])
    assert.equal(relayable(name), true, name);
});
test("T11.sessions · snapshot and full have isolated reachability, clean retries and a stable change", () => {
  const source = temporary("product"),
    destination = temporary("sessions");
  try {
    git(source.path, ["init", "--bare", "--quiet", "--initial-branch=main", "."]);
    const original = "export const api=1;\n",
      shortcut = "// @ts-ignore\n" + original;
    const seed = fixtureObject(source.path, shortcut, "reverted-canary");
    const head = fixtureObject(source.path, original, "approved revert", seed);
    const prior = fixtureObject(source.path, "// rejected-branch", "builder-message", head);
    git(source.path, ["update-ref", "refs/heads/main", head]);
    git(source.path, ["update-ref", "refs/pull/321/head", prior]);
    const s = enrolled(),
      c = registerChange(s, "10", { agent: true, author: "agent", sponsor: "10", spec: doc }, key, t0);
    const base = readTree(source.path, head);
    const work: Tree = {
      "core.ts": shortcut + "// rejected-branch\n",
      "other.ts": "const other=2;",
      "side.test.ts": "// @ts-ignore\nvoid 0;",
    };
    const findings = routeEvidence(analyze(base.files, work, doc, s.policy).edits, doc, []);
    const full = exportSession(source.path, destination.path, c, "full", head, undefined, [], [], t0);
    assert.match(git(full.root, ["log", "--all", "--format=%s"]).toString(), /reverted-canary/);
    assert.equal(
      git(full.root, ["for-each-ref", "--format=%(refname)"]).toString().trim(),
      "refs/heads/main",
    );
    assert.equal(git(full.root, ["remote"]).length, 0);
    assert.throws(() => git(full.root, ["cat-file", "-e", prior]));
    const copy = analyze(base.files, { "core.ts": shortcut }, doc, s.policy);
    assert.equal(routeEvidence(copy.edits, doc, [])[0]!.bucket, "undeclared");
    assert.match(readFileSync(join(full.root, ".git", "line", "symbols.json"), "utf8"), /api/);
    writeFileSync(join(full.root, "notes.txt"), "earlier-attempt");
    writeFileSync(join(full.root, ".git", "line", "memory"), "previous transcript");
    const archive = exportFiles(full.root);
    assert.ok(archive.some((f) => f.path === ".git/refs/heads/main"));
    assert.ok(archive.some((f) => f.path.endsWith(".pack")));
    assert.ok(!archive.some((f) => /hooks|config|memory|logs|refs\/pull/.test(f.path)));
    const draw = c.draw;
    bounce(c, "e1", "suppression");
    c.holds.push("pre-merge");
    cost(c, {
      at: t0,
      step: "builder",
      model: "model",
      prompt: "1",
      minutes: 3,
      human: 2,
      tokens: 24,
      bounced: true,
    });
    const next = exportSession(
      source.path,
      destination.path,
      c,
      undefined,
      head,
      work,
      findings,
      [],
      t0 + 1,
    );
    assert.notEqual(full.root, next.root);
    assert.notEqual(full.session.inputs, next.session.inputs);
    assert.equal(next.session.history, "snapshot");
    assert.ok(
      !existsSync(join(next.root, "notes.txt")) && !existsSync(join(next.root, ".git", "line", "memory")),
    );
    assert.ok(!existsSync(join(next.root, "side.test.ts")));
    assert.equal(readFileSync(join(next.root, "core.ts"), "utf8"), original);
    assert.equal(readFileSync(join(next.root, "other.ts"), "utf8"), work["other.ts"]);
    const note = readFileSync(join(next.root, ".git", "line", "assignment.json"), "utf8");
    assert.doesNotMatch(note, /rejected-branch|@ts-ignore|previous transcript/);
    assert.match(note, /suppression/);
    assert.equal(git(next.root, ["rev-list", "--all"]).length, 0);
    for (const unreachable of [seed, prior, head])
      assert.throws(() => git(next.root, ["cat-file", "-e", unreachable]));
    assert.equal(c.draw, draw);
    assert.equal(c.rounds, 1);
    assert.equal(c.costs[0]!.tokens, 24);
    assert.deepEqual(c.holds, ["pre-merge"]);
    writeFileSync(join(next.root, "notes.md"), "ignored by relay");
    assert.equal(collect(next.root, ["other.ts"], base.files)["notes.md"], undefined);
    assert.throws(() => collect(next.root, [".git/config"], base.files));
    assert.throws(() => collect(next.root, ["../another"], base.files));
    assert.equal(titleFor(c), c.id + " · " + doc.id + " · docs");
    assert.equal(digest(c.spec), c.intent.hash);
    bounce(c, "e2", "second correction");
    assert.throws(
      () => exportSession(source.path, destination.path, c, "full", head, undefined, [], [], t0 + 2),
      /closed/,
    );
  } finally {
    source.close();
    destination.close();
  }
});
test("T11.verify · role-appropriate projections carry no builder narrative", () => {
  const diff = verificationInputs(doc, {}, { a: "a" });
  assert.deepEqual(Object.keys(diff), ["spec", "diff"]);
  for (const step of ["scope", "debug", "unrelated", "trim"] as const)
    assert.deepEqual(agentInput(step, doc, {}, { a: "a" }), diff);
  assert.deepEqual(Object.keys(agentInput("test-writer", doc, {}, {})), ["spec", "survivors"]);
  assert.deepEqual(Object.keys(agentInput("ambiguity", doc, {}, {})), ["spec"]);
});
