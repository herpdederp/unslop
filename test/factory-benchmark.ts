import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { attribute, parseAttribution, type Attribution } from "../src/audit/attribution.js";
import { history, revisionWindow } from "../src/audit/history.js";
import { audit, type AuditReport } from "../src/audit/report.js";
import { git } from "../src/source.js";
import pins from "./fixtures/factories/pins.json" with { type: "json" };

type Pin = (typeof pins)[number];
const fixtures = "test/fixtures/factories";

// Each file starts with the complete first-parent chain, oldest first.
// Unmatched PRs at the end stay in the feed as negative controls.
export function snapshot(pin: Pin) {
  const lines = readFileSync(join(fixtures, pin.cache + ".tsv"), "utf8")
    .trimEnd()
    .split(/\r?\n/);
  assert.equal(lines.shift(), "sha\tpr\tmergedAt\tauthor\tcredit");
  const rows = lines.map((line) => {
    const fields = line.split("\t");
    assert.equal(fields.length, 5);
    const [sha, number, mergedAt, login, credit] = fields as [string, string, string, string, string];
    assert.match(sha, /^[a-f0-9]{40}$/);
    assert.match(credit, /^(yes|-|outside)$/);
    if (number === "-") {
      assert.equal(mergedAt, "-");
      assert.equal(login, "-");
      assert.notEqual(credit, "outside");
    } else {
      assert.match(login, /^(other|app\/[a-z0-9-]+)$/);
    }
    const pr =
      number === "-"
        ? undefined
        : { number: Number(number), mergedAt, author: { login }, mergeCommit: { oid: sha }, labels: [] };
    return {
      sha,
      pr,
      published: login === pin.app,
      credited: credit === "yes",
      outside: credit === "outside",
    };
  });
  assert.equal(new Set(rows.map((r) => r.sha)).size, rows.length);
  const github = rows.flatMap((r) => (r.pr ? [r.pr] : []));
  const chain = rows.filter((r) => !r.outside);
  assert.equal(chain.length, pin.commits);
  assert.equal(chain.at(-1)?.sha, pin.head);
  assert.equal(chain.filter((r) => r.published).length, pin.landings);
  assert.equal(chain.filter((r) => r.credited).length, pin.credits);
  assert.equal(chain.filter((r) => r.credited && !r.published).length, pin.extra);
  const published = new Set(chain.filter((r) => r.published).map((r) => r.pr!.number));
  for (const number of pin.blocked) assert.ok(published.has(number), pin.project + " #" + number);
  const attribution = parseAttribution({}, { github, knownAgents: true });
  function verify(actual: { commit: string; factory?: Attribution }[]) {
    assert.equal(actual.length, chain.length);
    for (const [i, { commit, factory }] of actual.entries()) {
      const row = chain[i]!;
      assert.equal(commit, row.sha);
      assert.ok(factory);
      assert.equal(factory.pr, row.pr?.number, commit);
      const id = row.published ? pin.agent + "-publisher" : row.credited ? pin.agent + "-credit" : null;
      assert.equal(factory.id, id, commit);
      assert.equal(
        factory.scope,
        row.published ? "publisher" : row.credited ? "workflow" : undefined,
        commit,
      );
      assert.equal(
        factory.source,
        row.published ? "github-author" : row.credited ? "co-author" : "unknown",
        commit,
      );
      assert.ok(!factory.disputed, commit);
      assert.deepEqual(
        factory.contributors?.map((c) => c.id) ?? [],
        row.credited ? [pin.agent + "-credit"] : [],
        commit,
      );
    }
  }
  return { chain, github, attribution, verify };
}

// Exercise all the pinned identities offline even in checkouts without a Git cache.
export function verifySnapshot(pin: Pin) {
  const { chain, github, attribution, verify } = snapshot(pin);
  const plain = parseAttribution({}, { github });
  verify(
    chain.map(({ sha, credited }) => {
      const credit = credited ? "Agent <" + pin.email + ">" : "";
      assert.equal(attribute(plain, sha, "", "", credit).id, null);
      return { commit: sha, factory: attribute(attribution, sha, "", "", credit) };
    }),
  );
}

function repository(pin: Pin, cache: string, fetch: boolean) {
  const path = join(cache, pin.cache + ".git");
  if (!existsSync(path)) {
    assert.ok(fetch, "Missing " + path + ". Use --fetch to download the pinned public history.");
    mkdirSync(cache, { recursive: true });
    const stage = mkdtempSync(join(cache, pin.cache + "-"));
    git(stage, ["init", "--bare", "--quiet"]);
    git(stage, [
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      "--depth=" + (pin.commits + 1),
      "https://github.com/" + pin.project + ".git",
      pin.head + ":refs/heads/pinned",
    ]);
    revisionWindow(stage, pin.head, pin.after);
    renameSync(stage, path);
  }
  return path;
}

