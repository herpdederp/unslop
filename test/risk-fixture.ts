import type { TestContext } from "node:test";
import { git, temporary } from "../src/source.js";

export const start = 1_790_000_000;
export type Change = {
  message: string;
  // Seconds after the previous change. An hour by default.
  after?: number;
  files?: Record<string, string | Buffer | null>;
  // The path of a symbolic link instead of a regular file.
  link?: string;
  // Commit the files on a side branch first and merge that.
  merged?: boolean;
};

// Build a branch from a list of changes without touching a working tree.
export function repository(t: TestContext, changes: Change[]) {
  const temp = temporary("risk");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (content: string | Buffer) => {
    const bytes = Buffer.from(content);
    return Buffer.concat([Buffer.from("data " + bytes.length + "\n"), bytes, Buffer.from("\n")]);
  };
  let time = start;
  const stream = changes.flatMap(({ message, after = 3600, files = {}, link, merged }) => {
    time += after;
    const commit = (branch: string, text: string, parents = "") => [
      Buffer.from("commit refs/heads/" + branch + "\n"),
      Buffer.from("committer Dev <dev@example.invalid> " + time + " +0000\n"),
      data(text),
      Buffer.from(parents),
      ...Object.entries(files).flatMap(([path, content]) => {
        const name = JSON.stringify(path);
        if (content === null) return [Buffer.from("D " + name + "\n")];
        const mode = link === path ? "120000" : "100644";
        return [Buffer.from("M " + mode + " inline " + name + "\n"), data(content)];
      }),
    ];
    return merged
      ? [
          ...commit("side", "Work in progress", "from refs/heads/main\n"),
          ...commit("main", message, "merge refs/heads/side\n"),
        ]
      : commit("main", message);
  });
  git(repo, ["fast-import", "--quiet"], Buffer.concat([...stream, Buffer.from("done\n")]));
  const commits = git(repo, ["rev-list", "--first-parent", "--reverse", "main", "--"])
    .toString()
    .trim()
    .split("\n");
  return { repo, commits };
}

const session = `import { cache } from "./cache.js";

// Keep one session per user.
export type Session = { id: string; user: number; expires: number };
export class SessionStore {
  constructor(private readonly items = new Map<string, Session>()) {}
  open(user: number, now = Date.now()) {
    const session = { id: \`s-\${user}\`, user, expires: now + 3600 };
    this.items.set(session.id, session);
    return session;
  }
  find(id: string) {
    return this.items.get(id) ?? null;
  }
}
`;
const suite = `import { expect, it } from "vitest";
import { SessionStore } from "./session.js";
it("opens a session", () => {
  const store = new SessionStore();
  expect(store.open(1, 0).expires).toBe(3600);
});
`;

// Distinct words made of letters, since the measurements split words at digits.
const word = (i: number) => "w" + i.toString(26).replace(/\d/g, (digit) => "qrstuvwxyz"[Number(digit)]!);
const lines = (length: number, line: (i: number) => string) =>
  Array.from({ length }, (_, i) => line(i)).join("\n");

