// Build from the installed, locked dependencies. Recipients need only Node
// and Git, even when the audited checkout has no JS dependencies installed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { pack } from "./pack-cli.mjs";

const root = resolve(import.meta.dirname, "..");
const baseline = "155d3da59110769e9681a37caddc6e88e5985328";
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const load = (path) => JSON.parse(readFileSync(path, "utf8"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Compile the pinned sources in isolation. Do not switch the working tree,
// run a previous revision's scripts, or reach out to the registry.
function compileBaseline(temp) {
  const tree = join(temp, "source");
  const archive = join(temp, "source.tar");
  mkdirSync(tree);
  execFileSync(
    "git",
    [
      "--no-lazy-fetch",
      "archive",
      "--output=" + archive,
      baseline,
      "--",
      "package.json",
      "packaging/cli.mjs",
      "tsconfig.json",
      "src",
    ],
    { cwd: root },
  );
  execFileSync("tar", ["-xf", archive, "-C", tree]);
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/typescript/bin/tsc"),
      "--noCheck",
      "--typeRoots",
      join(root, "node_modules/@types"),
      "--project",
      tree,
    ],
    { cwd: tree, stdio: "inherit" },
  );
  return tree;
}

// Only the runtime parts of the reviewed standalone dependency graph.
// Discovery also needs the standard library declarations for its type checker.
function dependencies(files, lock) {
  const installed = load(join(root, "node_modules/.package-lock.json")).packages;
  for (const [key, pkg] of Object.entries(lock.packages)) {
    if (!key) continue;
    const folder = join(root, key);
    const name = key.slice("node_modules/".length);
    for (let dir = folder; dir !== root; dir = dirname(dir)) assert(lstatSync(dir).isDirectory(), key);
    assert.equal(installed[key]?.integrity, pkg.integrity, key);
    assert.equal(load(join(folder, "package.json")).version, pkg.version, key);
    const runtime =
      {
        typescript: /^lib\/(?:typescript\.js|lib(?:\.[\w-]+)*\.d\.ts)$/,
        zod: /^(index\.js|v4\/(classic|core|locales)\/[\w.-]+\.js)$/,
        yaml: /^dist\/(?:[\w.-]+\/)*[\w.-]+\.js$/,
        saxes: /^saxes\.js$/,
        xmlchars: /^(xmlchars|xml(?:ns)?\/1\.[01]\/ed\d+)\.js$/,
      }[name] ?? /^dist\/esm\/[\w.-]+\.js$/;
    for (const path of readdirSync(folder, { recursive: true })) {
      const file = path.split(sep).join("/");
      if (
        !runtime.test(file) &&
        !/^(LICENSE(\.md|\.txt)?|ThirdPartyNoticeText\.txt|package\.json)$/.test(file)
      )
        continue;
      const src = join(folder, path);
      assert(lstatSync(src).isFile(), file);
      files.set(key + "/" + file, readFileSync(src));
    }
  }
}

// Portable ZIP32 with fixed timestamps, stable order and no local file
// metadata. All inputs are small, known file names with forward slashes.
function zip(files) {
  const body = [],
    index = [];
  let offset = 0;
  for (const name of [...files.keys()].sort()) {
    assert(/^[a-zA-Z0-9_@./-]+$/.test(name) && !name.startsWith("/") && !name.includes(".."));
    const path = Buffer.from(name);
    const data = files.get(name);
    const packed = deflateRawSync(data, { level: 9 });
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(offset, 42);
    body.push(header, path, packed);
    index.push(entry, path);
    offset += header.length + path.length + packed.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, directory, end]);
}

export function packFeedback(output = join(root, "reports/feedback-kit.zip")) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "feedback-build-"));
  try {
    const files = new Map();
    const builds = {};
    for (const [name, source] of [
      ["current", root],
      ["baseline", compileBaseline(temp.path)],
    ]) {
      const folder = join(temp.path, name);
      // Each launcher must reference only commands present at its own revision.
      const packed = pack(folder, join(source, "dist"), join(source, "packaging/cli.mjs"));
      execFileSync("tar", ["-xf", packed.archive, "-C", folder, "--strip-components=1"]);
      const dir = name === "current" ? "dist" : "baseline";
      builds[name] = { sha256: packed.sha256, ...(name === "baseline" && { commit: baseline }) };
      for (const path of readdirSync(folder, { recursive: true })) {
        const file = path.split(sep).join("/");
        if (file === "cli.mjs" || (file.startsWith("src/") && file.endsWith(".js")))
          files.set(dir + "/" + file, readFileSync(join(folder, path)));
      }
    }
    const pkg = load(join(temp.path, "current/package.json"));
    const lock = load(join(temp.path, "current/npm-shrinkwrap.json"));
    // The current coverage reader adds XML dependencies. The older checker
    // must still find every one of its own locked packages unchanged.
    const prior = load(join(temp.path, "baseline/npm-shrinkwrap.json"));
    for (const [key, entry] of Object.entries(prior.packages)) {
      if (key) assert.deepEqual(lock.packages[key], entry, key);
    }
    pkg.bin.unslop = "dist/cli.mjs";
    lock.packages[""] = pkg;
    files.set("package.json", json(pkg));
    files.set("npm-shrinkwrap.json", json(lock));
    files.set("builds.json", json(builds));
    files.set("LICENSE", readFileSync(join(temp.path, "current/LICENSE")));
    dependencies(files, lock);
    // Keep the definitions available offline. The rest of the repository's
    // documentation is outside this kit, so render those links as labels.
    const guide = readFileSync(join(root, "docs/flow.md"), "utf8")
      .replaceAll("\r\n", "\n")
      .replaceAll("](feedback.md)", "](README.md)")
      .replace(/\[([^\]]+)\]\([a-z-]+\.md(?:#[a-z-]+)?\)/g, "$1");
    files.set("flow.md", Buffer.from(guide));
    for (const path of [
      "scripts/feedback.mjs",
      "scripts/feedback-data.mjs",
      "scripts/feedback-html.mjs",
      "docs/feedback.md",
    ])
      files.set(
        path.endsWith(".md") ? "README.md" : path,
        Buffer.from(readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n")),
      );
    const bytes = zip(files);
    const hash = sha256(bytes);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, bytes);
    writeFileSync(output + ".sha256", hash + "  " + basename(output) + "\n");
    return { archive: output, bytes: bytes.length, sha256: hash, builds };
  } finally {
    temp.remove();
  }
}

if (import.meta.main)
  console.log(JSON.stringify(packFeedback(process.argv[2] && resolve(process.argv[2])), null, 2));
