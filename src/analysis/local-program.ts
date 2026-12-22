import ts from "typescript";

// Restrict resolution to the provided source. No target config, filesystem,
// plugins or packages participate in the local diagnostics.
export function localProgram(file: ts.SourceFile, lint = false) {
  const path = file.fileName;
  const options: ts.CompilerOptions = {
    noLib: true,
    noResolve: true,
    types: [],
    allowJs: lint,
    checkJs: lint,
    strictNullChecks: lint,
    noUnusedParameters: lint,
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ESNext,
    noUnusedLocals: true,
    noEmit: true,
    moduleDetection: ts.ModuleDetectionKind.Legacy,
  };
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === path ? file : undefined),
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => undefined,
    getCurrentDirectory: () => "",
    getDirectories: () => [],
    fileExists: (name) => name === path,
    readFile: (name) => (name === path ? file.text : undefined),
    getCanonicalFileName: (s) => s,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  return ts.createProgram([path], options, host);
}
