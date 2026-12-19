import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEvidence } from "../src/evidence/check.js";
import { parseAttribution } from "../src/audit/attribution.js";
import { snapshot, verifySnapshot } from "./factory-benchmark.js";
import pins from "./fixtures/factories/pins.json" with { type: "json" };

test("six pinned GitHub histories retain publisher, co-author and negative controls", () => {
  assert.equal(pins.length, 6);
  for (const pin of pins) verifySnapshot(pin);
  for (const [field, count] of [
    ["commits", 1098],
    ["landings", 624],
    ["credits", 467],
    ["extra", 97],
    ["eligible", 611],
  ] as const)
    assert.equal(
      pins.reduce((s, p) => s + p[field], 0),
      count,
      field,
    );
});

test("pum #23 and #24 share a merge SHA and cannot count twice", () => {
  const { github } = snapshot(pins.find((p) => p.cache === "pum")!);
  const merge = github.find((p) => p.number === 24)!;
  assert.equal(merge.mergeCommit.oid, "901616b8b1838cbc0ec0dcf2add62cc6bde9aecf");
  assert.throws(
    () =>
      parseAttribution(
        {},
        {
          github: [...github, { ...merge, number: 23, mergedAt: "2025-06-23T08:21:51Z" }],
          knownAgents: true,
        },
      ),
    /duplicate-attribution/,
  );
});

test("whole-package removals provide context without exempting deleted tests", () => {
  const manifest = { path: "packages/old/package.json", before: "{}" };
  const source = { path: "packages/old/src/api.ts", before: "export function api() {}" };
  const removed = { path: "packages/old/src/api.test.ts", before: "it('works',()=>expect(api()).toBe(1))" };
  const changes = [manifest, source, removed];
  const losses = (files: Parameters<typeof checkEvidence>[0], partial = false) =>
    checkEvidence(files, [], partial).findings.filter((f) => f.kind === "test-deletion");
  const result = losses(changes);
  assert.equal(result.length, 1);
  assert.equal(result[0]!.severity, "blocking");
  assert.equal(result[0]!.review?.confidence, "contextual");
  for (const findings of [
    losses(changes, true),
    losses([source, removed]),
    losses([manifest, removed]),
    losses([manifest, { ...source, after: "export const api = 1" }, removed]),
  ]) {
    assert.equal(findings[0]?.severity, "blocking");
    assert.doesNotMatch(findings[0]?.review?.reason ?? "", /manifest/);
  }
});
