import assert from "node:assert/strict";
import test from "node:test";
import { htmlReport } from "../src/audit/html.js";
import { checkEvidence } from "../src/evidence/check.js";
import { helper, hooks, install, replay, source, split } from "./split-hooks.js";

test("a split with identical local hooks preserves every test and check in both commands", (t) => {
  const { report, result } = replay(t, split("inline"));
  assert.equal(report.blocking, 0);
  assert.deepEqual(
    report.findings.map((f) => f.kind),
    ["test-moved", "test-moved"],
  );
  assert.deepEqual(
    report.findings.map((f) => f.movedFrom?.path),
    [source, source],
  );
  assert.equal(report.counts.assertions.preserved, 4);
  assert.equal(report.counts.assertions.removed, 0);
  assert.equal(result.endpoints.net.tests, 0);
  assert.equal(result.endpoints.net.assertions, 0);
});

test("a move cannot erase dropped, changed or unreachable setup", () => {
  for (const [description, mode, original, replacement] of [
    ["no hooks", "inline", hooks, ""],
    ["different setup", "inline", hooks, hooks.replace("reset", "resetAll")],
    [
      "same text with a different binding",
      "extracted",
      'import { reset, release } from "./fixtures";',
      'import { reset, release } from "./other";',
    ],
    ["missing teardown", "extracted", hooks, "beforeEach(reset);"],
    ["unused installer", "extracted", install, install.replace("prepare();", "")],
    [
      "conditional installer",
      "extracted",
      install,
      install.replace("prepare();", "if (enabled) prepare();"),
    ],
    ["hooks registered twice", "extracted", install, install + "prepare();"],
    ["wrong lifecycle", "extracted", hooks, hooks.replace("afterEach", "afterAll")],
  ] as const) {
    const changes = split(mode);
    const modified = changes.map((c) => ({ ...c, after: c.after?.replace(original, replacement) }));
    assert.notDeepEqual(
      modified.map((c) => c.after),
      changes.map((c) => c.after),
      description,
    );
    const report = checkEvidence(modified);
    assert.equal(report.counts.net.tests, 0, description);
    assert.equal(report.counts.net.assertions, 0, description);
    assert.ok(report.blocking > 0, description);
    assert.ok(!report.findings.some((f) => f.kind === "test-moved"), description);
  }
});

test("duplicate destinations, disabled registrations and dead code do not prove a move", () => {
  for (const variant of ["duplicate", "skip", "unreachable"]) {
    const changes = split("inline");
    const target = changes[1]!;
    if (variant === "duplicate")
      changes.push({ path: "packages/ledger/test/extra.test.ts", after: target.after });
    else target.after = target.after!.replace("it(", variant === "skip" ? "it.skip(" : "if (false) it(");
    const { findings } = checkEvidence(changes);
    assert.ok(
      findings.some((f) => f.severity === "blocking" && f.output === "row 0"),
      variant,
    );
    assert.ok(!findings.some((f) => f.movedFrom?.scope === "row 0"), variant);
    assert.ok(
      findings.some((f) => f.movedFrom?.scope === "row 1"),
      variant,
    );
  }
});

test("unresolved setup cannot let unrelated checks cancel a loss", () => {
  const changes = split("extracted").filter((c) => c.path !== helper);
  const file = changes[1]!;
  file.after = file.after!.replace("row 0", "other").replace("price(0)", "otherPrice(0)");
  const { findings, counts } = checkEvidence(changes);
  assert.equal(counts.net.tests, 0);
  assert.equal(counts.net.assertions, 0);
  assert.ok(
    findings.some(
      (f) =>
        f.kind === "assertion-removed" &&
        f.output === "row 0" &&
        f.review?.subject === "price()" &&
        f.severity === "blocking",
    ),
  );
});

test("a retitle with an extra check must preserve the order of actions", () => {
  const observe = 'expect(status()).toBe("ready");';
  const act = "publish();";
  const extra = "expect(sent()).toBe(1);";
  const before = `it("ready", () => { ${observe} ${act} });`;
  const compare = (body: string) =>
    checkEvidence([{ path: source, before, after: `it("ready then sent", () => { ${body} });` }]);
  const stronger = compare(observe + act + extra);
  assert.equal(stronger.blocking, 0);
  assert.ok(stronger.findings.some((f) => f.kind === "test-renamed"));
  const reordered = compare(act + observe + extra);
  assert.ok(reordered.blocking > 0);
  assert.ok(!reordered.findings.some((f) => f.kind === "test-renamed"));
});

