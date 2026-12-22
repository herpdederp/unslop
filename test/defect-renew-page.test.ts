import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

const { readLedger, page } = await import(
  new URL("../../scripts/token-renew-page.mjs", import.meta.url).href
);

const header = '"repository","pr","sha","evidence","utc","class","basis"';
const sha = "3".repeat(40);
const record = (ref: string, section: string, note: string) =>
  `"owner/repo","12","${sha}","${ref}","2026-06-19T13:00:00Z","${section}","${note.replaceAll('"', '""')}"`;

test("case links retain separate reports and keep uncertain citations out of confirmed examples", () => {
  const note = 'A "quoted" value, followed by a comma.';
  const lines = [
    header,
    record("issues/88", "other", note),
    record("pull/21", "uncertain", "Inconclusive"),
    record("commit/" + "b".repeat(40), "product", "A failing example"),
  ];
  const rows = readLedger(lines.join("\r\n"));
  assert.equal(rows.size, 1);
  const entry = rows.get(sha);
  assert.equal(entry.repo, "owner/repo");
  assert.equal(entry.links.length, 2);
  assert.equal(entry.links[0].note, note);
  assert.equal(entry.links[1].category, "product");
  const first = lines[1]!;
  assert.throws(() => readLedger([header, first, first.replace('"12"', '"22"')].join("\n")));
  assert.throws(() => readLedger([header, first.replace("owner", "..")].join("\n")));
  assert.throws(() => readLedger([header, first.replace("issues/88", "https://example.org")].join("\n")));
});

test("offline page embeds notes as data and allows only its generated script", () => {
  const payload = { note: '</script><script>alert("bad")</script> $& $1', value: "\u2028" };
  const html: string = page(payload);
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 2);
  assert.match(scripts[0]![1]!, /application\/json/);
  assert.deepEqual(JSON.parse(scripts[0]![2]!), payload);
  const hash = createHash("sha256").update(scripts[1]![2]!).digest("base64");
  assert(html.includes("script-src 'sha256-" + hash + "'"));
  assert(!html.includes("SCRIPT_HASH"));
  assert(!html.includes("/* VIEW */"));
});
