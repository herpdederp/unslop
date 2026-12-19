import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { attribute, confidence, parseAttribution } from "../src/audit/attribution.js";
import { compareFactories, workCategory } from "../src/audit/factories.js";
import { history, iso } from "../src/audit/history.js";
import { git, temporary } from "../src/source.js";

const window = { from: 1_800_000_000, to: 1_800_000_099 };
const commit = "b".repeat(40);
const alias = { name: "Reviewer Bot", factory: "writer" };
const robot = { email: "100+Builder[bot]@users.noreply.github.com", factory: "builder" };
const coAuthors = [alias, robot];
const first = "reviewer bot <private@example.invalid>";
const second = "Hidden name <100+builder[bot]@users.noreply.github.com>";

test("co-author hints require exact caller aliases and never disclose raw identities", () => {
  const map = parseAttribution({ coAuthors });
  const read = (value: string) => attribute(map, commit, "", "", value);
  assert.equal(attribute(parseAttribution({}), commit, "", "", first).source, "unknown");
  assert.equal(read(first).source, "co-author");
  assert.equal(confidence(read(first)), "inferred");
  assert.equal(read("Other " + first).source, "unknown");
  assert.equal(read("Reviewer Bot <broken>").source, "unknown");
  const composite = parseAttribution({ coAuthors: [{ ...alias, email: "private@example.invalid" }] });
  assert.equal(attribute(composite, commit, "", "", first).id, "writer");
  assert.equal(attribute(composite, commit, "", "", first.replace("private", "wrong")).source, "unknown");
  const result = read([first, second, first, "An editor <another@example.invalid>"].join("\n"));
  assert.equal(result.source, "shared");
  assert.equal(result.id, null);
  assert.deepEqual(result.coAuthors, { trailers: 4, unmatched: 1, ambiguous: 0 });
  assert.deepEqual(
    result.contributors?.map((c) => c.id),
    ["builder", "writer"],
  );
  assert.doesNotMatch(JSON.stringify(result), /@|private|Reviewer Bot|another|Hidden name/i);
  const ambiguous = parseAttribution({
    coAuthors: [alias, { ...robot, email: "private@example.invalid" }],
  });
  const conflict = attribute(ambiguous, commit, "", "", first);
  assert.equal(conflict.source, "conflict");
  assert.equal(conflict.coAuthors?.ambiguous, 1);
  for (const invalid of [
    [alias, { ...alias, name: "reviewer bot" }],
    [{ factory: "none" }],
    [robot, { ...robot, email: robot.email.toLowerCase() }],
    [{ ...alias, name: "blank\n" }],
    [{ ...robot, email: "broken" }],
  ])
    assert.throws(
      () => parseAttribution({ coAuthors: invalid }),
      /duplicate-attribution|invalid-attribution-map/,
    );
});

test("co-author mappings accept local Git hosts and reject undecodable identities", () => {
  const map = parseAttribution({ coAuthors: [alias, { ...robot, email: "ci@BuildHost" }] });
  const read = (line: string) => attribute(map, commit, "", "", line);
  assert.equal(read("Builder <CI@buildhost>").id, "builder");
  for (const email of ["broken", "ci@@host", "ci@.host", "ci@host.", "ci\uFFFD@host.invalid"]) {
    assert.equal(read("Reviewer Bot <" + email + ">").source, "unknown");
    assert.throws(() => parseAttribution({ coAuthors: [{ ...robot, email }] }), /invalid-attribution-map/);
  }
  assert.equal(read("Builder\uFFFD <ci@buildhost>").source, "unknown");
  assert.throws(
    () => parseAttribution({ coAuthors: [{ ...alias, name: "Builder\uFFFD" }] }),
    /invalid-attribution-map/,
  );
});

test("a mapped co-author can identify a producer behind a publisher and cannot override stronger evidence", () => {
  const email = "submitter@example.invalid";
  const authors = [{ email, factory: "delivery", scope: "publisher" }];
  const record = { commit, factory: "direct", version: "2" };
  const check = (extra: object, trailers = "", value = first) =>
    attribute(parseAttribution({ coAuthors, authors, ...extra }), commit, email, trailers, value);
  const published = check({});
  assert.equal(published.id, "writer");
  assert.equal(published.supporting?.[0]?.scope, "publisher");
  assert.equal(published.supporting?.[0]?.id, "delivery");
  assert.equal(check({}, "Factory: bad label").source, "conflict");
  const claim = check({}, "Factory: build");
  assert.equal(claim.source, "trailer");
  assert.equal(claim.disputed, true);
  assert.equal(confidence(claim), "disputed");
  const direct = check({ ci: [record] });
  assert.equal(direct.id, "direct");
  assert.equal(direct.disputed, true);
  const corroborated = check({ commits: [{ ...record, factory: "writer" }] }, "", first + "\n" + second);
  assert.equal(corroborated.id, "writer");
  assert.equal(corroborated.contributors?.length, 2);
  assert.equal(confidence(corroborated), "direct");
  assert.equal(check({}, "", second + "\n" + first).source, "shared");
});

