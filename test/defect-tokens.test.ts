import assert from "node:assert/strict";
import test from "node:test";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { addGrams, scoreAdditions, textLimit, tokenize, type Patch } from "../src/defect-model/tokens.js";
import { category } from "../src/defect-model/symbols.js";
import {
  area,
  contributions,
  patternScores,
  profile,
  profileFeatures,
  Role,
  roleLimit,
  roles,
  trigrams,
} from "../src/defect-model/roles.js";
import { measure } from "../src/defect-model/score.js";

function file(path: string, added: string[], removed: string[] = []): Patch {
  return {
    path,
    added: added.length,
    removed: removed.length,
    diff: [
      "index a..b",
      "--- a/" + path,
      "+++ b/" + path,
      "@@ -1 +1 @@",
      ...removed.map((s) => "-" + s),
      ...added.map((s) => "+" + s),
      "",
    ].join("\n"),
  };
}

test("2-4 grams are overlapping, frequency counted and channel specific", () => {
  const map = new Map<number, number>();
  addGrams(map, [1], 0);
  assert.equal(map.size, 0);
  addGrams(map, [1, 2, 3, 4], 0);
  assert.equal(map.size, 6);
  addGrams(map, [1, 2, 3, 4], 0);
  assert.deepEqual([...map.values()], Array(6).fill(2));
  addGrams(map, [1, 2, 3, 4], 1);
  assert.equal(map.size, 12);
  const repeat = new Map<number, number>();
  addGrams(repeat, [3, 3, 3, 3], 0);
  assert.deepEqual([...repeat.values()], [3, 2, 1]);
});

test("BPE respects hunk, test, source and direction boundaries and accepts literal special-token text", () => {
  const line = "alpha(); // <|endoftext|>";
  const item = file("utils.ts", [line]);
  const single = tokenize([item]);
  assert.equal(
    single.additions.tokens,
    encode(line + "\n", { disallowedSpecial: new Set<string>() }).length,
  );
  const multi = { ...item, added: 2, diff: item.diff + "@@ -8,0 +9 @@\n+" + line + "\n" };
  const twice = tokenize([multi]);
  assert.equal(twice.additions.tokens, 2 * single.additions.tokens);
  assert.equal(twice.additions.distinct, single.additions.distinct);
  assert.ok(Math.abs(twice.additions.mass - Math.SQRT2 * single.additions.mass) < 1e-8);
  assert.equal(twice.bpe.length, single.bpe.length);
  const test = file("utils.test.ts", [line]);
  const split = tokenize([item, test]);
  assert.equal(split.additions.mass, 2 * single.additions.mass);
  assert.equal(split.bpe.length, 2 * single.bpe.length);
  const edit = tokenize([file("utils.ts", [line], [line])]);
  assert.equal(edit.bpe.length, 2 * single.bpe.length);
  assert.deepEqual(edit.additions, single.additions);
  assert.equal(edit.edits.sourceAdded, 0);
  assert.equal(edit.edits.sourceRemoved, 0);
  assert.notEqual(edit.fingerprint, single.fingerprint);
});

test("scope counts distinct case-sensitive identifiers per file, skipping comments, strings and removals", () => {
  const p = file("a.ts", ["const Foo = foo(Foo); // baz", "const word = 'foo baz';"], ["discard()"]);
  p.diff += "@@ -15,0 +16 @@\n+Foo(foo);\n";
  p.added++;
  assert.equal(scoreAdditions([p]).symbols.scope, 3);
  const input = [p, file("other.ts", ["foo(bar)"]), file("a.md", ["let unknown = x()"])];
  const { symbols, additions, size } = scoreAdditions(input);
  assert.equal(symbols.scope, 5);
  assert.equal(additions.lines, 4);
  assert.equal(size.added, 5);
  assert.equal(size.removed, 1);
  const full = tokenize(input);
  assert.deepEqual(full.symbols, symbols);
  assert.deepEqual(full.additions, additions);
  assert.equal(tokenize([input[2]!]).fingerprint, null);
  assert.equal(category("examples/test.tsx", ""), "auxiliary");
  assert.equal(category("src/a.ts", "\nnew file mode 100644\n"), "new");
  assert.equal(category("src/a.ts", ""), "existing");
  assert.equal(category("src/a.test.ts", ""), "test");
});

test("token caps do not let a large deletion hide additions or change exact size controls", () => {
  const input = file("a.ts", ["++runs;"], ["//" + "a ".repeat(textLimit / 2)]);
  const value = tokenize([input]);
  assert.equal(value.clipped, true);
  assert.equal(value.additions.clipped, false);
  assert.equal(value.symbols.scope, 1);
  assert.deepEqual(value.additions, scoreAdditions([input]).additions);
  const long = scoreAdditions([file("a.ts", ["//" + "a ".repeat(textLimit / 2), "bar()"])]);
  assert.equal(long.additions.clipped, true);
  assert.equal(long.additions.lines, 2);
  assert.equal(long.symbols.scope, 0);
  assert.ok(long.additions.characters > textLimit);
  assert.throws(() => tokenize([{ ...input, added: 4 }]), /counts disagree/);
});

