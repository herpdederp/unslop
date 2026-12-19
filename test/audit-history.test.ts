import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseAttribution } from "../src/audit/attribution.js";
import { auditWindow, history, type Window } from "../src/audit/history.js";
import { git, temporary } from "../src/source.js";

const day = 86400;
const at = (time: string) => Date.parse(time) / 1000;

// One first-parent landing per committer time, oldest first.
function repository(t: TestContext, times: number[]) {
  const temp = temporary("audit-history");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (text: string) => "data " + Buffer.byteLength(text) + "\n" + text + "\n";
  const commands = times.map(
    (time, i) =>
      "commit refs/heads/main\ncommitter Integration <bot@example.invalid> " +
      time +
      " +0000\n" +
      data("change " + i) +
      "M 100644 inline lib.js\n" +
      data("run(" + i + ");") +
      "\n",
  );
  git(repo, ["fast-import", "--quiet"], Buffer.from(commands.join("") + "done\n"));
  return repo;
}

test("windows bounded near the epoch or after 2099 select landings by exact committer second", (t) => {
  const y2100 = at("2100-01-01T00:00:00Z");
  const times = [
    day - 1,
    day,
    99_999_999,
    100_000_000,
    at("2026-07-01T00:00:00Z"),
    y2100 - 1,
    y2100,
    y2100 + day - 1,
    y2100 + day,
  ];
  const repo = repository(t, times);
  const landed = (window: Window) => history(repo, "HEAD", window).rows.map((row) => at(row.committedAt));
  assert.deepEqual(landed(auditWindow({ from: "1970-01-01", to: "2030-01-01" })), times.slice(0, 5));
  assert.deepEqual(landed(auditWindow({ from: "2026-07-01", to: "2100-01-01" })), times.slice(4, 8));
  assert.deepEqual(landed({ from: day, to: 99_999_999 }), times.slice(1, 3));
  assert.deepEqual(landed({ from: y2100, to: y2100 + day }), times.slice(6));
});

test("a repository's log encoding cannot hide a shallow boundary inside the audit window", (t) => {
  const repo = repository(t, [day, day + 1, day + 2]);
  writeFileSync(join(repo, ".git", "shallow"), git(repo, ["rev-parse", "HEAD~1"]));
  git(repo, ["config", "i18n.logOutputEncoding", "UTF-16"]);
  const window = { from: day + 1, to: day + 2 };
  const refused = /shallow-audit-window-fetch-more-history/;
  assert.throws(() => history(repo, "HEAD", window), refused);
  assert.throws(() => history(repo, "HEAD", window, parseAttribution({}), "attribution"), refused);
  assert.equal(history(repo, "HEAD", { from: day + 2, to: day + 2 }).rows.length, 1);
});
