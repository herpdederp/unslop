import ts from "typescript";
import { has, imported, parseSource } from "../analysis/syntax.js";
import { sha256 } from "../core.js";
import { valueRef, type Slice } from "./slice.js";
import type { Program } from "./snapshot.js";
import type { Named } from "./syntax.js";
import { probe } from "./probes.js";

type Failure = { reason: string };
type Unit = { code: string; links: Map<string, string>; guard: string[] };

// Complete pinned local modules are an opt-in fallback for declarations that
// cannot be extracted. No host require, process environment or synthetic mocks.
export function moduleBuilder(p: Program) {
  const files = new Map(p.sources.map((s) => [s.fileName, s]));
  const cache = new Map<string, Unit | Failure>();
  function transpile(source: string) {
    if (source.length > 180_000 || /^#!/.test(source)) return;
    const result = ts.transpileModule(source, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
        isolatedModules: true,
        removeComments: true,
        ignoreDeprecations: "6.0",
      },
    });
    if (!result.outputText || result.diagnostics?.some((d) => d.category === ts.DiagnosticCategory.Error))
      return;
    return result.outputText;
  }
  function unit(path: string): Unit | Failure {
    const prior = cache.get(path);
    if (prior) return prior;
    const fail = (reason: string) => {
      cache.set(path, { reason });
      return { reason };
    };
    const file = files.get(path);
    if (!file || file.isDeclarationFile) return fail("module-unavailable");
    if (file.languageVariant === ts.LanguageVariant.JSX && /<\w+[\s/>]/.test(file.text))
      return fail("module-jsx");
    const code = transpile(file.text);
    if (!code) return fail("module-transpile");
    const { targets, dynamic } = imported(parseSource("mod.js", code));
    if (dynamic) return fail("module-dynamic-import");
    const links = new Map<string, string>();
    for (const spec of targets) {
      const edge = p.resolve(path, spec);
      if (!edge || !files.has(edge)) return fail("module-external");
      links.set(spec, edge);
    }
    // A missing host API can be swallowed by a catch or a typeof check.
    // Watch reads on a separate copy. An unused name in another function
    // in the same file does not disqualify the entire module.
    const ambient = new Set<string>();
    function collect(n: ts.Node) {
      if (ts.isTypeNode(n)) return;
      if (ts.isIdentifier(n) && valueRef(n)) {
        const d = p.checker.getSymbolAtLocation(n)?.valueDeclaration;
        if (!d || d.getSourceFile().isDeclarationFile) ambient.add(n.text);
      }
      if (
        (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) &&
        ts.isIdentifier(n.expression) &&
        n.expression.text === "globalThis"
      ) {
        if (ts.isPropertyAccessExpression(n)) ambient.add(n.name.text);
        else if (ts.isStringLiteralLike(n.argumentExpression)) ambient.add(n.argumentExpression.text);
      }
      n.forEachChild(collect);
    }
    collect(file);
    const result = { code, links, guard: [...ambient] };
    cache.set(path, result);
    return result;
  }
  return (f: Named): Slice | Failure => {
    if (!f.public) return { reason: "module-private" };
    const units = new Map<string, Unit>();
    const queue = new Set([f.loc.path]);
    let bytes = 0;
    for (const path of queue) {
      if (queue.size > 32) return { reason: "module-size" };
      const u = unit(path);
      if ("reason" in u) return u;
      bytes += u.code.length;
      if (bytes > 256_000) return { reason: "module-size" };
      units.set(path, u);
      for (const edge of u.links.values()) queue.add(edge);
    }
    const paths = [...queue];
    const links = [...units.values()].map((u) =>
      Object.fromEntries([...u.links].map(([s, target]) => [s, paths.indexOf(target)])),
    );
    const name = has(f.fn, ts.SyntaxKind.DefaultKeyword) ? "default" : f.name;
    function wrap(replacement?: string) {
      const factories = [...units.values()].map(
        (u, i) =>
          "function(module,exports,require){\n" + (!i && replacement ? replacement : u.code) + "\n}",
      );
      return [
        "const __unslopFactories=[" + factories.join(",\n") + "];",
        "const __unslopLinks=JSON.parse(" + JSON.stringify(JSON.stringify(links)) + "),__unslopCache=[];",
        "function __unslopLoad(i){",
        " if(__unslopCache[i])return __unslopCache[i].exports;",
        " const mod={exports:{}}; __unslopCache[i]=mod;",
        " __unslopFactories[i].call(mod.exports,mod,mod.exports,(s)=>{",
        " if(!Object.hasOwn(__unslopLinks[i],s))throw new ReferenceError('unresolved import');",
        " return __unslopLoad(__unslopLinks[i][s]);});",
        " return mod.exports;",
        "}",
        "const __unslopEntry=__unslopLoad(0)[" + JSON.stringify(name) + "];",
        "if(typeof __unslopEntry!=='function')throw new Error('missing export');",
        "return __unslopEntry;",
      ].join("\n");
    }
    const source = wrap();
    const sites = probe(f, true);
    if (sites.source) {
      const file = f.fn.getSourceFile();
      const measured = transpile(
        file.text.slice(0, f.decl.getStart(file)) + sites.source + file.text.slice(f.decl.end),
      );
      sites.source = measured ? wrap(measured) : undefined;
    }
    return {
      source,
      hash: sha256(source),
      files: paths,
      async: has(f.fn, ts.SyntaxKind.AsyncKeyword),
      mutable: true,
      probe: sites,
      module: true,
      guard: [...new Set([...units.values()].flatMap((u) => u.guard))],
    };
  };
}
