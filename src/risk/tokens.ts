import { isSource, isTest } from "../analysis/syntax.js";
import type { Patch } from "./patches.js";

// The weights in model.json were fitted to these exact patterns. Changing one
// here means fitting the weights again.

// A hunk need not be a complete program, and a project mixes languages, so read
// the words one by one and give each a role instead of parsing.
const word =
  /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|#\s[^\n]*|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|\x60(?:[^\x60\\\n]|\\.)*\x60?|[\p{L}_$][\p{L}\p{M}\p{N}_$]*|[0-9]+(?:\.[0-9]+)?|[.]{3}|===?|!==?|=>|->|::|\+\+|--|[?.][?.]|&&|\|\||[><|&+*/%^?-]=|[^\s]/gu;
const known = {
  branch: /^(?:if|else|case|switch|unless|match|when|guard|catch|except)$/,
  loop: /^(?:for|while|loop|map|reduce|forEach|filter|every|some|find|flatMap)$/,
  check: /^(?:\?|&&|\|\||\?\?|\?\.|!)$/,
  compare: /^(?:[!=]==?|[<>]=?|in|instanceof|is|typeof|has|includes)$/,
  exit: /^(?:return|break|continue|exit|throw|raise|panic)$/,
  error: /^(?:try|finally|Error|error|reject|fail|assert|warn|log)$/,
  async: /^(?:await|async|yield|then|Promise|resolve|setTimeout|callback|listener|nextTick)$/,
  empty: /^(?:true|false|undefined|null|void|NaN|Infinity|None|nil|False|True|0)$/,
  number: /^[0-9]/,
  string: /^['"\x60]/,
  write:
    /^(?:\+\+|--|delete|push|set|add|assign|remove|splice|pop|shift|clear|unshift|update|write|[|&*/+%^-]?=)$/,
  module: /^(?:import|export|from|use|require|package|module)$/,
  decl: /^(?:const|let|var|mut|pub|function|fn|def|class|=>|new|this|self|default)$/,
  type: /^(?:type|interface|final|public|static|protected|private|impl|namespace|as|alias|extends|implements|declare|readonly|override|struct|enum|abstract|any|unknown|string|boolean|number)$/,
  punct: /^[{}[\](),;:.]$/,
  op: /^[^\p{L}_$]/u,
};
export type Role = keyof typeof known | "call" | "prop" | "key" | "id";
const rules = Object.entries(known) as [Role, RegExp][];
type Token = { text: string; role: Role };

export function tokens(code: string): Token[] {
  const words = (code.match(word) ?? []).flatMap((w) =>
    /^(?:\/\/|\/\*|# )/.test(w) ? [] : [w.slice(0, 96)],
  );
  return words.map((text, i) => {
    const role = rules.find(([, pattern]) => pattern.test(text))?.[0];
    if (role) return { text, role };
    if (words[i + 1] === "(") return { text, role: "call" };
    if (words[i - 1] === "." || words[i - 1] === "?.") return { text, role: "prop" };
    return { text, role: words[i + 1] === ":" ? "key" : "id" };
  });
}

// A word with its neighbors, and their roles with the spelling left out.
export const near = (list: Token[], i: number) => [list[i - 1], list[i], list[i + 1]];
export const roles = (words: (Token | undefined)[]) => words.map((w) => w?.role ?? "_").join(" ");

// The roles that do something, as opposed to declaring or naming it.
export const operations: ReadonlySet<Role> = new Set<Role>([
  "branch",
  "loop",
  "check",
  "compare",
  "exit",
  "write",
  "prop",
  "call",
  "async",
  "error",
]);

// The removed and the added text of each hunk.
export function hunks(diff: string) {
  return diff
    .split(/(?:^|\n)@@ [^\n]*\n/)
    .slice(1)
    .map((hunk) => {
      const sides: [string, string] = ["", ""];
      for (const line of hunk.split("\n"))
        if (line[0] === "+" || line[0] === "-")
          sides[line[0] === "+" ? 1 : 0] += line.slice(1).replace(/\r$/, "") + "\n";
      return sides;
    });
}

const tests =
  /(?:^|[./_-])(?:test(?:s|ing|data)?|__tests__|specs?|e2e|integration|unit|fixtures?|__fixtures__|snapshots?|__snapshots__|mocks?|__mocks__)(?:[./_-]|$)/i;
const prose =
  /\.(?:mdx?|rst|txt)$|(?:^|[./_-])(?:docs?|documentation|examples?|site|playground|website|sample|demo|tutorial)(?:[./_-]|$)/i;
const output =
  /(?:^|\/)(?:dist|vendor|third[_-]party|generated|coverage|node_modules|build|__generated__|deps)(?:\/|$)|(?:\.gen(?:erated)?|\.min|\.bundle)\.|lock(?:-file)?\.(?:yaml|json)|\.lock$/i;
const languages =
  /\.(?:rs|java|kt|kts|swift|h|c|cpp|cc|cxx|hpp|cs|m|mm|py|rb|go|scala|php|dart|lua|zig|sh|ps1|graphql|sql|ex|exs|svelte|vue|astro|css|scss|less|html|mdx)$/i;
const auxiliary = [
  /(?:^|\/)(?:tests?|specs?|__tests__|__test__|test-?[a-z]+|testdata|benches|bench|scripts?|docs?|website|e2e|examples?|samples?|fixtures?|playgrounds?|demos?|integration|stories|__fixtures__|__snapshots__|snapshots?|generated|vendor|__mocks__|dist|benchmarks?|mocks?|build)(?:\/|$)|\.(?:stories|generated|d|config|e2e|fixture|mock|spec|test|bench)\.|(?:^|[./_-])test(?:[./_-]|[A-Z])|\.min\./,
  /(?:^|\/)(?:__fixtures__|__mocks__|fixtures?|mocks?|e2e|spec|benchmarks?|stories|examples?|demos?|playgrounds?|docs?|dist|vendor|generated|__snapshots__)(?:$|\/)|\.(?:stories|generated|d|config|e2e|fixture|mock|spec|test|bench)\.[cm]?[jt]sx?$/i,
];
const setup = /(?:package\.json|^\.github|^\.changeset|\.config\.|\/(?:scripts|build|tools)\/)/;

// Production code is "existing" or "new". Whatever has no other place is "extra".
export function section({ path, diff }: Patch) {
  if (isTest(path) || tests.test(path)) return "tests";
  if (prose.test(path) || output.test(path)) return "extra";
  if (!isSource(path) && !languages.test(path)) return setup.test(path) ? "support" : "extra";
  if (auxiliary.some((pattern) => pattern.test(path))) return "support";
  return /\nnew file mode /.test(diff) ? "new" : "existing";
}
