import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { requireThat } from "../core.js";
import { temporary } from "../source.js";
import { assignments, readTrial, response, validateReviews, type Batch } from "./trial.js";

// An optional trusted *local* adapter. It receives one packet via stdin. It
// must create a fresh model session and enforce the token and spending limits
// at the provider. Unslop checks reported usage and measures wall time too.
export function runAdapter(input: unknown, script: string) {
  const t = readTrial(input);
  const target = realpathSync(script);
  requireThat(/\.[cm]?js$/.test(target), "node-adapter-required");
  const output: Batch = { study: t.fingerprint, reviews: [] };
  for (const { packet } of assignments(t)) {
    const temp = temporary("trial");
    try {
      const start = performance.now();
      const processResult = spawnSync(process.execPath, [target], {
        cwd: temp.path,
        windowsHide: true,
        timeout: Math.max(1, Math.floor(packet.budget.seconds * 1000)),
        killSignal: "SIGKILL",
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          TMPDIR: temp.path,
          TEMP: temp.path,
          TMP: temp.path,
          USERPROFILE: temp.path,
          HOME: temp.path,
        },
        input: JSON.stringify(packet),
        encoding: "utf8",
        maxBuffer: 2_000_000,
      });
      const elapsed = (performance.now() - start) / 1000;
      requireThat(
        !processResult.error && processResult.status === 0,
        "adapter-failed-record-usage-before-scoring",
      );
      const result = response.parse(JSON.parse(processResult.stdout));
      const seconds =
        result.status === "completed" ? Math.max(elapsed, result.seconds) : packet.budget.seconds;
      requireThat(
        result.seconds <= packet.budget.seconds &&
          elapsed <= packet.budget.seconds &&
          result.tokens <= packet.budget.tokens &&
          result.usd <= packet.budget.usd &&
          result.model === packet.model &&
          result.tools === packet.tools,
        "invalid-adapter-usage",
      );
      output.reviews.push({ ...result, seconds, job: packet.job, packet: packet.fingerprint });
    } finally {
      temp.close();
    }
  }
  validateReviews(t, output);
  return output;
}
