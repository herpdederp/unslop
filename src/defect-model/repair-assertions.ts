import ts from "typescript";
import { assertion } from "../analysis/assertions.js";
import { isTest, parseSource, visit } from "../analysis/syntax.js";

// Diagnostic of a later repair. Count complete files on both sides so
// moving an assertion between test files cannot look like a net gain.
// A higher count cannot tell us whether a new test fails on the old code.
function count(path: string, text = "") {
  if (text.length > 1024 * 1024) return null;
  const source = parseSource(path, text);
  const errors = (source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] })
    .parseDiagnostics;
  if (errors?.length) return null;
  let n = 0;
  visit(source, (node) => {
    if (ts.isCallExpression(node) && assertion(node)) n++;
  });
  return n;
}

type File = { path: string; before?: string; after?: string };

export function repairAssertions(changes: File[], incomplete = false) {
  const files = changes.filter((x) => isTest(x.path));
  const unknown = { files: files.length, before: null, after: null };
  if (incomplete) return unknown;
  let before = 0,
    after = 0;
  for (const file of files) {
    const a = count(file.path, file.before);
    const b = count(file.path, file.after);
    if (a === null || b === null) return unknown;
    before += a;
    after += b;
  }
  return { files: files.length, before, after };
}
