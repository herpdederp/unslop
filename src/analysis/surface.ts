import ts from "typescript";
import { matches, parseManifest, unique, type Tree } from "../core.js";
import type { RiskMap, Surface } from "../policy.js";
import { exportNames, has, isSource, isTest, parseSource, visit } from "./syntax.js";
import { parse } from "yaml";
import { declarations, dependencyChanges, resolvedExports } from "./declarations.js";

export type SurfaceNames = Record<keyof Surface, string[]>;
export const dimensions = [
  "exports",
  "public_members",
  "endpoints",
  "schema_fields",
  "dependencies",
] as const;
export function emptyNames(): SurfaceNames {
  return { exports: [], public_members: [], endpoints: [], schema_fields: [], dependencies: [] };
}
export function packageDependencies(body: string) {
  const json = parseManifest(body);
  return unique(
    [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
      "devDependencies",
      "bundledDependencies",
      "bundleDependencies",
    ].flatMap((group) =>
      Array.isArray(json[group]) ? json[group].map(String) : Object.keys(json[group] ?? {}),
    ),
  ) as string[];
}
function objectFields(value: unknown, base: string, fields: string[]) {
  if (value === null || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    const next = base + "." + key;
    if (key === "properties" && nested && typeof nested === "object")
      for (const name of Object.keys(nested)) fields.push(next + "." + name);
    objectFields(nested, next, fields);
  }
}
function schemaFields(path: string, body: string, out: SurfaceNames) {
  if (/\.(?:json|ya?ml)$/i.test(path)) {
    const data = /\.json$/i.test(path) ? JSON.parse(body) : parse(body, { maxAliasCount: 0 });
    objectFields(data, path, out.schema_fields);
    for (const [url, ops] of Object.entries(data?.paths ?? {})) {
      for (const method of Object.keys(ops ?? {}))
        if (/^(get|post|put|patch|delete|head|options)$/i.test(method))
          out.endpoints.push(method.toUpperCase() + " " + url);
    }
  } else if (/\.(graphql|gql|prisma)$/i.test(path)) {
    for (const [, model, block] of body.matchAll(
      /\b(?:model|type|input|interface)\s+(\w+)[^{]*\{([^}]+)\}/g,
    )) {
      for (const [, field] of block!.matchAll(/^\s*(\w+)\s*(?:\([^)]*\))?(?:\s*:|\s+\w)/gm))
        out.schema_fields.push(model + "." + field);
    }
  } else if (/\.sql$/i.test(path)) {
    for (const [, table, field] of body.matchAll(
      /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\w."]+)\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\w"]+)/gi,
    ))
      out.schema_fields.push(table + "." + field);
    for (const [, table, block] of body.matchAll(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)\s*\(([\s\S]*?)\)\s*;/gi,
    ))
      for (const [, field] of block!.matchAll(
        /(?:^|,)\s*(?!constraint\b|foreign\b|primary\b|unique\b|check\b)([\w"]+)\s+\w+/gi,
      ))
        out.schema_fields.push(table + "." + field);
  }
}
function members(node: ts.Node, file: ts.SourceFile, prefix: string, output: string[]) {
  if (ts.isTypeAliasDeclaration(node)) return members(node.type, file, prefix, output);
  if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.type)
    return members(node.type, file, prefix, output);
  if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node))
    for (const t of node.types) members(t, file, prefix, output);
  if (
    !ts.isInterfaceDeclaration(node) &&
    !ts.isClassDeclaration(node) &&
    !ts.isTypeLiteralNode(node) &&
    !ts.isEnumDeclaration(node)
  )
    return;
  for (const member of node.members) {
    if (has(member, ts.SyntaxKind.PrivateKeyword) || has(member, ts.SyntaxKind.ProtectedKeyword)) continue;
    if (ts.isConstructorDeclaration(member)) {
      for (const p of member.parameters)
        if (
          ts.isParameterPropertyDeclaration(p, member) &&
          !has(p, ts.SyntaxKind.PrivateKeyword) &&
          !has(p, ts.SyntaxKind.ProtectedKeyword)
        )
          output.push(prefix + "." + p.name.getText(file));
    }
    if (member.name && !ts.isPrivateIdentifier(member.name)) {
      const name =
        prefix + (has(member, ts.SyntaxKind.StaticKeyword) ? ".static." : ".") + member.name.getText(file);
      output.push(name);
      if (ts.isPropertySignature(member) && member.type) members(member.type, file, name, output);
    }
  }
}
export function surfaceOf(path: string, body: string, map: RiskMap, signature = declarations(path, body)) {
  const out = emptyNames();
  if (/(?:^|\/)package\.json$/.test(path)) out.dependencies.push(...packageDependencies(body));
  if (matches(path, map.schemas) || /\.(graphql|gql|prisma|sql)$/.test(path)) schemaFields(path, body, out);
  if (isSource(path) && !isTest(path)) {
    const file = parseSource(path, body);
    for (const { name, node } of exportNames(file)) {
      out.exports.push(name);
      members(node, file, name, out.public_members);
      if (matches(path, map.routes) && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|default)$/.test(name))
        out.endpoints.push(
          name + " " + path.replace(/\/route\.[jt]sx?$/, "").replace(/^.*?\/api\//, "/api/"),
        );
    }
    if (signature)
      for (const { name, node } of resolvedExports(signature.file)) {
        members(node, signature.file, name, out.public_members);
      }
    visit(file, (n) => {
      if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return;
      const receiver = n.expression.expression.getText(file),
        method = n.expression.name.text;
      const target = n.arguments[0];
      if (
        /^(get|post|put|patch|delete|head|options|all|use)$/i.test(method) &&
        (/(^|\.)(?:app|router|server|fastify|api)$/i.test(receiver) || matches(path, map.routes))
      ) {
        out.endpoints.push(
          method.toUpperCase() +
            " " +
            (target && ts.isStringLiteralLike(target) ? target.text : "<dynamic>"),
        );
      }
      if (["object", "strictObject", "table", "pgTable", "mysqlTable", "sqliteTable"].includes(method)) {
        const obj = n.arguments.find(ts.isObjectLiteralExpression);
        if (obj) {
          const scope = ts.isVariableDeclaration(n.parent) ? n.parent.name.getText(file) : receiver;
          for (const p of obj.properties)
            if (p.name) out.schema_fields.push(scope + "." + p.name.getText(file));
        }
      }
    });
  }
  for (const key of dimensions) out[key] = unique(out[key]).sort();
  return out;
}
export function compareSurface(before: Tree, after: Tree, changed: string[], map: RiskMap) {
  const additions = emptyNames(),
    removals = emptyNames();
  const dependencies: string[] = [],
    endpoints: string[] = [];
  const internal: string[] = [],
    signatures: string[] = [],
    unresolved: string[] = [];
  for (const path of changed) {
    const old = declarations(path, before[path] ?? ""),
      now = declarations(path, after[path] ?? "");
    const a = Object.hasOwn(before, path) ? surfaceOf(path, before[path]!, map, old) : emptyNames();
    const b = Object.hasOwn(after, path) ? surfaceOf(path, after[path]!, map, now) : emptyNames();
    if (old?.digest !== now?.digest && (a.exports.length || b.exports.length)) signatures.push(path);
    if (/(?:^|\/)package\.json$/.test(path))
      dependencies.push(...dependencyChanges(before[path] ?? "{}", after[path] ?? "{}"));
    if ([...a.endpoints, ...b.endpoints].some((ep) => ep.endsWith(" <dynamic>"))) unresolved.push(path);
    if (
      isSource(path) &&
      !isTest(path) &&
      /\b(?:exports\.|module\.exports)/.test((before[path] ?? "") + "\n" + (after[path] ?? ""))
    )
      unresolved.push(path);
    for (const k of dimensions) {
      for (const s of b[k].filter((name) => !a[k].includes(name))) {
        additions[k].push(path + "#" + s);
        if (k === "endpoints") endpoints.push(s);
      }
      for (const s of a[k].filter((name) => !b[k].includes(name))) {
        removals[k].push(path + "#" + s);
        if (k === "endpoints") endpoints.push(s);
      }
    }
    if (!Object.hasOwn(before, path) && !b.endpoints.length && !b.exports.length && !isTest(path))
      internal.push(path);
  }
  const count: Surface = {
    exports: additions.exports.length,
    public_members: additions.public_members.length,
    endpoints: additions.endpoints.length,
    schema_fields: additions.schema_fields.length,
    dependencies: additions.dependencies.length,
  };
  return {
    count,
    additions,
    removals,
    internal,
    dependencies: unique(dependencies),
    endpoints,
    signatures,
    unresolved: unique(unresolved),
  };
}
