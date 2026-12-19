import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";

const scan = (before: string, after: string) =>
  checkEvidence([{ path: "src/view.test.ts", before, after }]);

function rejected(before: string, candidates: string[]) {
  for (const after of candidates) {
    const { findings } = scan(before, after);
    for (const kind of ["test-deletion", "assertion-removed"])
      assert.ok(
        findings.some((f) => f.kind === kind && f.severity === "blocking"),
        after,
      );
    assert.ok(!findings.some((f) => f.kind === "test-renamed"), after);
  }
}

const oldResult = `it("address", () => {
  const url = directions(store, "mobile");
  expect(url).toContain("geo");
});`;
const expanded = `it("addresses and place names", () => {
  const coords = directions(store, "mobile");
  expect(coords).toBe("maps?coords=123");
  const url = directions({name: "park"}, "mobile");
  expect(url).toBe("maps?query=park");
});`;

test("Fridge-Check #7 pairs the original invocation with its new expectation, even if a different case reuses the old name", () => {
  const result = scan(oldResult, expanded);
  assert.equal(result.blocking, 0);
  assert.deepEqual(
    result.findings.map((f) => [f.kind, f.review?.confidence]),
    [
      ["test-renamed", "contextual"],
      ["expectation-changed", "contextual"],
    ],
  );
  assert.equal(result.findings[1]?.line, 3);
  assert.equal(result.counts.assertions.uncertain, 1);
  assert.equal(result.counts.assertions.added, 1);
  assert.equal(result.counts.assertions.preserved, 0);
});

test("a second case cannot hide a different input, a weak matcher, a guard or ambiguous replacements", () => {
  rejected(oldResult, [
    expanded.replace("store", "other"),
    expanded.replace("directions", "other"),
    expanded.replace("const coords", "let coords"),
    expanded.replace("toBe", "toContain"),
    expanded.replace("toBe", "not.toBe"),
    expanded.replace("maps?coords=123", ""),
    expanded.replace("expect(coords)", "expect(url)"),
    expanded.replace("expect(coords)", "if (ok) expect(coords)"),
    expanded.replace("it(", "it.skip("),
    expanded.replace("it(", "it.only("),
    "beforeEach(reset);" + expanded,
    'describe("new", () => {' + expanded + "});",
    expanded + expanded.replace("addresses", "locations"),
  ]);
});

const oldRender = `it("results", async () => {
  render(page);
  expect(screen.title).toBe("results");
  await waitFor(() => expect(screen.count).toBe(3));
  expect(screen.ready).toBe(true);
});`;
const deferred = `it("pending and completed results", async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  api.getPage.mockReturnValueOnce(pending);
  const { container } = render(page);
  expect(screen.title).toBe("results");
  const button = screen.getByRole("button");
  expect(button).toBeDisabled();
  finish!(data);
  await waitFor(() => expect(screen.count).toBe(3));
  expect(container.querySelector(".spinner")).toBeNull();
  expect(screen.ready).toBe(true);
});`;

test("Jules #484 retains every ordered check but asks for review of a newly deferred mock", () => {
  const result = scan(oldRender, deferred);
  assert.equal(result.blocking, 0);
  assert.ok(
    result.findings.some((f) => f.kind === "test-renamed" && f.review?.confidence === "contextual"),
  );
  assert.ok(result.findings.some((f) => f.kind === "test-setup-changed"));
  assert.equal(result.counts.assertions.uncertain, 3);
  assert.equal(result.counts.assertions.added, 2);
  assert.equal(result.counts.assertions.removed, 0);
  const extra = scan(oldRender, deferred.replace("expect(button)", "expect(true)"));
  assert.ok(extra.findings.some((f) => f.kind === "literal-assertion" && f.severity === "blocking"));
});

test("a deferred mock cannot hide a missing original action, changed assertion, skip or unrelated setup", () => {
  rejected(oldRender, [
    deferred.replace("render(page)", "render(other)"),
    deferred.replace("expect(screen.title)", "if (ok) expect(screen.title)"),
    deferred.replace("expect(screen.ready).toBe(true);", ""),
    deferred.replace("toBe(3)", "toBeTruthy()"),
    deferred.replace("await waitFor", "waitFor"),
    deferred.replace("finish = resolve", "finish = ignore"),
    deferred.replace("finish!(data)", "finish?.(data)"),
    deferred.replace("finish!(data)", "replace(data)"),
    deferred.replace("finish!(data)", "return; finish!(data)"),
    deferred.replace("getByRole", "update"),
    deferred.replace("const { container }", "const { screen }"),
    deferred.replace("it(", "it.skip("),
    deferred + deferred.replace("pending and completed", "completed"),
  ]);
});
