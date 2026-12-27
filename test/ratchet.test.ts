import assert from "node:assert/strict";
import test from "node:test";
import { parseAttribution } from "../src/audit/attribution.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { shortlist } from "../src/audit/review.js";
import { checkEvidence, explain } from "../src/evidence/check.js";
import { reviewRepository } from "./review-priorities.js";

const path = "checks/imports-baseline.json";
const protect = ["**/*-baseline.json"];
const compare = (before?: string, after?: string, name = path) =>
  checkEvidence([{ path: name, before, after }], [], false, protect);

test("protected ratchets compare nonnegative allowances and never count versions or entries twice", () => {
  for (const [small, large, lo, hi] of [
    [1, 4, 1, 4],
    [{ total: 2 }, { total: 5 }, 2, 5],
    [{ version: 2, maxBytes: 1024 }, { version: 2, maxBytes: 2048 }, 1024, 2048],
    [{ "src/a.ts": 1, "src/b.ts": 3 }, { "src/a.ts": 2, "src/b.ts": 4 }, 4, 6],
    [{ counts: { alpha: 1 } }, { counts: { alpha: 1, beta: 2 } }, 1, 3],
    [{ total: 2, byFile: { a: 2 } }, { total: 4, byFile: { a: 2, b: 2 } }, 2, 4],
    [{ entries: ["a"] }, { entries: ["a", "b"] }, 1, 2],
    [{ violations: [] }, { violations: [{ file: "a.ts", line: 22, rule: "casts" }] }, 0, 1],
    [{ files: [{ path: "a.ts", count: 1 }] }, { files: [{ path: "a.ts", count: 5 }] }, 1, 5],
    [
      { cycles: [["a", "b"]] },
      {
        cycles: [
          ["a", "b"],
          ["c", "d", "e"],
        ],
      },
      1,
      2,
    ],
    [[], ["one", "two"], 0, 2],
    [
      [["a", "b"]],
      [
        ["a", "b"],
        ["b", "c"],
      ],
      1,
      2,
    ],
    [{}, { rule: { "a.ts": 1 } }, 0, 1],
    [{ rule: {} }, { rule: { "a.ts": 1 } }, 0, 1],
    [{ rule: { "a.ts": 1 } }, { rule: { "a.ts": 2 } }, 1, 2],
    [
      { byRule: { casts: { "a.ts": 1 } } },
      { byRule: { casts: { "a.ts": 1 }, limits: { "b.ts": 3 } } },
      1,
      4,
    ],
    [{ layer: { rule: { "src/file.ts": 2 } } }, { layer: { rule: { "src/file.ts": 3 } } }, 2, 3],
  ] as const) {
    const left = JSON.stringify(small),
      right = JSON.stringify(large);
    const bad = compare(left, right);
    assert.equal(bad.blocking, 1, left);
    assert.equal(bad.findings.length, 1);
    assert.equal(bad.findings[0]!.kind, "ratchet");
    assert.deepEqual(bad.findings[0]!.ratchet, { direction: "loosened", before: lo, after: hi });
    assert.match(explain(bad), /loosened/);
    const good = compare(right, left);
    assert.equal(good.blocking, 0);
    assert.deepEqual(good.findings[0]!.ratchet, { direction: "tightened", before: hi, after: lo });
    assert.match(explain(good), /tightened/);
    const initial = compare(undefined, right);
    assert.equal(initial.blocking, 0);
    assert.deepEqual(initial.findings[0]!.ratchet, { direction: "added", after: hi });
  }
  const balanced = compare('{"counts":{"a":3,"b":1}}', '{"counts":{"b":1,"a":3}}');
  assert.equal(balanced.blocking, 0);
  assert.deepEqual(balanced.findings[0]!.ratchet, { direction: "unchanged", before: 4, after: 4 });
});

