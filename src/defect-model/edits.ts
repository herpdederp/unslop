import ts from "typescript";

// Compare distinct local contexts on the two sides of the *whole* patch.
// A block moved between two source files cancels. Replacing a literal in a
// condition changes the context even if the scanner emits the same kinds.
function role(kind: ts.SyntaxKind, text: string, next?: string) {
  if (/^(?:if|else|case|switch|while|for|[?]|[?][?]|[?][.]|&&|\|\||[!=]==?|[<>]=?)$/.test(text))
    return "branch";
  if (/^(?:return|throw|try|catch|finally|break|continue)$/.test(text)) return "exit";
  if (/^(?:async|await|yield|then|Promise)$/.test(text)) return "async";
  if (/^(?:=|[+\-*/%]=|\+\+|--|delete|new)$/.test(text)) return "write";
  if (kind === ts.SyntaxKind.Identifier && next === "(") return "call";
  if (
    kind === ts.SyntaxKind.StringLiteral ||
    kind === ts.SyntaxKind.NumericLiteral ||
    /^(?:null|true|false|undefined)$/.test(text)
  )
    return "value";
  return "other";
}
type Role = ReturnType<typeof role>;

export function editTokens() {
  const volumes = { bpeTokens: 0, sourceTokens: 0, testTokens: 0, sourceFragments: 0, testFragments: 0 };
  const contexts = Array.from({ length: 4 }, () => new Map<string, Role>());
  const actions = Array.from({ length: 4 }, () => new Set<string>());
  let effects = 0;
  function observe(text: string, channel: number, bpeLength: number) {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
    const kinds: number[] = [],
      words: string[] = [];
    for (let k = scanner.scan(); k !== ts.SyntaxKind.EndOfFileToken; k = scanner.scan()) {
      kinds.push(k);
      words.push(scanner.getTokenText());
    }
    volumes.bpeTokens += bpeLength;
    if (channel < 2) {
      volumes.sourceTokens += kinds.length;
      volumes.sourceFragments++;
    } else {
      volumes.testTokens += kinds.length;
      volumes.testFragments++;
    }
    for (const [i, word] of words.entries()) {
      const context = JSON.stringify([words[i - 1], word, words[i + 1]]);
      contexts[channel]!.set(context, role(kinds[i]!, word, words[i + 1]));
      if (
        (kinds[i] === ts.SyntaxKind.Identifier && words[i + 1] === "(") ||
        /^(?:await|async|return|throw|new|delete|if|else|for|case|switch|while|try|catch|finally|yield|then|Promise)$/.test(
          word,
        )
      )
        actions[channel]!.add(context);
      if (channel < 2 && /^(?:throw|catch|try|await|Promise|async|yield|finally)$/.test(word)) effects++;
    }
    return kinds;
  }
  function finish() {
    const edits = {
      sourceAdded: 0,
      sourceRemoved: 0,
      testAdded: 0,
      testRemoved: 0,
      branch: 0,
      exit: 0,
      async: 0,
      write: 0,
      call: 0,
      value: 0,
      other: 0,
    };
    for (const [side, map] of contexts.entries()) {
      for (const [key, kind] of map) {
        if (contexts[side ^ 1]!.has(key)) continue;
        if (side < 2) {
          edits[side ? "sourceAdded" : "sourceRemoved"]++;
          edits[kind]++;
        } else edits[side === 3 ? "testAdded" : "testRemoved"]++;
      }
    }
    let novel = 0;
    for (const i of [1, 3]) for (const key of actions[i]!) if (!actions[i - 1]!.has(key)) novel++;
    const operations = {
      added: actions[1]!.size + actions[3]!.size,
      source: actions[1]!.size,
      novel,
      effects,
    };
    return { volumes, edits, operations };
  }
  return { observe, finish };
}