// One small project whose changes reach every measurement the ranking uses and
// every limit on their size.
export const project: Change[] = [
  {
    message: "feat: add session store (#1)\n\nKeeps sessionIds in memory until we have a database.",
    files: {
      "src/session.ts": session,
      "src/session.test.ts": suite,
      "src/cache.ts": "export const cache = new Map<string, unknown>();\n",
      "package.json": '{ "name": "demo", "version": "1.0.0", "scripts": { "test": "vitest" } }\n',
      "docs/session.md": "# Sessions\n\nOpen one with `open()`.\n",
      "CHANGELOG.md": "# Changes\n\n- Add the session store\n",
    },
  },
  {
    message:
      "Fix expired sessions being returned after refresh, see AUTH-42\n\nWhen the clock moved past `expires`, find() still returned the old session. Regression from #1.\n\nFixes #12 and avoids a broken cache in 2 cases.\nCo-authored-by: Someone <someone@example.invalid>",
    files: {
      "src/session.ts": session
        .replace("this.items.get(id) ?? null;", "this.live(id, Date.now());")
        .replace(
          "  find(id",
          `  private live(id: string, now: number) {
    const session = this.items.get(id);
    if (!session || session.expires <= now) {
      this.items.delete(id);
      return null;
    }
    return session;
  }
  find(id`,
        ),
      "src/session.test.ts": suite.replace(
        "toBe(3600);\n",
        'toBe(3600);\n  vi.spyOn(Date, "now").mockReturnValue(3601);\n  expect(store.find("s-1")).toBe(null);\n',
      ),
      "CHANGELOG.md": "# Changes\n\n- Add the session store\n- Fix expired sessions after refresh\n",
    },
  },
  {
    merged: true,
    message:
      "Merge pull request #3 from team/user-cache\n\nCache user lookups in the API client v2.1\n\nBased on #2. @someone measured 40 requests, see https://example.invalid/report for details.",
    files: {
      "packages/api/client.ts": `import { cache } from "../../src/cache.js";
export async function loadUser(id: number, retries = 3): Promise<unknown> {
  const key = "user:" + id;
  if (cache.has(key)) return cache.get(key);
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const response = await fetch("/users/" + id);
      if (!response.ok) throw new Error("Request failed: " + response.status);
      const user = await response.json();
      cache.set(key, user);
      return user;
    } catch (error) {
      console.warn(error);
    }
  }
  return undefined;
}
`,
      "server/api.py":
        "# Serve users\ndef user(id):\n    if id is None:\n        raise ValueError('missing')\n    return store.get(id)\n",
      "locales/en.json": '{ "missing": "User not found" }\n',
      "styles/main.css": ".user { color: #333; }\n",
      "dist/client.js": "export const generated = true;\n",
      "scripts/build.ts": 'import { build } from "tsup";\nawait build({ entry: ["src/session.ts"] });\n',
      ".github/workflows/ci.yml": "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n",
    },
  },
  {
    message: "chore(deps): bump vitest and rename the cache",
    files: {
      "package.json": '{ "name": "demo", "version": "1.0.1", "scripts": { "test": "vitest run" } }\n',
      ".github/workflows/ci.yml": "on: push\njobs:\n  test:\n    runs-on: ubuntu-24.04\n",
      "locales/en.json": '{ "missing": "No such user" }\n',
      "styles/main.css": null,
      "dist/client.js": "export const generated = 2;\n",
      "src/cache.ts": "export const cache = new Map<string, unknown>();\nexport const users = cache;\n",
      "server/api.py": "def user(id):\r\n    return store.get(id) if id else None\r\n",
    },
  },
  { message: "Retrigger the build" },
  {
    message:
      "fix: retry only failed requests in loadUser() (#6)\n\nFollow-up to #3. The cache kept `undefined`.",
    files: {
      "packages/api/client.ts": `import { cache } from "../../src/cache.js";
export async function loadUser(id: number, retries = 3): Promise<unknown> {
  const key = \`user:\${id}\`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const response = await fetch("/users/" + id).catch(() => null);
    if (!response) continue;
    if (!response.ok && response.status < 500) break;
    const user = await response.json();
    cache.set(key, user);
    return user;
  }
  throw new Error("Request failed");
}
`,
      "packages/api/client.test.ts":
        'import { describe, expect, it } from "vitest";\ndescribe("loadUser", () => {\n  it("rejects without a user", async () => {\n    await expect(loadUser(0, 0)).rejects.toThrow("failed");\n  });\n});\n',
      "src/session.test.ts": suite.replace("opens a session", "opens one session"),
    },
  },
  {
    message: "feat: import the catalog\n\n" + lines(5000, word),
    files: {
      "src/catalog.test.ts": lines(1500, (i) => "expect(" + word(i) + ").toBe(" + i + ");"),
      "src/catalog.ts": lines(20_000, (i) => word(i) + "=" + word(i + 1) + ";"),
      "docs/changes/catalog.md": lines(5000, (i) => "- Add " + word(i)),
      ...Object.fromEntries(Array.from({ length: 600 }, (_, i) => ["data/" + word(i) + ".txt", "x\n"])),
    },
  },
  { message: "revert: drop the catalog", files: { "src/catalog.ts": null } },
];