test("larger splits keep all move IDs and grow the JSON and offline report proportionally", (t) => {
  function measure(size: number) {
    const { result } = replay(t, split("inline", size));
    const ids = result.commits[0]!.findings.filter((f) => f.kind === "test-moved").map((f) => f.id);
    assert.equal(new Set(ids).size, size);
    assert.equal(result.summary.blocking.introduced, 0);
    const json = Buffer.byteLength(JSON.stringify(result));
    const page = htmlReport(result);
    const data = page.match(/<script type="application\/json" id="report">([\s\S]*?)<\/script>/);
    assert.ok(data?.[1]);
    const embedded = JSON.parse(data[1]) as typeof result;
    assert.deepEqual(embedded.summary, result.summary);
    assert.deepEqual(
      embedded.commits[0]!.findings.map((f) => f.id),
      ids,
    );
    return { json, html: Buffer.byteLength(page) };
  }
  // Four times as many registrations. Allow room for longer titles, paths and line numbers.
  const small = measure(12),
    large = measure(48);
  assert.ok(large.json <= 5 * small.json, JSON.stringify({ small, large }));
  assert.ok(large.html - large.json <= 64 * 1024, JSON.stringify(large));
});

test("a split that extracts the same hooks to a named installer retains both checks per test", (t) => {
  const { report, result } = replay(t, split("extracted"));
  assert.equal(report.counts.net.tests, 0);
  assert.equal(report.counts.net.assertions, 0);
  assert.equal(report.blocking, 0);
  const moves = report.findings.filter((f) => f.kind === "test-moved");
  assert.deepEqual(
    moves.map((f) => f.movedFrom),
    [
      { path: source, scope: "row 0" },
      { path: source, scope: "row 1" },
    ],
  );
  assert.equal(report.counts.assertions.preserved, 4);
  assert.equal(report.counts.assertions.added, 0);
  assert.equal(report.counts.assertions.removed, 0);
  assert.deepEqual(report.counts.concentrated, []);
  assert.equal(result.summary.blocking.outstanding, 0);
});

test("a retained file and a new sibling can share the same extracted setup", () => {
  const [original, even, ...other] = split("extracted");
  const changes = [{ ...original!, after: even!.after }, ...other];
  const { findings, counts, blocking } = checkEvidence(changes);
  assert.equal(blocking, 0);
  assert.deepEqual(
    findings.filter((f) => f.kind === "test-moved").map((f) => f.movedFrom?.scope),
    ["row 1"],
  );
  assert.ok(!findings.some((f) => f.kind === "test-setup-changed"));
  assert.equal(counts.assertions.preserved, 4);
});

test("merging topic files back and inlining their hooks is independent of change order", () => {
  const changes = split("extracted").map(({ path, before, after }) => ({
    path,
    before: after,
    after: before,
  }));
  for (const order of [changes, changes.toReversed()]) {
    const { findings, blocking, counts } = checkEvidence(order);
    assert.equal(blocking, 0);
    assert.deepEqual(
      findings
        .filter((f) => f.kind === "test-moved")
        .map((f) => f.movedFrom?.scope)
        .sort(),
      ["row 0", "row 1"],
    );
    assert.equal(counts.assertions.preserved, 4);
  }
});

test("the missing check in a split remains linked to its original test and line", () => {
  const changes = split("extracted");
  const odd = changes[2]!;
  odd.after = odd.after!.replace('expect(currency(1)).toBe("EUR");', "");
  const { counts, findings } = checkEvidence(changes);
  assert.equal(counts.net.tests, 0);
  assert.equal(counts.net.assertions, -1);
  const losses = findings.filter((f) => f.severity === "blocking");
  assert.deepEqual(
    losses.map((f) => [f.kind, f.output, f.review?.subject, f.path, f.side, f.line]),
    [["assertion-removed", "row 1", "currency()", source, "before", 6]],
  );
  assert.equal(counts.assertions.removed, 1);
  assert.equal(counts.assertions.preserved, 3);
  assert.ok(findings.some((f) => f.kind === "test-moved" && f.movedFrom?.scope === "row 0"));
});