test("lexical roles keep operations, ignore comments and abstract away names and literal spelling", () => {
  const { Guard, Name, Punctuation, Effect, Call, Value, Declaration, Operator } = Role;
  const r = roles("if (ready) return get('http://host'); // fakeCall()");
  assert.deepEqual(r, [
    Guard,
    Punctuation,
    Name,
    Punctuation,
    Effect,
    Call,
    Punctuation,
    Value,
    Punctuation,
    Punctuation,
  ]);
  assert.deepEqual(roles(" if ( 実行 ) /* change */ return read ( 10.1 ) ;"), r);
  assert.deepEqual(roles("const x = a + 1"), [Declaration, Name, Effect, Name, Operator, Value]);
  assert.deepEqual(roles("// return x;\n/* async\n   { go() } */ "), []);
  assert.notDeepEqual(roles("if (ready) return get;"), roles("if (ready) return get();"));
  const seen = new Set<number>();
  trigrams([Name, Punctuation, Effect], seen);
  assert.deepEqual([...seen], [10 * Name + Punctuation, 100 * Punctuation + 10 * Effect]);
});

test("pattern counts reset at files, union hunks and distinguish added and removed code", () => {
  const first = file("src/a.ts", ["alpha"], ["gone"]);
  const multi = { ...first, added: 2, diff: first.diff + "@@ -20,0 +21,1 @@\n+beta\n" };
  const second = file("src/b.go", ["different"]);
  const profileA = profile([multi, second]);
  assert.deepEqual(profileA.groups.existing.added, {
    patterns: 2,
    tokens: 3,
    lines: 3,
    hunks: 3,
    characters: 21,
  });
  assert.equal(profileA.groups.existing.removed.patterns, 1);
  assert.equal(profile([file("src/a.ts", ["x y"])]).groups.existing.added.patterns, 2);
  assert.equal(patternScores(profileA).patterns, Math.sqrt(2) + 0.2);
  assert.notEqual(profileA.fingerprint, profile([multi]).fingerprint);
  assert.throws(() => profile([{ ...first, removed: 0 }]), /line count/);
});

test("path and direction weights are shared by matched controls and the standalone score", () => {
  const p = file("src/a.ts", ["a"], ["b"]);
  const created = file("src/new.py", ["x"]);
  created.diff = "diff --git a/src/new.py b/src/new.py\nnew file mode 100644\n" + created.diff;
  const support = file("src/tests/spec.go", ["y"]);
  const input = [p, created, support];
  const data = profile(input);
  assert.deepEqual(input.map(area), ["existing", "new", "support"]);
  const scores = patternScores(data);
  assert.equal(scores.patterns, 1.95);
  assert.equal(scores.incomingPatterns, 1.75);
  assert.equal(scores.areaTokens, 1.95);
  assert.equal(scores.areaLines, 1.95);
  assert.equal(scores.areaHunks, 1.95);
  assert.ok(Math.abs(scores.areaCharacters - 1.95 * Math.sqrt(2)) < 1e-12);
  assert.equal(scores.productionCharacters, 4);
  assert.deepEqual(profileFeatures(data, "patternCounts"), profileFeatures(data, "tokenCounts"));
  assert.equal(profileFeatures(data, "paths")["new.files"], 1);
  assert.equal(measure(input).patterns, scores.patterns);
  assert.deepEqual(measure(input, "incomingPatterns").contributions, contributions(data, "patterns", 0));
  const removed = measure([file("old.rs", [], ["x"])]);
  assert.equal(removed.patterns, 0.2);
  assert.equal(removed.incomingPatterns, 0);
  assert.equal(removed.supported, true);
  assert.equal(removed.scope, 0);
});

test("report unsupported and clipped changes while retaining exact untruncated size controls", () => {
  const item = file("text.md", ["const x=1"]);
  const skip = measure([
    item,
    { ...item, path: "module.ts", nonRegular: true },
    { ...item, path: "a.py", binary: true },
  ]);
  assert.equal(skip.patterns, 0);
  assert.equal(skip.supported, false);
  assert.equal(skip.skippedFiles, 2);
  const d = profile([file("x.rb", ["x"], ["a".repeat(roleLimit - 1)])]);
  assert.equal(d.clipped, true);
  assert.equal(d.groups.existing.added.characters, 2);
  assert.equal(d.groups.existing.added.tokens, 0);
  assert.equal(d.groups.existing.removed.patterns, 1);
  assert.equal(patternScores(d).patterns, 0.2);
  assert.equal(profile([file("x.py", ["a".repeat(roleLimit - 1)])]).clipped, false);
});
