import ts from "typescript";
import { digest, parseManifest, unique } from "../core.js";
import { exportNames, isSource, isTest, parseSource } from "./syntax.js";

// Use the single-file declaration emitter. It never imports product modules or
// reads project plugins. Inferred project-wide output is also checked in CI.
export function declarations(path: string, text: string) {
  if (!isSource(path) || isTest(path) || !/\b(?:export|module\.exports|exports\.)\b/.test(text)) return;
  const original = parseSource(path, text);
  if (!ts.isExternalModule(original) && !/(?:module\.exports|exports\.)/.test(text)) return;
  const output = /\.d\.[cm]?ts$/.test(path)
    ? ts.createPrinter({ removeComments: true }).printFile(original)
    : ts.transpileDeclaration(text, {
        fileName: path,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          removeComments: true,
          jsx: ts.JsxEmit.Preserve,
          stripInternal: false,
        },
      }).outputText;
  return { file: parseSource("surface.d.ts", output), digest: digest(output) };
}
export function resolvedExports(file: ts.SourceFile) {
  const declarations = new Map<string, ts.Node>();
  for (const n of file.statements) {
    if (ts.isVariableStatement(n)) {
      for (const v of n.declarationList.declarations)
        if (ts.isIdentifier(v.name)) declarations.set(v.name.text, v);
    } else if ("name" in n && n.name && ts.isIdentifier(n.name as ts.Node))
      declarations.set((n.name as ts.Identifier).text, n);
  }
  return exportNames(file).map(({ name, node }) => {
    let local = name;
    if (
      ts.isExportDeclaration(node) &&
      !node.moduleSpecifier &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      local = node.exportClause.elements.find((e) => e.name.text === name)?.propertyName?.text ?? name;
    } else if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression))
      local = node.expression.text;
    const ref = declarations.get(local);
    return { name, node: ref ?? node };
  });
}
export function dependencyChanges(a: string, b: string) {
  function versions(text: string) {
    const doc = parseManifest(text);
    const entries = new Map<string, string[]>();
    for (const group of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
      "devDependencies",
      "bundledDependencies",
      "bundleDependencies",
    ]) {
      const section = doc[group];
      for (const [name, version] of Array.isArray(section)
        ? section.map((k) => [String(k), ""] as const)
        : Object.entries(section ?? {})) {
        entries.set(name, [...(entries.get(name) ?? []), digest([group, version])]);
      }
    }
    return entries;
  }
  const old = versions(a),
    now = versions(b);
  return unique([...old.keys(), ...now.keys()]).filter(
    (name) => digest(old.get(name) ?? []) !== digest(now.get(name) ?? []),
  );
}
