import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { auditWindow, commitTime, revisionWindow } from "./audit/history.js";
import { clean, output } from "./cli-io.js";
import { LineError, requireThat } from "./core.js";
import { risk, type Risk } from "./risk/rank.js";

const usage = `unslop risk [--repo DIR] [--head REV] [--since 7d | --after SHA] [--above 93.5] [--json]
  List the changes on a branch that are most likely to need a fix or a revert later.
  A pull request is ranked against the 512 pull requests before it, any other commit against the other commits.
  Nothing but Git history is read.
  --since takes hours, days or weeks and defaults to 7d. --after takes the full SHA of an earlier landing.
  --above sets how many percent of the earlier changes must score lower. Raise it for a shorter list.
  --json prints every change with its rank. Flags are advisory and never change the exit code.`;
const string = { type: "string" } as const;
const flag = { type: "boolean" } as const;

const plural = (n: number, word: string) => n.toLocaleString("en") + " " + word + (n === 1 ? "" : "s");
function readable({ changes }: Risk) {
  const flagged = changes.filter((c) => c.flagged).sort((a, b) => b.rank - a.rank);
  const lines = [plural(changes.length, "change") + ", " + flagged.length + " worth a second look"];
  for (const c of flagged) {
    const troubled = new Map<string, number>();
    for (const { files } of c.followUps)
      for (const file of files) troubled.set(file, (troubled.get(file) ?? 0) + 1);
    const worst = [...troubled].sort((a, b) => b[1] - a[1]);
    lines.push(
      "",
      (c.pr ? "#" + c.pr + " " : "") + clean(c.title),
      "  " +
        [
          c.commit.slice(0, 10),
          c.committedAt.slice(0, 10),
          plural(c.lines, "changed line") + " in " + plural(c.files, "file"),
        ].join(" · "),
      "  Scores higher than " +
        Math.floor(c.rank * 100) +
        "% of the " +
        plural(c.compared, c.pr ? "pull request" : "commit") +
        " before it",
    );
    if (worst.length)
      lines.push(
        "  Earlier follow-ups in the same files: " +
          worst
            .slice(0, 3)
            .map(([file, n]) => clean(file) + " (" + n + ")")
            .join(", ") +
          (worst.length > 3 ? " and " + plural(worst.length - 3, "more file") : ""),
      );
  }
  return lines.join("\n");
}

export function riskMain(args: string[]) {
  try {
    const { values: v } = parseArgs({
      args,
      options: {
        repo: string,
        head: string,
        since: string,
        after: string,
        above: string,
        json: flag,
        help: flag,
      },
    });
    if (v.help) return console.log(usage);
    requireThat(v.since === undefined || v.after === undefined, "choose-since-or-after");
    const above = v.above === undefined ? undefined : Number(v.above);
    requireThat(above === undefined || (above >= 0 && above < 100), "use-above-0-to-100");
    const repo = resolve(v.repo ?? "."),
      head = v.head ?? "HEAD";
    const window =
      v.after === undefined
        ? auditWindow(
            { since: v.since ?? "7d" },
            v.head === undefined ? undefined : commitTime(repo, head) * 1000,
          )
        : revisionWindow(repo, head, v.after).window;
    const report = risk(repo, head, window, above && above / 100);
    if (v.json) process.stdout.write(output(report));
    else console.log(readable(report));
  } catch (error) {
    const code = error instanceof LineError ? error.code : "invalid-input-or-unreadable-history";
    console.error(JSON.stringify({ error: code, usage }));
    process.exitCode = 2;
  }
}
if (import.meta.main) riskMain(process.argv.slice(2));
