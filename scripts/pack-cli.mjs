import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(join(root, file), "utf8");

// Keep separate module files. Factory reports fingerprint the original JS
// files relative to import.meta.url. Bundling or minifying changes that ID.
function collectModules(dist, launcher) {
  const files = new Map([["cli.mjs", readFileSync(launcher, "utf8")]]);
  const dependencies = new Set();
  for (const [name, text] of files) {
    const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest);
    function follow(specifier) {
      if (!specifier || !ts.isStringLiteralLike(specifier)) throw new Error("Computed import in " + name);
      const target = specifier.text;
      if (target.startsWith("node:")) return;
      if (!target.startsWith(".")) {
        dependencies.add(target);
        return;
      }
      const path = posix.join(posix.dirname(name), target);
      if (!path.startsWith("src/") || !path.endsWith(".js")) throw new Error("Unexpected import " + target);
      if (!files.has(path)) files.set(path, readFileSync(join(dist, path), "utf8"));
    }
    function visit(node) {
      if (ts.isImportDeclaration(node)) follow(node.moduleSpecifier);
      if (ts.isExportDeclaration(node) && node.moduleSpecifier) follow(node.moduleSpecifier);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        follow(node.arguments[0]);
      node.forEachChild(visit);
    }
    visit(source);
  }
  return { files, dependencies: [...dependencies].sort() };
}

// These are the only reviewed non-leaf dependencies. Check both the edges
// and the exact versions npm resolved before copying the flat lock entries.
const matcherGraph = new Map([
  [
    "minimatch",
    {
      version: "11.0.12",
      dependencies: { "@isaacs/nonrecursive-glob-match": "^1.1.0", "brace-expansion": "^5.0.12" },
    },
  ],
  ["@isaacs/nonrecursive-glob-match", { version: "1.1.0" }],
  ["brace-expansion", { version: "5.1.4", dependencies: { "balanced-match": "^4.0.2" } }],
  ["balanced-match", { version: "4.0.4" }],
]);
const xmlGraph = new Map([
  ["saxes", { version: "6.0.0", dependencies: { xmlchars: "^2.2.0" } }],
  ["xmlchars", { version: "2.2.0" }],
]);

export function manifests(imports, pkg, lock) {
  const direct = new Set(imports.map((name) => (name === "minimatch/package.json" ? "minimatch" : name)));
  for (const name of direct)
    if (!["typescript", "yaml", "zod", "minimatch", "saxes"].includes(name))
      throw new Error("Review new standalone dependency " + name);
  const manifest = {
    name: "unslop-cli",
    version: pkg.version,
    private: true,
    license: pkg.license,
    type: "module",
    engines: pkg.engines,
    bin: { unslop: "cli.mjs" },
    dependencies: {},
  };
  const packages = { "": manifest };
  const selected = new Set(direct);
  if (direct.has("minimatch")) for (const name of matcherGraph.keys()) selected.add(name);
  if (direct.has("saxes")) for (const name of xmlGraph.keys()) selected.add(name);
  for (const name of [...selected].sort()) {
    const key = "node_modules/" + name;
    const entry = lock.packages[key];
    const reviewed = matcherGraph.get(name) ?? xmlGraph.get(name);
    const version = reviewed?.version ?? pkg.dependencies[name];
    const tarball = name.split("/").at(-1) + "-" + version + ".tgz";
    if (
      !entry ||
      !/^\d+\.\d+\.\d+$/.test(version) ||
      entry.version !== version ||
      (direct.has(name) &&
        (pkg.dependencies[name] !== version || lock.packages[""].dependencies[name] !== version)) ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity) ||
      entry.resolved !== "https://registry.npmjs.org/" + name + "/-/" + tarball ||
      !isDeepStrictEqual(entry.dependencies, reviewed?.dependencies) ||
      Object.keys(lock.packages).some((path) => path.startsWith(key + "/node_modules/")) ||
      entry.link ||
      entry.hasInstallScript ||
      entry.optionalDependencies ||
      entry.peerDependencies
    )
      throw new Error("Review standalone lock entry for " + name);
    if (direct.has(name)) manifest.dependencies[name] = entry.version;
    packages[key] = entry;
  }
  const shrinkwrap = {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: lock.lockfileVersion,
    requires: true,
    packages,
  };
  return { manifest, shrinkwrap };
}

export function pack(output, dist = join(root, "dist"), launcher = join(root, "packaging/cli.mjs")) {
  const { files, dependencies: imports } = collectModules(dist, launcher);
  const { manifest, shrinkwrap } = manifests(
    imports,
    JSON.parse(read("package.json")),
    JSON.parse(read("package-lock.json")),
  );
  const dependencies = Object.keys(manifest.dependencies);
  files.set("package.json", JSON.stringify(manifest, null, 2) + "\n");
  files.set("npm-shrinkwrap.json", JSON.stringify(shrinkwrap, null, 2) + "\n");
  files.set("LICENSE", read("LICENSE").replaceAll("\r\n", "\n"));
  if (files.has("src/check-cli.js"))
    for (const file of ["docs/check.md", "examples/check-pr.yml", "examples/review/discount.json"])
      files.set(file, read(file).replaceAll("\r\n", "\n"));
  if (files.has("src/discover-cli.js"))
    for (const file of ["docs/discovery.md", "examples/discovery/local-model.mjs"])
      files.set(file, read(file).replaceAll("\r\n", "\n"));
  mkdirSync(output, { recursive: true });
  const stage = mkdtempSync(join(output, "pack-"));
  try {
    for (const [path, text] of files) {
      const file = join(stage, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text, { mode: path === "cli.mjs" ? 0o755 : 0o644 });
    }
    const [info] = JSON.parse(
      execSync("npm pack --json --ignore-scripts --offline", {
        cwd: stage,
        encoding: "utf8",
      }),
    );
    if (info.files.length !== files.size || info.files.some(({ path }) => !files.has(path)))
      throw new Error("Unexpected CLI archive contents");
    const data = readFileSync(join(stage, info.filename));
    const archive = join(output, info.filename);
    writeFileSync(archive, data);
    const sha256 = createHash("sha256").update(data).digest("hex");
    writeFileSync(archive + ".sha256", sha256 + "  " + info.filename + "\n");
    return { archive, sha256, bytes: data.length, dependencies };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main)
  console.log(JSON.stringify(pack(resolve(process.argv[2] ?? join(root, ".work/packages"))), null, 2));
