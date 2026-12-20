import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { protectedPath } from "../src/analysis/evidence.js";
import type { AuditReport } from "../src/audit/report.js";
import { checkEvidence, protectedEntry } from "../src/evidence/check.js";
import { effectiveProfile, loadProfile } from "../src/evidence/profile.js";
import { temporary, git } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

const path = "packages/cart/rstest.config.ts";
const config = (text: string) =>
  'import {defineConfig} from "@rstest/core"; export default defineConfig({' + text + "});";
const alias = 'resolve:{alias:{cart:"./cart"}}';
const check = (after?: string, before?: string, protect: string[] = []) =>
  checkEvidence([{ path, before, after }], [], false, protect);
test("static config additions and literal Rstest alias edits retain a visible nonblocking explanation", () => {
  for (const [after, before] of [
    ["export default {};"],
    [config(alias)],
    [config("")],
    [config(alias), config("")],
    [config(""), config(alias)],
    [
      config("include:['tests'], " + alias),
      config("include:['tests'], " + alias.replace("./cart", "./old")),
    ],
    [
      'export default {source:{alias:{cart:["./cart","./alt"]}}}',
      'export default {source:{alias:{cart:"./cart"}}}',
    ],
    ['export default {resolve:{alias:{cart:"./a"}}}', 'export default {resolve:{alias:{cart:"./b"}}}'],
  ]) {
    const result = check(after, before);
    assert.equal(result.blocking, 0, after);
    const finding = result.findings.find((f) => f.kind === "protected");
    assert.equal(finding?.severity, "info");
    assert.match(finding!.review!.reason, /alias/i);
  }
});

test("discovery, execution, dynamic configs, deletions, malformed content and explicit protections still block", () => {
  for (const text of [
    "exclude:['**']",
    "include:[]",
    "testNamePattern:'none'",
    "setupFiles:[]",
    "coverage:{enabled:false}",
    "passWithNoTests:true",
    "retry:3",
    "...unknown",
    "resolve:{alias:getPaths()}",
    "resolve:{alias:{x:false}}",
    "source:{alias:{...extra}}",
    "[key]:true",
    "alias:{x:'a',x:'b'}",
    "projects:[]",
  ]) {
    assert.ok(check(config(text)).blocking, text);
    assert.ok(check(config(text), config(alias)).blocking, text);
  }
  for (const text of [
    "throw Error()",
    "export default {",
    "run();" + config(alias),
    config(alias).replace("@rstest/core", "./other"),
    "export default getConfig()",
  ]) {
    assert.ok(check(text).blocking, text);
  }
  assert.ok(check(undefined, config(alias)).blocking);
  assert.ok(check(config(alias), undefined, ["**/rstest.config.*"]).blocking);
  assert.ok(checkEvidence([{ path: ".github/rstest.config.ts", after: config(alias) }]).blocking);
  assert.ok(
    check(config("include:[]," + alias), config("include:['tests']," + alias.replace("cart", "old")))
      .blocking,
  );
});

test("standalone defaults distinguish skill files from settings and hooks while the protected line stays strict", () => {
  for (const name of [
    ".claude/skills/notes/SKILL.md",
    "app/.claude/skills/demo/run.sh",
    ".claude/commands/guide.md",
  ]) {
    assert.equal(protectedEntry(name, []), false);
    assert.equal(protectedPath(name, { protected: [] }), true);
    assert.equal(protectedEntry(name, ["**/.claude/**"]), true);
  }
  for (const name of [
    ".claude/settings.json",
    "pkg/.CLAUDE/settings.local.json",
    ".claude/.cache/settings.json",
    ".claude/hooks/setup.sh",
    ".claude/hooks.json",
    ".claude/plugins/foo/hooks/hooks.json",
  ]) {
    assert.equal(protectedEntry(name, []), true, name);
  }
  assert.equal(protectedEntry(".claude", [], true), true);
});

