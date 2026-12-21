import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { attribute, confidence, parseAttribution } from "../src/audit/attribution.js";
import { history } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { changeSizes } from "../src/audit/size.js";
import { git, temporary } from "../src/source.js";

const sha = "a".repeat(40);
const knownAgents = true;
const devin = "158243242+devin-ai-integration[bot]@users.noreply.github.com";
const jules = "161369871+google-labs-jules[bot]@users.noreply.github.com";
const droid = "138933559+factory-droid[bot]@users.noreply.github.com";
const copilot = "198982749+Copilot@users.noreply.github.com";
const cliCredit = "223556219+Copilot@users.noreply.github.com";
const credit = (email: string) => "Bot <" + email + ">";
const pr = (login: string | null, oid = sha) => ({
  mergeCommit: { oid },
  number: 7,
  author: login ? { login } : null,
  mergedAt: "2026-01-01T00:00:00Z",
  labels: [{ name: "docs" }],
});

test("known agents match exact PR logins and independently record bot credits only on request", () => {
  for (const [id, email, ...logins] of [
    ["Factory-Droid", droid, "app/factory-droid", "factory-droid[bot]"],
    ["Jules", jules, "app/google-labs-jules", "google-labs-jules[bot]"],
    ["Devin", devin, "app/devin-ai-integration", "devin-ai-integration[bot]"],
    ["Copilot", copilot, "app/copilot-swe-agent", "Copilot", "copilot-swe-agent[bot]"],
    ["Copilot", cliCredit, "Copilot"],
  ] as const) {
    for (const login of logins) {
      const github = [pr(login.toUpperCase())];
      const raw = credit(email.toUpperCase());
      const off = attribute(parseAttribution({}, { github }), sha, "", "", raw);
      assert.deepEqual(off, { pr: 7, id: null, source: "unknown", version: null });
      const map = parseAttribution({}, { github, knownAgents });
      const result = attribute(map, sha, "", "", raw + "\n" + raw);
      assert.equal(result.id, id + "-publisher");
      assert.equal(result.pr, 7);
      assert.equal(result.source, "github-author");
      assert.equal(result.scope, "publisher");
      assert.equal(confidence(result), "inferred");
      assert.deepEqual(result.contributors, [
        { id: id + "-credit", scope: "workflow", source: "co-author", version: null },
      ]);
      assert.doesNotMatch(JSON.stringify(result), /@|Bot|knownPublisher/);
      const other = attribute(map, "b".repeat(40), "", "", raw);
      assert.equal(other.id, id + "-credit");
      assert.equal(other.source, "co-author");
      assert.equal(other.scope, "workflow");
      assert.equal(other.pr, undefined);
    }
  }
});

test("CLI and cloud aliases deduplicate without converting a workflow into a publisher", () => {
  const map = parseAttribution({}, { knownAgents });
  const result = attribute(map, sha, "", "", credit(cliCredit) + "\n" + credit(copilot));
  assert.equal(result.id, "Copilot-credit");
  assert.equal(result.contributors?.length, 1);
  assert.equal(result.scope, "workflow");
  assert.equal(result.coAuthors?.trailers, 2);
  const explicit = parseAttribution(
    { coAuthors: [{ email: cliCredit, factory: "local" }] },
    { knownAgents },
  );
  assert.equal(attribute(explicit, sha, "", "", credit(cliCredit)).id, "local");
  assert.equal(attribute(map, sha, cliCredit, "", credit(cliCredit + ".invalid")).source, "unknown");
});

test("a shared vendor mailbox requires an exact known credit, and private domains remain opt-in", () => {
  const map = parseAttribution({}, { knownAgents });
  const raw = "Claude Opus 5.5 <noreply@anthropic.com>";
  assert.equal(attribute(parseAttribution({}), sha, "", "", raw).source, "unknown");
  const found = attribute(map, sha, "", "", raw);
  assert.equal(found.id, "Claude-credit");
  assert.equal(found.scope, "workflow");
  for (const unknown of [
    raw.replace("5.5", "5.5 Preview"),
    raw.replace("anthropic.com", "example.org"),
    "Other <noreply@anthropic.com>",
  ])
    assert.equal(attribute(map, sha, "", "", unknown).source, "unknown");
  const aliases = ["build[bot]@foo.example", "build[bot]@bar.example"];
  const custom = parseAttribution(
    { coAuthors: aliases.map((email) => ({ email, factory: "build", scope: "workflow" })) },
    { knownAgents },
  );
  for (const email of aliases) assert.equal(attribute(custom, sha, "", "", credit(email)).id, "build");
  assert.equal(attribute(custom, sha, "", "", credit("build[bot]@else.example")).source, "unknown");
});