test("a suite retitle keeps file hooks while moving a hook across suite boundaries needs review", () => {
  const check = 'it("control", () => expect(ready()).toBe(true));';
  const group = (body: string) => 'describe("group", () => {' + body + "});";
  const before = hooks + group(check);
  const renamed = checkEvidence([{ path: source, before, after: before.replace("group", "updated") }]);
  assert.equal(renamed.blocking, 0);
  assert.equal(renamed.counts.assertions.preserved, 1);
  const rescope = checkEvidence([{ path: source, before, after: group(hooks + check) }]);
  assert.ok(rescope.findings.some((f) => f.kind === "test-setup-changed"));
});

test("an extra imported assertion leaves prior setup intact, rebinding an existing input does not", () => {
  const before = 'import { rate } from "./one"; it("price", () => { expect(rate()).toBe(1); });';
  const after = 'import { tax } from "./extra"; ' + before.replace("});", " expect(tax()).toBe(0); });");
  const added = checkEvidence([{ path: source, before, after }]);
  assert.equal(added.counts.assertions.preserved, 1);
  assert.equal(added.counts.assertions.added, 1);
  assert.ok(!added.findings.some((f) => f.kind === "test-setup-changed"));
  const changed = checkEvidence([{ path: source, before, after: before.replace("./one", "./two") }]);
  assert.ok(changed.findings.some((f) => f.kind === "test-setup-changed"));
});

test("only unmatched test losses count toward the half-file review marker", () => {
  const changes = split("extracted", 4);
  changes[2]!.after = changes[2]!.after!.replace(/it\("row 3".*/, "");
  const report = checkEvidence(changes);
  assert.deepEqual(report.counts.concentrated, []);
  assert.deepEqual(
    report.findings.filter((f) => f.kind === "test-deletion").map((f) => f.output),
    ["row 3"],
  );
  changes[1]!.after = changes[1]!.after!.replace(/it\("row 2".*/, "");
  assert.deepEqual(checkEvidence(changes).counts.concentrated, [source]);
});

test("inlining setup at a stable path suppresses only a verified installer deletion", () => {
  const [original, even, , setup] = split("extracted");
  const changes = [
    { path: source, before: even!.after, after: original!.before!.replace(/it\("row 1".*/, "") },
    { path: helper, before: setup!.after },
    { path: "test/unknown.ts", before: "setup();" },
  ];
  const report = checkEvidence(changes);
  assert.deepEqual(
    report.findings.filter((f) => f.kind === "test-deletion").map((f) => f.path),
    ["test/unknown.ts"],
  );
  assert.equal(report.counts.assertions.preserved, 2);
});

test("aliased callback bindings retain order, frequency and module identity", () => {
  const changes = split("extracted");
  const setup = changes.find((c) => c.path === helper)!;
  setup.after = setup
    .after!.replace("reset, release", "reset as start, release as finish")
    .replace("beforeEach(reset)", "beforeEach(start)")
    .replace("afterEach(release)", "afterEach(finish)");
  assert.equal(checkEvidence(changes).blocking, 0);
  setup.after = setup.after.replace(
    "beforeEach(start);\nafterEach(finish);",
    "afterEach(finish);\nbeforeEach(start);",
  );
  assert.ok(checkEvidence(changes).blocking > 0);
});

for (const variant of ["absent module", "unresolved re-export", "side-effect import", "cycle"]) {
  test(`a plausible move with ${variant} stays visible without a direct loss claim`, () => {
    const changes = split("extracted").filter((c) => variant !== "absent module" || c.path !== helper);
    if (variant === "unresolved re-export")
      changes.find((c) => c.path === helper)!.after = 'export { install } from "./unknown";';
    if (variant === "cycle") {
      const setup = changes.find((c) => c.path === helper)!;
      setup.after = 'import { loop } from "./even.test";\n' + setup.after;
    }
    if (variant === "side-effect import") {
      for (const c of changes) {
        if (c.path === helper)
          c.after =
            'import "./unknown-environment";\n' +
            c.after!.replace("export function install() {\n", "").replace(/}\s*$/, "");
        else if (c.after) c.after = c.after.replace(install, 'import "./ledger.testing";\n');
      }
    }
    const { findings, counts } = checkEvidence(changes);
    assert.equal(counts.incomplete, false);
    const risks = findings.filter((f) => f.kind === "test-deletion" || f.kind === "assertion-removed");
    assert.ok(risks.length > 0);
    assert.ok(risks.every((f) => f.review?.confidence === "contextual" && f.severity === "blocking"));
    assert.ok(!findings.some((f) => f.kind === "test-moved"));
  });
}