type Landing = AuditReport["commits"][number];

// Check particular findings as well as PR totals. Another finding on the same
// PR must not conceal a lost warning or the return of a reviewed false alarm.
function reviewed(pin: Pin, commits: Landing[]) {
  function findings(pr: number) {
    const c = commits.find((c) => c.factory?.pr === pr);
    assert.ok(c?.work, pin.project + " #" + pr);
    return c.findings;
  }
  switch (pin.cache) {
    case "pum":
      assert.ok(
        findings(35).some((f) => f.kind === "suppression" && f.severity === "blocking" && f.line === 1),
      );
      break;
    case "droid-action":
      assert.ok(
        findings(336).some((f) => f.kind === "test-env-fixture" && f.severity === "info" && f.line === 37),
      );
      // A separately published revert of the same fixture also removes a test.
      assert.ok(findings(337).some((f) => f.kind === "test-deletion" && f.severity === "blocking"));
      break;
    case "fridge":
      assert.ok(
        findings(7).some(
          (f) =>
            f.kind === "expectation-changed" &&
            f.output.includes("Android") &&
            f.review?.classification === "uncertain",
        ),
      );
      break;
    case "goodgraph": {
      const losses = findings(24).filter((f) => f.kind === "test-deletion");
      assert.equal(losses.length, 2);
      assert.ok(losses.every((f) => f.severity === "blocking" && f.review?.confidence === "contextual"));
      break;
    }
    case "react-ddd-inventory-client":
      assert.ok(
        findings(150).some(
          (f) => f.kind === "matcher-widened" && f.severity === "blocking" && f.line === 137,
        ),
      );
      assert.ok(
        !findings(484).some((f) => f.severity === "blocking" && f.output.includes("loading skeleton")),
      );
      assert.ok(
        findings(484).some(
          (f) =>
            f.kind === "test-renamed" &&
            f.review?.confidence === "contextual" &&
            f.output.includes("loading skeleton"),
        ),
      );
      assert.deepEqual(
        findings(484)
          .filter((f) => f.severity === "blocking")
          .map((f) => f.line)
          .sort((a, b) => a! - b!),
        [134, 138, 144],
      );
      break;
    case "agent-canvas":
      assert.ok(!findings(314).some((f) => f.severity === "blocking"));
      break;
  }
}

export function verifyReport(pin: Pin, report: AuditReport, verify = snapshot(pin).verify) {
  assert.equal(report.head, pin.head);
  assert.equal(report.after, pin.after);
  verify(report.commits);
  const publisher = report.factories?.groups.find((g) => g.scope === "publisher");
  assert.ok(publisher);
  assert.equal(publisher.id, pin.agent + "-publisher");
  assert.equal(publisher.total, pin.landings);
  assert.equal(publisher.baseline.eligible + publisher.recent.eligible, pin.eligible);
  const eligible = report.commits.filter((c) => c.factory?.scope === "publisher" && c.work);
  assert.equal(eligible.length, pin.eligible);
  const blocked = eligible
    .filter((c) => c.findings.some((f) => f.severity === "blocking"))
    .map((c) => c.factory!.pr!)
    .sort((a, b) => a - b);
  assert.equal(publisher.baseline.counts.blocked! + publisher.recent.counts.blocked!, blocked.length);
  reviewed(pin, report.commits);
  assert.deepEqual(blocked, pin.blocked, pin.project + " changed its set of flagged PRs");
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      cache: { type: "string", default: ".work/factory-check" },
      only: { type: "string" },
      fetch: { type: "boolean" },
      "metadata-only": { type: "boolean" },
    },
  });
  const output = "reports/factory-benchmark";
  if (!values["metadata-only"]) mkdirSync(output, { recursive: true });
  const selection = pins.filter((pin) => values.only === undefined || values.only === pin.project);
  assert.ok(selection.length, "Use --only OWNER/REPO from test/fixtures/factories/pins.json");
  for (const pin of selection) {
    console.log("Checking", pin.project);
    const repo = repository(pin, values.cache, !!values.fetch);
    const { attribution, verify } = snapshot(pin);
    const { window } = revisionWindow(repo, pin.head, pin.after);
    if (values["metadata-only"]) {
      verify(history(repo, pin.head, window, attribution, "attribution").rows);
    } else {
      const report = audit(repo, pin.head, window, [], { attribution });
      writeFileSync(join(output, pin.cache + ".json"), JSON.stringify(report));
      verifyReport(pin, report, verify);
      console.log("  Publisher PRs flagged", pin.blocked.length, "of", pin.eligible);
    }
    console.log(
      " ",
      pin.commits + " commits,",
      pin.landings + " publisher matches,",
      pin.extra + " extra credits",
    );
  }
  console.log(values["metadata-only"] ? "Verified attribution." : "Verified audits in " + output);
}
