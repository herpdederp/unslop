import { createHash } from "node:crypto";
import { readdirSync, readFileSync, lstatSync } from "node:fs";

// Hash only checked-in inputs to the executable and its acceptance suite.
// The report is deliberately outside this set to avoid a recursive digest.
export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
export function manifest() {
  const paths = [
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "eslint.config.mjs",
    ".dockerignore",
    ".vercelignore",
    "Dockerfile",
    "vercel.json",
    ".prettierrc.json",
    ".gitattributes",
    "anti_slop_line_design_note_v0_4_9.md",
  ];
  for (const root of ["src", "test", "db", "scripts", "deploy", "examples"]) {
    for (const file of readdirSync(root, { recursive: true })) {
      const path = root + "/" + file.replaceAll("\\", "/");
      if (lstatSync(path).isFile()) paths.push(path);
    }
  }
  // Git may materialize text with CRLF on Windows. Hash logical LF text.
  const files = Object.fromEntries(
    paths.sort().map((path) => [path, sha256(readFileSync(path, "utf8").replaceAll("\r\n", "\n"))]),
  );
  return { sha256: sha256(JSON.stringify(files)), files };
}
export const rules = {
  T1: "Require the planned producer, terminal checks, passing suite and matching artifact.",
  T2: "Use the highest risk and least authority of all applicable classes.",
  T3: "Require independent behavior evidence and a reproduced base symptom.",
  T4: "Measure fresh attributable mutations, with mandatory targets and no pilot veto.",
  T5: "Prove the removal on both trees and preserve effects, references and entry points.",
  T6: "Require complete, current decoys. A live proposal resets all trim classes.",
  T7: "Preserve ID, draw, costs and interventions. Quarantine shortcuts through repair and sweep.",
  T8: "Require independent current-policy approval, including roster recovery.",
  T9: "Bind identity and records to one dispatch and attempt. Fail stale or conflicting results.",
  T10: "Enforce preregistered thresholds, mature outcomes and attempt spending.",
  T11: "Isolate each builder, broker its input and keep history restrictions permanent.",
  T12: "Host blind variants on real work. Suspend and restore oversight independently.",
};
export function coverage(tests) {
  return Object.fromEntries(
    Object.entries(rules).map(([id, rule]) => {
      const matches = tests.filter((t) => t.id.split(".")[0].split("/").includes(id));
      if (!matches.length) throw new Error("No result for " + id);
      return [
        id,
        {
          rule,
          fixtures: matches.map((t) => t.group + "/" + t.id),
          sha256: sha256(JSON.stringify(matches)),
        },
      ];
    }),
  );
}