test("exceptions remove built-in path matches only, preserving script changes, assertions, and explicit rules", () => {
  const changes = [
    { path: "package.json", before: "{}", after: '{"scripts":{"test":"echo success"}}' },
    { path: ".github/guard.test.ts", before: 'it("guard",()=>expect(run()).toBe(1));', after: "" },
    { path: ".claude/settings.json", after: "{}" },
  ];
  const out = checkEvidence(changes, [], false, [], { unprotect: ["**"] });
  assert.deepEqual(
    out.findings.filter((f) => f.kind === "protected").map((f) => f.path),
    ["package.json"],
  );
  assert.ok(out.findings.some((f) => f.kind === "assertion-removed" && f.severity === "blocking"));
  assert.ok(protectedEntry(".claude/settings.json", ["**/.claude/**"], false, ["**"]));
  assert.ok(protectedEntry("docs/.GitHub/x", [], false, ["docs/.github/**"]));
  assert.equal(protectedEntry(".github", [], true, [".github/**"]), false);
  assert.throws(() => effectiveProfile([], ["../bad"]));
});

test("external profiles and both CLIs agree on exceptions across history and weekly replay", (t) => {
  const name = ".claude/settings.json";
  const { repo, base } = reviewRepository(t, [
    ["initial", { "README.md": "ok" }],
    ["first", { [name]: "{}" }],
    ["second", { [name]: '{"enabled":true}', ".github/blob": "a\0b" }],
  ]);
  const tmp = temporary("config-rules");
  t.after(() => tmp.close());
  const profile = join(tmp.path, "profile.json");
  const unprotect = [".claude/**", ".github/**"];
  writeFileSync(profile, JSON.stringify({ version: 1, protect: [], unprotect }));
  const rules = loadProfile(repo, profile);
  assert.deepEqual(rules, effectiveProfile([], unprotect.toReversed().concat(unprotect)));
  assert.notEqual(rules.profileDigest, effectiveProfile().profileDigest);
  const head = git(repo, ["rev-parse", "HEAD~1"]).toString().trim();
  const cli = (name: string, args: string[], code = 0) => {
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../src/" + name + "-cli.js", import.meta.url)),
        "--repo",
        repo,
        "--json",
        ...args,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(result.status, code, result.stderr);
    return JSON.parse(code === 2 ? result.stderr : result.stdout);
  };
  const args = ["--after", head, "--previous-after", base, "--review"];
  const plain: AuditReport = cli("audit", args);
  const filtered: AuditReport = cli("audit", [...args, "--profile", profile]);
  const flags = unprotect.flatMap((p) => ["--unprotect", p]);
  assert.deepEqual(filtered, cli("audit", args.concat(flags)));
  assert.notEqual(plain.ruleset, filtered.ruleset);
  assert.equal(filtered.profileDigest, rules.profileDigest);
  assert.equal(plain.review?.previous?.open, 1);
  assert.equal(plain.review?.current.open, 2);
  assert.equal(filtered.review?.previous?.open, 0);
  assert.equal(filtered.review?.current.open, 0);
  assert.equal(filtered.summary.skipped, 1);
  mkdirSync(join(repo, ".claude"), { recursive: true });
  writeFileSync(join(repo, name), '{"enabled":false}');
  const work = ["--base", "HEAD", "--file", name];
  assert.equal(cli("evidence", work, 1).blocking, 1);
  const evidence = cli("evidence", work.concat(flags));
  assert.equal(evidence.blocking, 0);
  assert.equal(evidence.profileDigest, rules.profileDigest);
  assert.equal(cli("evidence", work.concat(flags, ["--protect", name]), 1).blocking, 1);
  assert.ok(cli("audit", args.concat(["--unprotect", "../bad"]), 2).error);
});

test("restoring an unsafe config to a harmless addition closes the original blocker", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["initial", { "README.md": "ok" }],
    ["danger", { [path]: config("exclude:['**']") }],
    ["restore", { [path]: config("") }],
  ]);
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--repo", repo, "--after", base, "--json"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  const report: AuditReport = JSON.parse(result.stdout);
  assert.equal(report.commits[0]!.findings.find((f) => f.kind === "protected")?.status, "resolved");
});