test("bot credits follow a complete login across supported enterprise mail domains", () => {
  const builtin = parseAttribution({}, { knownAgents });
  const bot = "shop-implementation[bot]";
  const custom = parseAttribution(
    { coAuthors: [{ bot: "Shop-Implementation[bot]", factory: "team", scope: "workflow" }] },
    { knownAgents },
  );
  for (const domain of [
    "github.com",
    "ghe.com",
    "tenant.ghe.com",
    "users.noreply.github.com",
    "users.noreply.tenant.ghe.com",
  ]) {
    const raw = credit("123+" + bot.toUpperCase() + "@" + domain) + "\n" + credit(bot + "@ghe.com");
    const found = attribute(builtin, sha, "", "", raw);
    assert.equal(found.id, "shop-implementation-credit");
    assert.equal(found.scope, "workflow");
    assert.equal(found.contributors?.length, 1);
    assert.equal(found.coAuthors?.unmatched, 0);
    assert.equal(attribute(custom, sha, "", "", raw).id, "team");
    assert.equal(attribute(parseAttribution({}), sha, "", "", raw).id, null);
  }
  for (const email of [
    bot + "@ghe.com.invalid",
    bot + "@fakegithub.com",
    bot + "@host.invalid",
    "other[bot]@ghe.com",
    "shop-implementation@ghe.com",
    "bad+" + bot + "@github.com",
  ]) {
    assert.equal(attribute(builtin, sha, "", "", bot + " <" + email + ">").id, null, email);
    assert.equal(attribute(custom, sha, "", "", credit(email)).id, null, email);
  }
  for (const alias of [{ bot: "foo" }, { bot, email: "a@b" }, { bot, name: "someone" }])
    assert.throws(() => parseAttribution({ coAuthors: [{ ...alias, factory: "build" }] }));
});

test("only newly merged branch trailers inform a single otherwise unassigned landing", (t) => {
  const temp = temporary("branch-credits");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const tr = (email: string) => "Co-authored-by: " + credit(email);
  function commit(n: number, parents: number[], msg = "", main = false) {
    const time = 1800000000 + n;
    return (
      "commit refs/heads/" +
      (main ? "main" : "side" + n) +
      "\nmark :" +
      n +
      "\ncommitter Editor <person@example.invalid> " +
      time +
      " +0000\n" +
      data("Change " + n + "\n\n" + msg + "\n") +
      parents.map((p, i) => (i ? "merge" : "from") + " :" + p + "\n").join("") +
      "M 100644 inline file" +
      n +
      ".ts\n" +
      data("run();") +
      "\n"
    );
  }
  const input = [
    commit(1, [], tr(jules), true),
    commit(2, [1], tr(copilot)),
    commit(3, [2], tr(cliCredit)),
    commit(4, [1, 3], "", true),
    commit(5, [3]),
    commit(6, [4, 5], "", true),
    commit(7, [6], tr(jules)),
    commit(8, [7], tr(devin)),
    commit(9, [6, 8], "", true),
    commit(10, [9], "Factory: team\nFactory-Version: v2"),
    commit(11, [9, 10], "", true),
    commit(12, [11], tr(devin)),
    commit(13, [11, 12], "Factory: own", true),
    commit(14, [13], tr(devin)),
    commit(15, [13, 14], "", true),
    commit(16, [15], "Factory: bad label"),
    commit(17, [15, 16], "", true),
  ];
  git(repo, ["fast-import", "--quiet"], Buffer.from(input.join("") + "done\n"));
  const window = { from: 1800000004, to: 1800000017 };
  const record = git(repo, ["rev-parse", "HEAD~1"]).toString().trim();
  const map = parseAttribution({ commits: [{ commit: record, factory: "direct" }] }, { knownAgents });
  const rows = history(repo, "HEAD", window, map, "attribution").rows;
  const report = audit(repo, "HEAD", window, [], { attribution: map });
  assert.deepEqual(
    rows.map((r) => r.factory),
    report.commits.map((r) => r.factory),
  );
  assert.deepEqual(
    rows.map((r) => [r.factory?.source, r.factory?.id]),
    [
      ["branch", "Copilot-credit"],
      ["unknown", null],
      ["shared", null],
      ["branch", "team"],
      ["trailer", "own"],
      ["record", "direct"],
      ["conflict", null],
    ],
  );
  assert.deepEqual(rows[0]!.factory!.branch, { commits: 2, credited: 2 });
  assert.equal(rows[0]!.factory!.contributors?.length, 1);
  assert.equal(rows[2]!.factory!.contributors?.length, 2);
  assert.equal(rows[3]!.factory!.version, "v2");
  assert.equal(report.commits[3]!.factoryConfidence, "inferred");
  assert.equal(report.factories!.assignment.total, 7);
  const stats = changeSizes(
    repo,
    rows.map((r) => r.commit),
  );
  for (const row of rows)
    assert.equal(stats.get(row.commit)?.added, 1, "count only the merge diff against the first parent");
  assert.doesNotMatch(JSON.stringify(report), /noreply|person@example/);
  const plain = history(repo, "HEAD", window, parseAttribution({})).rows;
  assert.equal(plain[0]!.factory?.source, "unknown");
  assert.equal(plain[3]!.factory?.source, "branch");
  assert.equal(history(repo, "HEAD", window).rows[3]!.factory, undefined);
});

