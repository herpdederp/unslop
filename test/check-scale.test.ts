import assert from "node:assert/strict";
import test from "node:test";
import { checkProject } from "../src/check/check.js";
import { project } from "../src/review/project.js";
import { git, temporary } from "../src/source.js";
import { fixture } from "./review-fixture.js";

test("a snapshot over 64 MiB still sees the last importer and unchanged files across batches", (t) => {
  const store = temporary("large-snapshot");
  t.after(() => store.close());
  const cmd = (args: string[], input?: string) =>
    git(store.path, args, input === undefined ? undefined : Buffer.from(input))
      .toString()
      .trim();
  cmd(["init", "--quiet", "--initial-branch=main"]);
  const blob = (value: string) => cmd(["hash-object", "-w", "--stdin"], value);
  // Many paths with one shared blob keep the test cheap while exceeding the
  // old aggregate limit. Another dependency appears beyond the last batch.
  const paddingFiles = 23;
  const padding = blob("//" + "x".repeat(3 * 1024 * 1024) + "\n");
  const dep = blob("export const n=1;");
  function commit(source: string, parent?: string) {
    const tree = cmd(
      ["mktree"],
      [
        "100644 blob " + blob(source) + "\tindex.ts",
        ...Array.from(
          { length: paddingFiles },
          (_, i) => "100644 blob " + padding + "\tpad" + i + ".test.ts",
        ),
        "100644 blob " + dep + "\tz.ts",
      ].join("\n") + "\n",
    );
    return cmd([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit-tree",
      tree,
      ...(parent ? ["-p", parent] : []),
      "-m",
      "fixture",
    ]);
  }
  const base = commit("import {n} from './z'; export const value=n;");
  const head = commit("export const value=2;", base);
  const input = project(store.path, base, head);
  const result = checkProject(input);
  assert.equal(result.status, "pass");
  assert.equal(result.quality.scope.head.sources, paddingFiles + 2);
  assert.deepEqual(result.quality.scope.head.skipped, []);
  const orphan = result.findings.find((f) => f.kind === "unused-file");
  assert.equal(orphan?.path, "z.ts");
  assert.deepEqual(orphan && "related" in orphan && orphan.related, {
    path: "index.ts",
    line: 1,
    name: "n",
  });
  for (const revision of [input.base, input.head]) {
    assert.deepEqual(
      [...revision.entries].filter(([, e]) => e.value !== undefined).map(([path]) => path),
      ["index.ts"],
    );
  }
});

test("inherited package detail is optional and distinct from new issues and compiler binaries", (t) => {
  const f = fixture(t, {
    "package.json": JSON.stringify({
      name: "app",
      devDependencies: { typescript: "6", other: "1" },
      scripts: { build: "tsc --noEmit" },
    }),
    "src/index.ts": "export const n=1;",
  });
  f.write("src/index.ts", "export const n=2;");
  const p = project(f.repo, f.base, f.commit());
  const plain = checkProject(p);
  const all = checkProject(p, { listInherited: true, failOn: ["unused-dependency"] });
  assert.equal(plain.quality.inherited, undefined);
  assert.equal(all.quality.byKind["unused-dependency"]?.inherited, 1);
  assert.deepEqual(
    all.quality.inherited?.map((f) => [f.path, f.output]),
    [["package.json", "other"]],
  );
  assert.equal(all.blocking, 0);
  assert.deepEqual(all.findings, plain.findings);
});
