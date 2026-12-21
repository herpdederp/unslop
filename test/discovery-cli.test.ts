import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fixture } from "./review-fixture.js";
import { readReceipt } from "../src/discovery/model.js";
import { readNotes } from "../src/discovery/assist.js";

function cli(repo: string, args: string[], code = 0) {
  const run = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../src/cli.js"), "discover", ...args],
    {
      cwd: repo,
      windowsHide: true,
      timeout: 30000,
      encoding: "utf8",
      env: { ...process.env, UNSLOP_DISCOVERY_SENTINEL: "secret" },
    },
  );
  assert.equal(run.status, code, run.stderr || run.stdout);
  return code === 0 ? run.stdout : run.stderr;
}
test("LLM assist and follow-up are explicit, isolated from discovery and scoped to existing IDs", (t) => {
  const { repo, write } = fixture(t, {
    "ratio.ts":
      "export function ratio(n:number){return 1/n} export function clampValue(x:number){return x+1}",
  });
  const path = (name: string) => join(repo, name);
  const read = (name: string) => readFileSync(path(name), "utf8");
  const fake = `import {readFileSync,writeFileSync} from "node:fs";
 const packet=JSON.parse(readFileSync(0,"utf8"));
 if(process.env.UNSLOP_DISCOVERY_SENTINEL||process.cwd()===${JSON.stringify(repo)})process.exit(1);
 writeFileSync(${JSON.stringify(path("invocation.json"))},JSON.stringify(packet));
 const notes=packet.findings.map(f=>({id:f.id,assessment:"uncertain",explanation:"<script>alert(1)</script>",nextCheck:"Verify the caller"}));
 console.log(JSON.stringify({model:packet.model,notes}));`;
  write("trusted.mjs", fake);
  const off = ["--adapter", "trusted.mjs", "--model", "example", "--notes", "notes.json"];
  const scan = ["--execute", "--out", "report.json"];
  assert.match(cli(repo, [...scan, ...off], 2), /llm-disabled/);
  assert.match(cli(repo, [...scan, "--llm", "assist", "--llm", "off", ...off], 2), /repeated-option/);
  const result = readReceipt(JSON.parse(cli(repo, [...scan, "--json"])));
  assert.equal(result.findings.length, 2);
  const original = read("report.json");
  assert.deepEqual(result, JSON.parse(original));
  assert.equal(existsSync(path("invocation.json")), false);
  assert.match(
    cli(repo, ["--engine", "flow", "--out", "empty.json", "--llm", "assist", ...off]),
    /adapter did not run/,
  );
  assert.equal(existsSync(path("invocation.json")), false);
  assert.equal(existsSync(path("notes.json")), false);
  assert.match(cli(repo, ["--input", "report.json", "--replay"], 2), /match-original-execute-flag/);
  assert.match(cli(repo, ["--input", "report.json", "--replay", "--execute"]), /replay matched/);
  const withNotes = readReceipt(
    JSON.parse(
      cli(repo, ["--out", "new.json", "--execute", "--llm", "assist", ...off, "--top", "1", "--json"]),
    ),
  );
  assert.deepEqual(result, withNotes);
  const a = readNotes(JSON.parse(read("notes.json")), result);
  assert.equal(a.notes.length, 1);
  assert.equal(a.notes[0]?.id, result.findings[0]!.id);
  assert.equal(JSON.parse(read("invocation.json")).findings.length, 1);
  const follow = [
    "--input",
    "report.json",
    "--llm",
    "follow-up",
    "--model",
    "example",
    "--adapter",
    "trusted.mjs",
  ];
  assert.match(cli(repo, [...follow, "--notes", "bad.json", "--id", "123"], 2), /unknown-or-ambiguous/);
  const id = result.findings[1]!.id;
  cli(repo, [...follow, "--notes", "second.json", "--id", id.slice(0, 10), "--html", "report.html"]);
  const b = readNotes(JSON.parse(read("second.json")), result);
  assert.equal(b.notes[0]?.id, id);
  assert.equal(b.mode, "follow-up");
  const packet = JSON.parse(read("invocation.json"));
  assert.deepEqual(packet.findings, [result.findings[1]]);
  assert.ok(!Object.hasOwn(packet, "repo"));
  assert.ok(!read("report.html").includes("<script>"));
  assert.match(read("report.html"), /&lt;script&gt;/);
  assert.match(cli(repo, [...scan], 2), /output-exists/);
  assert.match(cli(repo, ["--input", "report.json", "--read-notes", "second.json"]), /LLM follow-up/);
  assert.throws(() => readNotes(a, { ...result, fingerprint: "a".repeat(64) }), /mismatched-model-notes/);
  write("trusted.mjs", fake.replace("id:f.id", 'id:"0".repeat(64)'));
  assert.match(cli(repo, [...follow, "--notes", "bad.json", "--id", id], 2), /unexpected-model-response/);
  assert.ok(!existsSync(path("bad.json")));
  assert.equal(read("report.json"), original);
});
test("example local adapter binds indices without exposing IDs to the server or making a network request", async () => {
  const script = new URL("../../examples/discovery/local-model.mjs", import.meta.url);
  const { requestNotes } = await import(script.href);
  const id = "b".repeat(64);
  const packet = { model: "stub", instruction: "Review", findings: [{ id, title: "check me" }] };
  const note = {
    index: 0,
    assessment: "uncertain",
    explanation: "Limited evidence",
    nextCheck: "Repeat in module",
  };
  const reply = (index: number) => ({
    ok: true,
    json: async () => ({
      choices: [{ message: { content: JSON.stringify({ notes: [{ ...note, index }] }) } }],
    }),
  });
  const result = await requestNotes(packet, (url: string, config: { body: string; redirect: string }) => {
    assert.equal(url, "http://127.0.0.1:11434/v1/chat/completions");
    assert.equal(config.redirect, "error");
    assert.equal(config.body.includes(id), false);
    assert.match(config.body, /check me/);
    return reply(0);
  });
  assert.equal(result.notes[0].id, id);
  await assert.rejects(
    requestNotes(packet, () => reply(1)),
    /index/,
  );
});