test("deletions, mixed schemas, inconsistent totals and unrelated protections still need review", () => {
  for (const [before, after, where] of [
    ['{"total":4}', undefined],
    [undefined, "{}"],
    [undefined, '{"unknown":{}}'],
    ['{"unknown":{}}', "{}"],
    [undefined, '{"version":3}'],
    ["4", '{"total":3}'],
    ['{"version":1,"total":4}', '{"version":2,"total":3}'],
    ['{"total":4}', '{"total":1,"total":2}'],
    ['{"total":4}', '{"total":3,"disabled":true}'],
    ['{"total":4}', '{"total":-1}'],
    ['{"total":4}', '{"total":3.5}'],
    ['{"total":4}', '{"total":"none"}'],
    ['{"total":4}', '{"count":1}'],
    ['{"total":4}', '{"total":'],
    ['{"total":4}', '{"total":0,"byFile":{"a":4}}'],
    ['{"coverage":97}', '{"coverage":90}'],
    ['{"minimum":8}', '{"minimum":4}'],
    ['{"coverage":{"a.ts":88}}', '{"coverage":{"a.ts":76}}'],
    ['{"unknown":{"n":5}}', '{"unknown":{"n":2}}'],
    ['{"rule":{"a.ts":1}}', '{"rule":{"a.ts":-1}}'],
    ['{"rule":{"a.ts":1}}', '{"rule":{"a.ts":2,"a.ts":1}}'],
    ['{"rule":{"a.ts":1}}', '{"rule":{"a.ts":1},"b.ts":2}'],
    ['{"counts":{"a.ts":1}}', '{"counts":{"rule":{"a.ts":2}}}'],
    ['[["a","b"]]', '[["a","b"],["a","b"]]'],
    ['[["a","b"]]', '[["a",1]]'],
    ['["a"]', '[["a","b"]]'],
    ['{"entries":[{"path":"a","count":2}]}', '{"entries":[{"path":"a"}]}'],
    ['{"entries":["a"]}', '{"entries":["b","b"]}'],
    ['{"entries":[]}', '{"entries":[{"path":"a","min":4}]}'],
    ['{"entries":[]}', '{"entries":[{"path":"a","count":-4}]}'],
    ['{"entries":[]}', '{"entries":[{"file":"a"},"b"]}'],
    ['{"counts":{"a":2}}', '{"counts":{"a":9007199254740991,"b":3}}'],
    ['{"total":3}', '{"total":2}', ".github/limits-baseline.json"],
  ] as const) {
    const result = compare(before, after, where);
    assert.equal(result.blocking, 1, after);
    assert.equal(result.findings[0]?.kind, "protected", after);
  }
  assert.equal(checkEvidence([{ path, before: "5", after: "6" }]).findings.length, 0);
  const ordinary = checkEvidence([{ path: "settings.json", before: "5", after: "4" }], [], false, [
    "*.json",
  ]);
  assert.equal(ordinary.findings[0]?.kind, "protected");
  assert.equal(ordinary.blocking, 1);
});

test("audit tracks each increase against its original allowance and credits subsequent tightening", (t) => {
  const baseline = (total: number) => ({ [path]: JSON.stringify({ total }) });
  const { repo, base } = reviewRepository(t, [
    ["base", baseline(7)],
    ["raise", baseline(11)],
    ["partial paydown", baseline(9)],
    ["increase again", baseline(10)],
    ["restore", baseline(7)],
  ]);
  const run = (head: string) => {
    const { window, tip } = revisionWindow(repo, head, base);
    return audit(repo, tip, window, protect, {
      attribution: parseAttribution({
        authors: [{ email: "test@example.invalid", factory: "example" }],
      }),
    });
  };
  const open = run("HEAD~1");
  assert.equal(open.summary.blocking.outstanding, 2);
  assert.deepEqual(
    open.commits.map((c) => c.findings[0]?.status),
    ["outstanding", "event", "outstanding"],
  );
  assert.match(shortlist(open, 1).safeguards[0]!.reason, /baseline/i);
  const paid = run("HEAD");
  assert.equal(paid.summary.blocking.outstanding, 0);
  assert.equal(paid.summary.byKind.ratchet?.resolved, 2);
  assert.equal(paid.summary.byKind.ratchet?.event, 2);
  assert.equal(paid.commits[0]!.findings[0]!.resolvedBy, paid.head);
  assert.deepEqual(paid.summary.ratchets, { tightened: 2, loosened: 2, unchanged: 0, added: 0 });
  assert.equal(paid.factories?.ruleset, paid.ruleset);
  const sample = paid.factories!.groups[0]!;
  for (const period of [sample.baseline, sample.recent]) {
    assert.equal(period.counts["ratchet-tightened"], 1);
    assert.equal(period.counts["ratchet-loosened"], 1);
  }
});

