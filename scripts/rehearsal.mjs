// Prepare clean, separate seed trees. This script makes no network calls,
// writes no credentials and never copies an existing repository or its refs.
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { parse } from "yaml";
import { product } from "../dist/test/product.js";
import { canonical, digest, requireThat, validTree } from "../dist/src/core.js";
import { scenarioSchema } from "../dist/src/worker/verify.js";

const directory = resolve(process.argv[2] ?? ".work/rehearsal");
const read = (path) => {
  requireThat(lstatSync(path).isFile(), "regular-files-only");
  return readFileSync(path, "utf8").replaceAll("\r\n", "\n");
};
// An observer needs only the modules reachable from its entrypoint. Do not
// copy the controller, deployment tools, signing setup or unrelated sources.
const options = ts.convertCompilerOptionsFromJson(JSON.parse(read("tsconfig.json")).compilerOptions, ".");
requireThat(options.errors.length === 0, "invalid-observer-tsconfig");
const program = ts.createProgram(["src/worker/observer.ts"], options.options);
const modules = program
  .getSourceFiles()
  .map((source) => relative(".", source.fileName).replaceAll("\\", "/"))
  .filter((path) => path.startsWith("src/"))
  .sort();
requireThat(
  modules.includes("src/worker/observer.ts") &&
    modules.every(
      (path) =>
        /^src\/[a-zA-Z0-9/_-]+\.(ts|json)$/.test(path) &&
        !/^src\/(service\/|hosting\.|cli\.|sandbox)/.test(path),
    ),
  "unexpected-observer-dependency",
);
const base = Object.fromEntries(
  ["package.json", "package-lock.json", "tsconfig.json", ...modules].map((path) => [path, read(path)]),
);
const seed = await product();
seed["README.md"] =
  "# Unslop pilot\n\nDisposable TypeScript product for measurement rehearsals. Human review remains required. No deployment credentials belong here.\n";
mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
mkdirSync(directory, { mode: 0o700 });
function write(name, tree) {
  const root = join(directory, name);
  mkdirSync(root, { mode: 0o700 });
  for (const [path, content] of Object.entries(validTree(tree))) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, content, { flag: "wx", mode: 0o600 });
  }
  return { files: Object.keys(tree).length, sha256: digest(tree) };
}
const index = { "unslop-pilot": write("unslop-pilot", seed) };
for (const [kind, role, workflow] of [
  ["ci", "build", "observe"],
  ["verify", "verify", "verify"],
]) {
  const name = "unslop-" + kind;
  const preflight = read("deploy/preflight.yml").replace("OBSERVER_ROLE", role);
  const regular = read("deploy/" + kind + "/" + workflow + ".yml");
  const tree = {
    ...base,
    [".github/workflows/" + workflow + ".yml"]: regular,
    ".github/workflows/preflight.yml": preflight,
    "README.md":
      "# Unslop " +
      role +
      " observer\n\nPrivate rehearsal only. The preflight proves the identity of the pinned workflow. It grants no authority to merge or publish checks. Review and pin every release independently.\n",
  };
  for (const yaml of [regular, preflight]) {
    const config = parse(yaml);
    const job = Object.values(config.jobs)[0];
    requireThat(
      job.permissions.contents === "read" &&
        job.permissions["id-token"] === "write" &&
        job.steps.every((step) => !step.uses || /@[0-9a-f]{40}$/.test(step.uses)),
      "unpinned-observer",
    );
  }
  if (role === "verify") {
    requireThat(!regular.includes("PRODUCT_READ_TOKEN"), "excess-permission");
    const scenario = scenarioSchema.parse({
      id: "private-doc",
      entry: "src/index.js",
      cases: [
        { match: "json", input: { a: 10, b: 21 }, expected: 31 },
        { match: "json", input: { a: 18, b: -7 }, expected: 0 },
      ],
    });
    tree["private/scenarios.json"] = canonical([scenario]) + "\n";
    tree["README.md"] +=
      "\nThe sample arithmetic cases are public fixtures. Replace them with independently authored cases before any pilot.\n";
  }
  index[name] = write(name, tree);
}
writeFileSync(join(directory, "manifest.json"), JSON.stringify(index, null, 2) + "\n", {
  flag: "wx",
  mode: 0o600,
});
console.log(JSON.stringify({ directory, trees: index }));
