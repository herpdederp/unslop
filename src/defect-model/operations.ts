import { isSource, isTest } from "../analysis/syntax.js";
import type { Patch } from "./diff.js";
import { area, roleLimit, sides } from "./roles.js";

// A hunk need not be a complete program. Exact tokens identify what's changed,
// while the role of a token determines which operations count toward review.
const fragment =
  /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|#\s[^\n]*|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|\x60(?:[^\x60\\\n]|\\.)*\x60?|[\p{L}_$][\p{L}\p{M}\p{N}_$]*|[0-9]+(?:\.[0-9]+)?|[.]{3}|===?|!==?|=>|->|::|\+\+|--|[?.][?.]|&&|\|\||[><|&+*/%^?-]=|[^\s]/gu;
const name = /^[\p{L}_$]/u;

export function operationRole(word: string, next?: string, prev?: string) {
  if (/^(?:if|else|case|switch|unless|match|when|guard|catch|except)$/.test(word)) return "branch";
  if (/^(?:for|while|loop|map|reduce|forEach|filter|every|some|find|flatMap)$/.test(word)) return "loop";
  if (/^(?:\?|&&|\|\||\?\?|\?\.|!)$/.test(word)) return "check";
  if (/^(?:[!=]==?|[<>]=?|in|instanceof|is|typeof|has|includes)$/.test(word)) return "compare";
  if (/^(?:return|break|continue|exit|throw|raise|panic)$/.test(word)) return "exit";
  if (/^(?:try|finally|Error|error|reject|fail|assert|warn|log)$/.test(word)) return "error";
  if (/^(?:await|async|yield|then|Promise|resolve|setTimeout|callback|listener|nextTick)$/.test(word))
    return "async";
  if (/^(?:true|false|undefined|null|void|NaN|Infinity|None|nil|False|True|0)$/.test(word)) return "empty";
  if (/^[0-9]/.test(word)) return "number";
  if (/^['"\x60]/.test(word)) return "string";
  if (
    /^(?:\+\+|--|delete|push|set|add|assign|remove|splice|pop|shift|clear|unshift|update|write|[|&*/+%^-]?=)$/.test(
      word,
    )
  )
    return "write";
  if (/^(?:import|export|from|use|require|package|module)$/.test(word)) return "module";
  if (/^(?:const|let|var|mut|pub|function|fn|def|class|=>|new|this|self|default)$/.test(word))
    return "decl";
  if (
    /^(?:type|interface|final|public|static|protected|private|impl|namespace|as|alias|extends|implements|declare|readonly|override|struct|enum|abstract|any|unknown|string|boolean|number)$/.test(
      word,
    )
  )
    return "type";
  if (!name.test(word)) return /^[{}[\](),;:.]$/.test(word) ? "punct" : "op";
  if (next === "(") return "call";
  if (prev === "." || prev === "?.") return "prop";
  return next === ":" ? "key" : "id";
}

type Kind = ReturnType<typeof operationRole>;
export const control: ReadonlySet<Kind> = new Set(["branch", "loop", "check", "compare", "exit"]);
export const operations: ReadonlySet<Kind> = new Set<Kind>([
  ...control,
  "write",
  "prop",
  "call",
  "async",
  "error",
]);
const keywords = new Set<Kind>(["decl", "type", "module", "branch", "compare", "empty", "exit"]);

export function operationTokens(raw: string) {
  const words: string[] = [];
  for (const m of raw.matchAll(fragment)) {
    const text = m[0];
    if (!text.startsWith("//") && !text.startsWith("/*") && !text.startsWith("# "))
      words.push(text.slice(0, 96));
  }
  const kinds = words.map((w, i) => operationRole(w, words[i + 1], words[i - 1]));
  return { words, kinds };
}

export function section(file: Patch) {
  const p = file.path;
  if (
    isTest(p) ||
    /(?:^|[./_-])(?:test(?:s|ing|data)?|__tests__|specs?|e2e|integration|unit|fixtures?|__fixtures__|snapshots?|__snapshots__|mocks?|__mocks__)(?:[./_-]|$)/i.test(
      p,
    )
  )
    return "tests";
  if (
    /\.(?:mdx?|rst|txt)$|(?:^|[./_-])(?:docs?|documentation|examples?|site|playground|website|sample|demo|tutorial)(?:[./_-]|$)/i.test(
      p,
    )
  )
    return null;
  if (
    /(?:^|\/)(?:dist|vendor|third[_-]party|generated|coverage|node_modules|build|__generated__|deps)(?:\/|$)|(?:\.gen(?:erated)?|\.min|\.bundle)\.|lock(?:-file)?\.(?:yaml|json)|\.lock$/i.test(
      p,
    )
  )
    return null;
  return (
    area(file) ??
    (/(?:package\.json|^\.github|^\.changeset|\.config\.|\/(?:scripts|build|tools)\/)/.test(p)
      ? "support"
      : null)
  );
}

function counts() {
  return { lines: 0, chars: 0, removedChars: 0, tokens: 0, removedTokens: 0, removed: 0, files: 0 };
}

export function operationProfile(files: Patch[]) {
  const groups = { existing: counts(), new: counts(), support: counts(), tests: counts() };
  const size = { added: 0, primary: 0, files: 0, primaryFiles: 0, js: 0 };
  const changes = {
    added: 0,
    removed: 0,
    raw: 0,
    byFile: 0,
    perFilePatterns: 0,
    patterns: 0,
    testNames: 0,
    shared: 0,
    keys: 0,
    joint: 0,
    flow: 0,
    action: 0,
    replaced: 0,
    loops: 0,
    diversity: 0,
    removedErrors: 0,
    insertedKeys: 0,
    crossFile: 0,
    unshared: 0,
  };
  const testNames = new Set<string>(),
    names = new Set<string>(),
    cross = new Set<string>(),
    all = new Set<string>();
  const kinds: Partial<Record<Kind, number>> = {};
  let remaining = roleLimit;
  for (const file of files) {
    if (file.binary || file.nonRegular) continue;
    size.files++;
    size.added += file.added;
    const part = section(file);
    if (!part) continue;
    const group = groups[part],
      primary = part === "existing" || part === "new";
    group.files++;
    group.lines += file.added;
    group.removed += file.removed;
    if (primary) {
      size.primary += file.added + file.removed;
      size.primaryFiles++;
      if (isSource(file.path)) size.js += file.added;
    }
    const before = new Map<string, Kind>(),
      after = new Map<string, Kind>();
    const patterns = new Set<string>(),
      ids = new Set<string>();
    for (const pair of sides(file.diff)) {
      const replaced = new Set<string>();
      const incoming = new Map<string, Kind>();
      for (const d of [0, 1] as const) {
        const raw = pair[d];
        if (!raw) continue;
        const available = Math.max(0, remaining);
        remaining -= raw.length;
        const { words, kinds: roles } = operationTokens(raw.slice(0, available));
        if (d) {
          group.chars += raw.length;
          group.tokens += words.length;
        } else {
          group.removedChars += raw.length;
          group.removedTokens += words.length;
        }
        if (!primary && part !== "tests") continue;
        let guard = false,
          action = false;
        for (const [i, k] of roles.entries()) {
          if (k === "punct") continue;
          const w = words[i]!;
          if (d && name.test(w) && !keywords.has(k)) (primary ? ids : testNames).add(w);
          if (!primary) continue;
          const triple = [words[i - 1] ?? "", w, words[i + 1] ?? ""].join(" ");
          if (!d) {
            before.set(triple, k);
            replaced.add(triple);
            continue;
          }
          after.set(triple, k);
          if (pair[0] && !replaced.has(triple)) incoming.set(triple, k);
          if (operations.has(k)) changes.raw++;
          if (k === "key") changes.keys++;
          if (control.has(k) && k !== "exit") guard = true;
          if (k === "call" || k === "write" || k === "async") action = true;
          patterns.add([roles[i - 1] ?? "~", k, roles[i + 1] ?? "~"].join(" "));
        }
        if (guard && action) changes.joint++;
      }
      for (const k of incoming.values()) {
        if (k === "loop") changes.loops++;
        if (
          k === "loop" ||
          k === "branch" ||
          k === "check" ||
          k === "call" ||
          k === "async" ||
          k === "exit"
        )
          changes.replaced++;
      }
    }
    if (!primary) continue;
    for (const id of ids) {
      if (names.has(id)) cross.add(id);
      names.add(id);
    }
    for (const key of patterns) all.add(key);
    changes.perFilePatterns += patterns.size;
    const types = new Set<Kind>();
    let edited = 0;
    for (const [key, k] of after) {
      if (before.has(key)) continue;
      edited++;
      if (k === "key") changes.insertedKeys++;
      if (!operations.has(k)) continue;
      types.add(k);
      changes.added++;
      if (control.has(k)) changes.flow++;
      else changes.action++;
    }
    for (const [key, k] of before) {
      if (after.has(key)) continue;
      if (operations.has(k)) changes.removed++;
      if (k === "error") changes.removedErrors++;
    }
    changes.diversity += Math.log1p(edited);
    changes.byFile += types.size;
    for (const k of types) kinds[k] = (kinds[k] ?? 0) + 1;
  }
  for (const w of names) if (testNames.has(w)) changes.shared++;
  changes.testNames = testNames.size;
  changes.patterns = all.size;
  changes.crossFile = cross.size;
  changes.unshared = names.size - changes.shared;
  return { changes, kinds, size, groups, clipped: remaining < 0 };
}
export type OperationProfile = ReturnType<typeof operationProfile>;