test("real repeated Git trailers feed both audit modes and private aliases stay out of all formats", (t) => {
  const temp = temporary("coauthors");
  t.after(() => temp.close());
  const repo = join(temp.path, "project");
  mkdirSync(repo);
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const bodies = [
    "Co-authored-by: " + first + "\nco-authored-by: " + first,
    "Co-authored-by: " + first + "\nCo-Authored-By: " + second,
    "Co-authored-by: " + first + "\n\nAn ordinary paragraph.",
    "Factory: writer\nCo-authored-by: " + second,
    "Co-authored-by: " + second,
  ];
  git(
    repo,
    ["fast-import", "--quiet"],
    Buffer.from(
      bodies
        .map(
          (body, i) =>
            "commit refs/heads/main\ncommitter Integrator <hidden@example.invalid> " +
            (window.from + i) +
            " +0000\n" +
            data("Edit " + i + "\n\n" + body + "\n") +
            "M 100644 inline packages/ui/edit-" +
            i +
            ".ts\n" +
            data("apply();\n") +
            "\n",
        )
        .join("") + "done\n",
    ),
  );
  const map = { coAuthors, markers: ["Co-authored-by"] };
  const rules = join(temp.path, "map.json");
  writeFileSync(rules, JSON.stringify(map));
  const rows = history(repo, "HEAD", window, parseAttribution(map)).rows;
  assert.deepEqual(
    rows.map((r) => r.factory?.source),
    ["co-author", "shared", "unknown", "trailer", "co-author"],
  );
  assert.deepEqual(
    rows.map((r) => r.factory?.markers?.length),
    [1, 1, 0, 1, 1],
  );
  assert.ok(rows.every((row) => row.files.length === 1));
  const run = (...args: string[]) => {
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../src/audit-cli.js", import.meta.url)),
        "--repo",
        repo,
        "--from",
        iso(window.from),
        "--to",
        iso(window.to),
        "--factory-map",
        rules,
        ...args,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(
      result.stdout,
      /hidden@example|private@example|users\.noreply|Reviewer Bot|Hidden name/i,
    );
    return result.stdout;
  };
  const fast = JSON.parse(run("--attribution-only", "--json"));
  const full = JSON.parse(run("--json"));
  assert.deepEqual(fast.monitor, full.factories.monitor);
  assert.deepEqual(fast.assignment, full.factories.assignment);
  assert.equal(fast.landings[0].factoryConfidence, "inferred");
  assert.equal(full.commits[3].factoryConfidence, "disputed");
  assert.equal(full.factories.coverage.total, 5);
  assert.equal(full.factories.coverage.attributed, 3);
  assert.equal(fast.assignment.unassignedShare, 2 / 5);
  assert.equal(fast.assignment.unknownShare, 1 / 5);
  assert.equal(fast.assignment.shared, 1);
  assert.equal(fast.monitor.baseline.counts["multiple-contributors"], 1);
  assert.equal(fast.assignment.contributors.find((x: { id: string }) => x.id === "writer").baseline, 2);
  assert.match(run("--all"), /Mapped co-authors/);
  assert.match(run("--html"), /Comparable work across factories/);
});

test("peer comparisons exclude publishers and disputes and require comparable package, task, source and size", () => {
  const sample = (id: string, task = "feature", area = "ui", size = 1) =>
    Array.from({ length: 40 }, (_, i) => ({
      committedAt: iso(window.from + i),
      factory: { id, scope: "factory" as const, source: "co-author" as const, version: null, task },
      work: workCategory(
        Array.from({ length: size }, (_, n) => ({ path: "packages/" + area + "/" + n + ".ts" })),
      ),
      findings: i < (id === "one" ? 12 : 4) ? [{ kind: "suppression", severity: "blocking" }] : [],
      skipped: [],
    }));
  const one = sample("one");
  const peers = (other: Parameters<typeof compareFactories>[0]) =>
    compareFactories([...one, ...other], window, []).groups.find((g) => g.id === "one")!.peers!;
  const matched = peers([
    ...sample("two"),
    ...one.map((c) => ({ ...c, factory: { ...c.factory, scope: "publisher" as const, id: "shared" } })),
    ...one.map((c) => ({ ...c, factory: { ...c.factory, id: "disputed", disputed: true } })),
  ]);
  assert.equal(matched.status, "adjusted");
  assert.equal(matched.factory.comparable, 40);
  assert.equal(matched.peers.total, 40);
  assert.equal(matched.rates.suppression?.factory, 0.3);
  assert.equal(matched.rates.suppression?.peers, 0.1);
  for (const other of [
    sample("two", "docs"),
    sample("two", "feature", "server"),
    sample("two", "feature", "ui", 3),
    sample("two").map((c) => ({ ...c, factory: { ...c.factory, source: "record" as const } })),
  ]) {
    const comparison = peers(other);
    assert.equal(comparison.status, "incomparable");
    assert.equal(comparison.rates.suppression?.delta, null);
  }
  assert.equal(peers(sample("two").slice(0, 20)).status, "insufficient");
});