test("lookalikes, Git author fields and ambiguous inputs do not identify agents", () => {
  for (const login of [null, "Devin", "factory-droid", "jules", "app/copilot", "Copilot-helper"]) {
    const map = parseAttribution({}, { knownAgents, github: [pr(login)] });
    for (const raw of [
      "Devin AI",
      "Copilot <other@example.invalid>",
      credit("0" + devin),
      credit(jules + ".invalid"),
    ])
      assert.equal(attribute(map, sha, devin, "", raw).source, "unknown");
  }
  const map = parseAttribution({}, { knownAgents });
  const shared = attribute(map, sha, "", "", credit(devin) + "\n" + credit(jules));
  assert.equal(shared.source, "shared");
  assert.equal(shared.id, null);
  assert.equal(shared.contributors?.length, 2);
  const pull = pr("app/factory-droid");
  assert.throws(
    () => parseAttribution({}, { knownAgents, github: [pull, { ...pull, number: 8 }] }),
    /duplicate-attribution/,
  );
});

test("caller rules and conflicts take priority over built-in guesses", () => {
  const login = "app/devin-ai-integration";
  const github = [pr(login)];
  const direct = { commit: sha, factory: "explicit" };
  const author = { email: "author@example.invalid", factory: "author" };
  const lookup = (input: object, trailer = "") =>
    attribute(parseAttribution(input, { knownAgents, github }), sha, author.email, trailer, credit(devin));
  assert.equal(lookup({ commits: [direct] }).id, "explicit");
  assert.equal(lookup({ ci: [direct] }).source, "ci");
  assert.equal(lookup({}, "Factory: Devin").id, "Devin");
  assert.equal(lookup({}, "Factory: bad claim").source, "conflict");
  assert.equal(lookup({ authors: [author] }).id, "author");
  const label = { label: "docs", factory: "docs" };
  const publisher = { author: login, factory: "internal" };
  const workflow = lookup({ github: { rules: [label] } });
  assert.equal(workflow.id, "docs");
  assert.equal(confidence(workflow), "inferred");
  assert.equal(lookup({ github: { rules: [publisher] } }).id, "internal");
  assert.equal(lookup({ github: { rules: [publisher, label] } }).source, "conflict");
  for (const alias of [{ name: "Bot" }, { email: devin }, { name: "Bot", email: devin }]) {
    const result = lookup({ coAuthors: [{ ...alias, factory: "reviewed" }] });
    assert.equal(result.id, "reviewed");
    assert.equal(result.coAuthors?.ambiguous, 0);
    assert.equal(result.supporting?.[0]?.id, "Devin-publisher");
  }
  const alias = { email: devin, factory: "custom" };
  const custom = lookup({ coAuthors: [{ ...alias, scope: "workflow" }] });
  assert.equal(custom.id, "custom");
  assert.equal(custom.supporting?.[0]?.id, "Devin-publisher");
  const ambiguous = lookup({ coAuthors: [alias, { name: "Bot", factory: "other" }] });
  assert.equal(ambiguous.source, "conflict");
  assert.throws(() => lookup({ coAuthors: [alias, alias] }), /duplicate-attribution/);
});

test("known agents enable both CLI audit modes without a map and stay out of producer comparisons", (t) => {
  const temp = temporary("known-agents");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const message = "Change\n\nCo-authored-by: " + credit(devin) + "\n";
  git(
    repo,
    ["fast-import", "--quiet"],
    Buffer.from(
      "commit refs/heads/main\ncommitter An editor <editor@example.invalid> 1800000000 +0000\n" +
        "data " +
        Buffer.byteLength(message) +
        "\n" +
        message +
        "\nM 100644 inline index.ts\ndata 4\nx();\n\ndone\n",
    ),
  );
  const oid = git(repo, ["rev-parse", "HEAD"]).toString().trim();
  const feed = join(repo, "prs.json");
  writeFileSync(feed, JSON.stringify([pr("app/devin-ai-integration", oid)]));
  const run = (...args: string[]) => {
    const output = execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("../src/audit-cli.js", import.meta.url)),
        "--repo",
        repo,
        "--from",
        "2027-01-15",
        "--to",
        "2027-01-15",
        "--json",
        "--known-agents",
        ...args,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    assert.doesNotMatch(output, /noreply|devin-ai-integration|editor@example/);
    return JSON.parse(output);
  };
  const full = run();
  assert.equal(full.factories.groups[0].id, "Devin-credit");
  assert.equal(full.factories.groups[0].peers, undefined);
  const fast = run("--attribution-only", "--github-prs", feed);
  assert.equal(fast.groups[0].id, "Devin-publisher");
  assert.equal(fast.assignment.contributors[0].id, "Devin-credit");
  assert.equal(fast.assignment.total, 1);
});
