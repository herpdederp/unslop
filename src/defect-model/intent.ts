import type { Patch } from "./diff.js";
import { operations, operationTokens, section, type OperationProfile } from "./operations.js";
import { activity, intent } from "./review.js";
import { roleLimit, sides } from "./roles.js";

// The code lexer accepts partial hunks. A separate, intentionally small
// vocabulary aligns camelCase and snake_case spellings with English prose.
const ignore = new Set(
  "a an add all also am are as at be but by can chore change changes ci clean code commit com comment could default do does doc docs down each end error false feat feature file fix fixes fixed for from get github had has have here how http https if in into is it its js make more new no not now null of on one only or other out package per pr pull readme refactor remove return set should so some string sub than that the their then there these they this to true ts two type update use used using value values was we when which will with work you your const let any self".split(
    " ",
  ),
);
const condition =
  /^(?:if|when(?:ever)?|unless|while|before|after|during|since|because|case|instead|existing|where|otherwise|without|only|even|still|always|never|sometimes|condition(?:al)?|scenario)$/;
const corrective =
  /^(?:fix(?:ed|ing|es)?|bugfix|restore|correct(?:ed)?|regressions?|revert|avoid|resolve|handle|prevent|ensure|bugs?|skip|respect)$/;
const notes =
  /(?:^|\/)(?:changelogs?|changes|news|releases?|\.changesets?|notes?|changesets?|release-notes?)(?:[./]|$)/i;
const trailer =
  /^(?:co-?authored-by|signed-off-by|reviewed-by|acked-by|tested-by|change-id|reviewed-on|generated-by|authored-by|cc):/i;
const limit = 32_000;

function parts(text: string) {
  return (
    text
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z][a-z0-9]*/g) ?? []
  );
}
export function topics(text: string) {
  return new Set(parts(text).filter((w) => w.length > 2 && w.length < 45 && !ignore.has(w)));
}

// Use the original Git object only. Ignore attribution trailers and strip
// the PR suffix. For merge commits the PR title often follows the header.
export function messageFeatures(subject: string, message: string) {
  const lines = message
    .slice(0, limit)
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !trailer.test(s) && !/^([-=*]{3,}|#)$/.test(s));
  const isMerge = /^merge (?:pull|branch)/i.test(subject) && lines.length > 1;
  const title = (isMerge ? lines[1]! : subject.slice(0, limit))
    .trim()
    .replace(/(?:\(#\d+\)|\[#\d+\]|#\d+)$/, "")
    .trim();
  const { documentation, maintenance } = intent(title);
  return {
    title: topics(title),
    documentation,
    maintenance,
    conditional: Number(parts(title).some((w) => condition.test(w))),
    corrective: Number(parts(lines.slice(isMerge ? 2 : 1).join(" ")).some((w) => corrective.test(w))),
    clipped: message.length > limit || subject.length > limit,
  };
}

type Side = { words: Set<string>; patterns: Set<string> };
function side(): Side {
  return { words: new Set(), patterns: new Set() };
}
const abstract = new Set(["id", "number", "call", "prop", "key", "string", "type"]);
function collect(text: string, target: Side) {
  const { words, kinds } = operationTokens(text);
  const role = (i: number) => (abstract.has(kinds[i] ?? "") ? kinds[i]! : (words[i] ?? ""));
  for (const [i, kind] of kinds.entries()) {
    if (kind === "punct") continue;
    const token = words[i]!;
    target.words.add(token);
    if (operations.has(kind)) target.patterns.add([token, role(i - 1), role(i), role(i + 1)].join(" "));
  }
}
function overlap(first: ReadonlySet<string>, second: ReadonlySet<string>) {
  let n = 0;
  for (const value of first) if (second.has(value)) n++;
  return n;
}

// Deduplicate across the entire patch so repeating the same edit in many
// files does not add another operation pattern. The separate activity count
// retains the breadth of the change. No code or prose leaves this function.
export function editIntent(files: Patch[], message: ReturnType<typeof messageFeatures>) {
  const before = side(),
    after = side(),
    matches = new Set<string>();
  const { title, ...signals } = message;
  let remaining = roleLimit;
  let noteText = "",
    noteClipped = false;
  for (const file of files) {
    if (file.binary || file.nonRegular) continue;
    const part = section(file);
    const note = notes.test(file.path);
    if (!note && (!part || remaining <= 0)) continue;
    for (const [removed, added] of sides(file.diff)) {
      if (note) {
        if (added.length > 16_000 - noteText.length) noteClipped = true;
        noteText += added.slice(0, 16_000 - noteText.length);
      }
      if (!part || remaining <= 0) continue;
      const primary = part === "existing" || part === "new";
      if (primary) collect(removed.slice(0, remaining), before);
      remaining -= removed.length;
      const text = added.slice(0, Math.max(0, remaining));
      remaining -= added.length;
      if (primary) collect(text, after);
      if (title.size && text) for (const k of parts(text)) if (title.has(k)) matches.add(k);
    }
  }
  const introduced = new Set<string>();
  for (const w of after.words)
    if (!before.words.has(w)) for (const part of parts(w)) if (title.has(part)) introduced.add(part);
  return {
    ...signals,
    clipped: signals.clipped || noteClipped || remaining < 0,
    incoming: after.patterns.size - overlap(before.patterns, after.patterns),
    matches: matches.size,
    introduced: introduced.size,
    release: overlap(title, topics(noteText)),
  };
}
export type EditIntent = ReturnType<typeof editIntent>;

// Fixed, development-selected priorities. These are unbounded scores for
// ordering changes within one project. Keep the contributions available to
// explain a score without logging source tokens or commit messages.
export function intentEffects(data: EditIntent, profile: OperationProfile, flags: readonly string[]) {
  const { log1p } = Math;
  const { changes } = profile;
  const breadth = 0.5 * log1p(changes.byFile);
  const novelty = 0.5 * log1p(data.incoming);
  const tests = 0.25 * log1p(changes.testNames);
  const agreement = 0.3 * log1p(data.matches) + 0.15 * log1p(data.introduced) + 0.25 * log1p(data.release);
  const wording =
    0.25 * data.corrective + 0.15 * data.conditional - 0.3 * data.maintenance - 0.5 * data.documentation;
  const alerts = 0.3 * (Number(flags.includes("new-conditional")) + Number(flags.includes("protected")));
  return { breadth, novelty, tests, agreement, wording, alerts };
}

export function intentScores(data: EditIntent, profile: OperationProfile, flags: readonly string[]) {
  const { breadth, novelty, tests, agreement, wording, alerts } = intentEffects(data, profile, flags);
  const edits = breadth + novelty + tests;
  const intent = edits + agreement + wording;
  // Keep the text signals identical and replace only the two code counts
  // and the test measurement. Bring the larger volumes onto a similar scale.
  const volume = activity(profile);
  const chars = (2 / 3) * volume.activityChars;
  return {
    intent,
    intentChars: chars + agreement + wording,
    intentCount: (2 / 3) * volume.activityCount + agreement + wording,
    intentPlain: edits,
    intentSize: chars + wording,
    combined: intent + alerts,
    combinedChars: chars + agreement + wording + alerts,
  };
}
