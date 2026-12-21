import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { AuditReport } from "../src/audit/report.js";
import { git, temporary } from "../src/source.js";

const setup = "beforeEach(() => reset()); afterEach(() => clear());";
const install = "import { install } from './shared'; install();";
const tax = "it('tax', () => expect(tax()).toBe(2));";
const rate = "it('rate', () => expect(rate()).toBe(4));";
const gate = "it('gate', () => expect(allowed()).toBe(true));";
const total = "it('total', () => expect(total()).toBe(9));";
const minimum = "it('minimum', () => expect(minimum()).toBe(0));";

// Each change touches distinct files so subsequent commits cannot resolve its signals.
const history: [string, Record<string, string | null>][] = [
  [
    "base",
    {
      "prices.test.ts": setup + tax + rate,
      "fee.test.ts": minimum + "it('fee', () => expect(fee()).toBe(3));",
      "gate.test.ts": gate,
      "total.test.ts": total,
      "swap.test.ts": "it('discount', () => expect(discount()).toBe(1));",
      "partial.test.ts": "it('coupon', () => expect(coupon()).toBe(8));",
    },
  ],
  ["loss", { "fee.test.ts": minimum }],
  [
    "split",
    {
      "prices.test.ts": null,
      "shared.ts": "export function install() {" + setup + "}",
      "tax.test.ts": install + tax,
      "rate.test.ts": install + rate,
    },
  ],
  ["partial", { "partial.test.ts": null, "input.bin": "a\0b" }],
  [
    "growth",
    {
      "total.test.ts": total.replace("toBe(9)", "toBeDefined()") + "it('id', () => expect(id()).toBe(5));",
    },
  ],
  [
    "swap",
    {
      "swap.test.ts": "it('delivery', () => expect(delivery()).toBe(6));",
      "gate.test.ts": gate.replace("it(", "it.skip("),
    },
  ],
];

export function reviewRepository(t: TestContext, landings: typeof history = history) {
  const repo = temporary("review-priorities");
  t.after(() => repo.close());
  git(repo.path, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const commands = landings.map(([subject, files], i) => {
    const edits = Object.entries(files).map(([path, text]) =>
      text === null ? "D " + path + "\n" : "M 100644 inline " + path + "\n" + data(text),
    );
    return (
      "commit refs/heads/main\ncommitter Tester <test@example.invalid> " +
      (1_800_000_000 + i) +
      " +0000\n" +
      data(subject) +
      edits.join("") +
      "\n"
    );
  });
  git(repo.path, ["fast-import", "--quiet"], Buffer.from(commands.join("") + "done\n"));
  const base = git(repo.path, ["rev-list", "--max-parents=0", "HEAD"]).toString().trim();
  return { repo: repo.path, base };
}

export function reviewHistory(t: TestContext, landings: typeof history = history) {
  const { repo, base } = reviewRepository(t, landings);
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  return (...options: string[]) => {
    const args = [cli, "--repo", repo, "--after", base, "--review", "--json", ...options];
    const result = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    const report: AuditReport = JSON.parse(result.stdout);
    assert.ok(report.review);
    return { ...report, review: report.review };
  };
}