test("an unreadable or unrecognized baseline cannot establish paydown", (t) => {
  for (const after of ["invalid", "a\0b", null]) {
    const { repo, base } = reviewRepository(t, [
      ["initial", { [path]: "2" }],
      ["raise", { [path]: "3" }],
      ["unknown", { [path]: after }],
    ]);
    const { tip, window } = revisionWindow(repo, "HEAD", base);
    const report = audit(repo, tip, window, protect);
    assert.equal(report.commits[0]!.findings[0]!.status, "unknown");
    assert.equal(report.commits[1]!.findings[0]!.kind, "protected");
    assert.equal(report.summary.blocking.outstanding, 1);
  }
});

test("removing the last file pays down an earlier increase", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["initial", { [path]: '{"casts":{"a.ts":1}}' }],
    ["increase", { [path]: '{"casts":{"a.ts":2}}' }],
    ["clear", { [path]: "{}" }],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const result = audit(repo, tip, window, protect);
  assert.equal(result.commits[0]!.findings[0]!.resolvedBy, tip);
  assert.equal(result.summary.blocking.outstanding, 0);
  assert.equal(result.summary.ratchets.tightened, 1);
});

test("a higher leaf or a new entry loosens a flat or falling total", () => {
  for (const [before, after] of [
    [{ counts: { a: 3, b: 1 } }, { counts: { a: 2, b: 2 } }],
    [
      { "a.ts": 3, "b.ts": 1 },
      { "a.ts": 2, "b.ts": 2 },
    ],
    [{ "a.ts": 3 }, { "a.ts": 1, "b.ts": 1 }],
    [{ rule: { "a.ts": 4, "b.ts": 1 } }, { rule: { "a.ts": 1, "b.ts": 2 } }],
    [{ a: { "x.ts": 1 } }, { b: { "x.ts": 1 } }],
    [
      { total: 4, byFile: { "a.ts": 4 } },
      { total: 2, byFile: { "a.ts": 1, "b.ts": 1 } },
    ],
    [{ counts: { a: 1 } }, { counts: { a: 1, b: 0 } }],
    [["a"], ["b"]],
    [[["a", "b"]], [["a", "c"]]],
    [{ cycles: [["a", "b"]] }, { cycles: [["b", "a"]] }],
    [{ entries: [{ path: "a", count: 3 }] }, { entries: [{ path: "b", count: 1 }] }],
  ]) {
    const result = compare(JSON.stringify(before), JSON.stringify(after));
    const change = result.findings[0]!;
    assert.equal(result.blocking, 1, JSON.stringify(after));
    assert.equal(change.ratchet?.direction, "loosened");
    assert.match(change.review!.reason, /increased or a new entry/);
  }
  const reordered = compare('["a","b"]', '["b","a"]');
  assert.equal(reordered.blocking, 0);
  assert.equal(reordered.findings[0]?.ratchet?.direction, "unchanged");
});

test("a different leaf cannot keep a repaid allowance open or cancel an unpaid one", (t) => {
  const map = (a: number, b: number) => ({ [path]: JSON.stringify({ rule: { "a.ts": a, "b.ts": b } }) });
  const { repo, base } = reviewRepository(t, [
    ["start", map(2, 16)],
    ["raise A", map(4, 4)],
    ["partially repay A", map(3, 1)],
    ["restore A and raise B", map(2, 24)],
    ["pay some of B", map(1, 3)],
    ["restore B", map(1, 1)],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const report = audit(repo, tip, window, protect);
  assert.deepEqual(
    report.commits.map((c) => c.findings[0]?.status),
    ["resolved", "event", "resolved", "event", "event"],
  );
  assert.equal(report.commits[0]!.findings[0]!.resolvedBy, report.commits[2]!.commit);
  assert.equal(report.commits[2]!.findings[0]!.resolvedBy, report.head);
  assert.equal(report.summary.blocking.outstanding, 0);
});
