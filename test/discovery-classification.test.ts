import assert from "node:assert/strict";
import test from "node:test";
import { snapshot } from "../src/discovery/snapshot.js";
import { fixture } from "./review-fixture.js";

test("test-only helper chains are excluded without hiding shared or public source", (t) => {
  const { repo, base, write, commit } = fixture(t, {
    "src/library.ts": "export const id = (n: number) => n",
    "src/consumer.ts": "export * from './shared.test-utils.js'",
    "src/shared.test-utils.ts": "export * from './test-support/common.js'",
    "src/test-support/common.ts": "export const tag = 'library'",
    "src/unknown.test-helper.ts": "export const unrelated = true",
    "src/form.spec.helpers.ts": "export * from './test-support/form.js'",
    "src/test-support/form.ts": "import './common.js'; import '../form.spec.helpers.js'",
    "src/library.test.ts": `
      import "@/form.spec.helpers";
      import "./library";
      import "./shared.test-utils";
      // import "./unknown.test-helper"
      throw new Error("never run a repository test")
    `,
  });
  const expected = [
    "src/consumer.ts",
    "src/library.ts",
    "src/shared.test-utils.ts",
    "src/test-support/common.ts",
    "src/unknown.test-helper.ts",
  ];
  const withTests = snapshot(repo, base, [], true);
  assert.deepEqual(Object.keys(withTests.tree), expected);
  assert.deepEqual(withTests.info.classification?.excluded, [
    "src/form.spec.helpers.ts",
    "src/test-support/form.ts",
  ]);
  assert.equal(withTests.info.files, expected.length);
  assert.equal(
    withTests.info.bytes,
    Object.values(withTests.tree).reduce((n, s) => n + Buffer.byteLength(s), 0),
  );
  assert.equal(withTests.info.examples?.files, 1);
  assert.deepEqual(Object.keys(withTests.tests), ["src/library.test.ts"]);
  const without = snapshot(repo, base, []);
  assert.deepEqual(without.tree, withTests.tree);
  assert.deepEqual(without.info.classification, withTests.info.classification);
  assert.equal(without.info.ignored, withTests.info.ignored + 1);
  assert.deepEqual(Object.keys(without.tests), []);
  assert.equal(without.info.examples, undefined);
  write("src/library.test.ts", 'import "./library"');
  const changed = snapshot(repo, commit(), []);
  assert.deepEqual(changed.info.classification?.excluded, []);
  assert.notEqual(changed.info.classification?.sourceHash, without.info.classification?.sourceHash);
  assert.equal(changed.info.files, expected.length + 2);
});

test("literal imports can establish test or production use even when a helper name looks test-specific", (t) => {
  const { repo } = fixture(t, {
    "pkg/entry.js":
      'const h = require("./test-helpers"); export const other = () => import("./test.utils.js")',
    "pkg/test-helpers.js": "module.exports = {}",
    "pkg/test.utils.js": "export const helper = true",
    "pkg/service.test-mocks.js": "module.exports = {}",
    "pkg/service.spec.js": `
      require("./test-helpers")
      import("./test.utils")
      require("./service.test-mocks")
    `,
  });
  const { tree, info } = snapshot(repo, "HEAD", []);
  assert.deepEqual(Object.keys(tree), ["pkg/entry.js", "pkg/test-helpers.js", "pkg/test.utils.js"]);
  assert.deepEqual(info.classification?.excluded, ["pkg/service.test-mocks.js"]);
  const scoped = snapshot(repo, "HEAD", ["pkg/service.test-mocks.js"]);
  assert.deepEqual(Object.keys(scoped.tree), ["pkg/service.test-mocks.js"]);
  assert.equal(scoped.info.classification?.testFiles, 0);
});
