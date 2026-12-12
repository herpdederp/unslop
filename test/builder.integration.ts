import { spawnSync } from "node:child_process";
import { editRules } from "../src/policy.js";
import { policy } from "./fixtures.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { git } from "../src/source.js";
import { sha256 } from "../src/core.js";
import { builderOptions, probeBuilder, verifiedAccess } from "../src/builder.js";

test("T11.builder · isolated builder access tests with and without synthetic credentials", () => {
  const parent = resolve(".work");
  mkdirSync(parent, { recursive: true });
  const session = mkdtempSync(join(parent, "builder-fixture-"));
  const image = process.env.UNSLOP_BUILDER_IMAGE!;
  try {
    git(session, ["init", "--quiet", "--initial-branch=main", "."]);
    const folder = join(session, ".git", "line");
    mkdirSync(folder);
    writeFileSync(join(folder, "symbols.json"), "[]");
    const canary = JSON.stringify({ change: "T11-local-canary", targets: ["allowed.ts"] });
    writeFileSync(join(folder, "assignment.json"), canary);
    writeFileSync(join(session, "allowed.ts"), "export const canary = 11;\n");
    git(session, ["add", "--", "allowed.ts"]);
    const index = git(session, ["ls-files", "--stage", "-z"]).toString();
    assert.match(index, /allowed\.ts/);
    const args = builderOptions(image, session);
    assert.equal(args.filter((a) => a === "--mount").length, 1);
    const r = probeBuilder(image, session);
    assert.equal(r.before, sha256(JSON.stringify(["", index, canary, "[]"])));
    assert.equal(r.after, r.before);
    assert.equal(git(session, ["ls-files", "--stage", "-z"]).toString(), index);
    assert.equal(r.results.length, 30);
    assert.throws(() => verifiedAccess({ ...r, credentials: ["SSH_AUTH_SOCK"] }));
    assert.throws(() => verifiedAccess({ ...r, results: r.results.slice(1) }));
    console.log(JSON.stringify(r));
    const rules = editRules.parse(policy().risk);
    assert.deepEqual(Object.keys(rules).sort(), [
      "baseline",
      "boundaries",
      "complexity",
      "protected",
      "snapshots",
    ]);
    const tree = git(session, ["write-tree"]).toString().trim();
    writeFileSync(join(folder, "edit.json"), JSON.stringify({ tree, rules }));
    const changed = join(session, "untracked.ts");
    const run = () =>
      spawnSync(
        "docker",
        [
          ...builderOptions(image, session, true),
          "node",
          "/opt/line/line.js",
          "edit",
          "--file",
          "untracked.ts",
        ],
        { windowsHide: true, encoding: "utf8", timeout: 60000 },
      );
    writeFileSync(changed, "// @ts-ignore\nexport const n:string=1;\n");
    const bad = run();
    assert.equal(bad.status, 1, bad.stderr);
    assert.ok(bad.stdout, bad.stderr);
    const feedback = JSON.parse(bad.stdout);
    assert.equal(feedback.authoritative, false);
    assert.equal(feedback.directives[0]?.kind, "suppression");
    assert.ok(feedback.findings.some((f: { tool: string }) => f.tool === "format"));
    writeFileSync(changed, "export const n = 1;\n");
    const good = run();
    assert.equal(good.status, 0, good.stderr + good.stdout);
    assert.deepEqual(JSON.parse(good.stdout).findings, []);
    const auto = spawnSync(
      "docker",
      [
        ...args,
        "node",
        "/opt/line/dist/src/session.js",
        "node",
        "-e",
        'require("node:fs").writeFileSync("changed.ts","// @ts-ignore\\nexport const x:string=1;\\n");setTimeout(()=>{},300)',
      ],
      { encoding: "utf8", timeout: 30000, windowsHide: true },
    );
    assert.equal(auto.status, 0, auto.stderr);
    assert.match(auto.stderr, /"event":"edit"/);
    assert.match(auto.stderr, /"kind":"suppression"/);
  } finally {
    assert.ok(resolve(session).startsWith(join(parent, "builder-fixture-")));
    rmSync(session, { recursive: true, force: true, maxRetries: 3 });
  }
});
