import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const { manifests } = await import(pathToFileURL(resolve("scripts/pack-cli.mjs")).href);
const base = ["typescript", "yaml", "zod"];
const imports = [...base, "minimatch/package.json", "minimatch"];

function fixture() {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  // The full project already locks the matcher tree. Simulate adding its
  // exact version as a direct dependency without changing the checkout.
  pkg.dependencies.minimatch = lock.packages[""].dependencies.minimatch = "11.0.12";
  return { pkg, lock };
}

test("the CLI shrinkwrap includes only imported packages and their reviewed dependencies", () => {
  const { pkg, lock } = fixture();
  const plain = manifests(base, pkg, lock);
  assert.deepEqual(Object.keys(plain.manifest.dependencies), base);
  assert.deepEqual(Object.keys(plain.shrinkwrap.packages), ["", ...base.map((n) => "node_modules/" + n)]);
  const { manifest, shrinkwrap } = manifests(imports, pkg, lock);
  assert.deepEqual(Object.keys(manifest.dependencies), ["minimatch", ...base]);
  assert.deepEqual(manifests([...base, "minimatch/package.json"], pkg, lock), { manifest, shrinkwrap });
  const all = [
    ...base,
    "minimatch",
    "@isaacs/nonrecursive-glob-match",
    "brace-expansion",
    "balanced-match",
  ];
  const keys = all.map((name) => "node_modules/" + name).sort();
  assert.deepEqual(Object.keys(shrinkwrap.packages), ["", ...keys]);
  for (const key of keys) assert.deepEqual(shrinkwrap.packages[key], lock.packages[key]);
});

test("unreviewed imports, unpinned versions and altered matcher dependencies stop packaging", () => {
  const { pkg, lock } = fixture();
  for (const name of ["minimatch/dist/index.js", "brace-expansion", "other"])
    assert.throws(() => manifests([...imports, name], pkg, lock), /Review new standalone dependency/);
  delete pkg.dependencies.minimatch;
  assert.throws(() => manifests(imports, pkg, lock), /lock entry for minimatch/);

  for (const [name, change] of [
    ["typescript", { integrity: "" }],
    ["yaml", { optionalDependencies: { extra: "1" } }],
    ["minimatch", { dependencies: { "brace-expansion": "^5.0.12" } }],
    ["@isaacs/nonrecursive-glob-match", { integrity: "sha512-invalid" }],
    ["balanced-match", { resolved: "file:local" }],
    ["brace-expansion", { version: "5.1.5" }],
    ["brace-expansion", { dependencies: { "balanced-match": "^4.0.2", extra: "1" } }],
  ] as const) {
    const changed = fixture();
    Object.assign(changed.lock.packages["node_modules/" + name], change);
    assert.throws(
      () => manifests(imports, changed.pkg, changed.lock),
      /Review standalone lock entry/,
      name,
    );
  }
});

test("the standalone coverage reader pins the XML parser and its only dependency", () => {
  const { pkg, lock } = fixture();
  const names = [...imports, "saxes"];
  const { manifest, shrinkwrap } = manifests(names, pkg, lock);
  assert.equal(manifest.dependencies.saxes, "6.0.0");
  assert.equal(shrinkwrap.packages["node_modules/xmlchars"].version, "2.2.0");
  assert.throws(() => manifests([...imports, "xmlchars"], pkg, lock), /dependency/);
  lock.packages["node_modules/xmlchars"].hasInstallScript = true;
  assert.throws(() => manifests(names, pkg, lock), /lock entry/);
});
