import { createChangeTokenizer, operationWindows, tokenizeDiff, ngrams } from "../dist/src/edit-api.js";

import { encode, decode } from "../dist/src/bpe.js";

const doc = globalThis.document;
const byId = (id) => doc.getElementById(id);
const element = (tag, text, cls) => {
  const el = doc.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const show = (id, value) => {
  byId(id).textContent = String(value);
};
const titles = {
  scope: "Files and scope",
  size: "Capped size",
  activity: "Recent activity",
  message: "Message",
  repeatedMessage: "Similar messages",
  repeatedPaths: "Repeated paths",
  repeatedCode: "Repeated code",
  actions: "Action hunks",
  names: "New name parts",
  tests: "Test vocabulary",
  revisited: "Repeated operations",
};
const input = () => ({
  path: byId("file").value.trim(),
  diff: byId("patch").value,
});
const prior = () => ({ path: byId("earlierPath").value.trim(), diff: byId("earlierPatch").value });
const value = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toFixed(3);
function tokenGrid(side, data) {
  const wrap = byId(side);
  wrap.replaceChildren();
  const words = data.words;
  const total = data.ids?.length ?? words.length;
  show(side + "Count", total.toLocaleString("en"));
  words.slice(0, 64).forEach((s, i) => {
    const kind = data.kinds[i];
    const item = element("span", undefined, "part");
    if (
      ["compare", "branch", "loop", "check", "exit", "empty", "error", "async", "call", "write"].includes(
        kind,
      )
    )
      item.classList.add("key");
    item.append(element("code", s), element("span", kind));
    wrap.append(item);
  });
  if (!words.length) wrap.append(element("span", "No tokens", "dim"));
  if (total > 64) wrap.append(element("span", "Showing the first 64", "dim"));
}

// A BPE token can end partway through a UTF-8 character. Do not show a
// spurious replacement character for that token or merge two token IDs.
function piece(id) {
  const part = decode([id]);
  if (!part || part.includes("\uFFFD")) {
    const ids = encode(part);
    if (ids.length !== 1 || ids[0] !== id) return "byte fragment";
  }
  return JSON.stringify(part).slice(1, -1).replaceAll(" ", "␣");
}
function displaySide(side, bpe) {
  if (!bpe) return side;
  const ids = encode(side.raw);
  return { ids, words: ids.slice(0, 64).map(piece), kinds: ids.slice(0, 64).map(String) };
}

function sample(hunks) {
  const idx = Number(byId("hunk").value);
  const h = hunks[idx];
  const limit = Number(byId("length").value);
  const mode = byId("projection").value;
  const bpe = mode === "bpe";
  const before = displaySide(h.removed, bpe),
    after = displaySide(h.added, bpe);
  tokenGrid("deleted", before);
  tokenGrid("inserted", after);
  show(
    "streamHint",
    bpe
      ? "Each piece appears above its o200k_base ID. ␣ marks a space. A byte fragment needs its neighbours to form a character."
      : "Each word appears above its role. Highlighted tokens can anchor an operation window.",
  );
  const list = (side) => {
    if (mode === "operation") {
      // Reconstruct each hunk side exactly as supplied by tokenizeDiff.
      // Joining token spellings here would lose lexical boundaries.
      return operationWindows(side.raw);
    }
    return [...ngrams(bpe ? side.ids : side[mode])].filter((a) => a.length === limit);
  };
  byId("lengthBlock").hidden = mode === "operation";
  const left = list(before),
    right = list(after);
  show(
    "windowHint",
    bpe
      ? "Before removing repeats, this hunk has " +
          left.length +
          " windows on the old side and " +
          right.length +
          " on the new side. The review score uses the code tokenizer in every view."
      : "Each distinct window counts once per side. ∅ marks a missing neighbour. Switching views only changes this display.",
  );
  const distinct = (items) => new Map(items.map((a) => [JSON.stringify(a), a]));
  const a = distinct(left),
    b = distinct(right);
  const diff = (x, y) => [...x].filter(([id]) => !y.has(id)).map(([, r]) => r);
  const removed = diff(a, b),
    added = diff(b, a);
  const shared = a.size - removed.length;
  show("same", shared + " shared");
  show("summary", removed.length + " removed · " + added.length + " added");
  const panel = byId("windows");
  panel.replaceChildren();
  for (const [symbol, rows] of [
    ["−", removed],
    ["+", added],
  ]) {
    for (const row of rows.slice(0, 10)) {
      const tile = element("div", undefined, symbol === "+" ? "window plus" : "window minus");
      tile.append(element("strong", symbol));
      row.forEach((t) => tile.append(element("code", t === "" ? "∅" : t)));
      panel.append(tile);
    }
    if (rows.length > 10)
      panel.append(
        element(
          "p",
          "Showing the first 10 of " +
            rows.length +
            " " +
            (symbol === "+" ? "added" : "removed") +
            " windows.",
          "dim",
        ),
      );
  }
  if (!added.length && !removed.length)
    panel.append(
      element(
        "p",
        shared
          ? "Both sides have exactly the same set of windows."
          : "No windows of this kind in this hunk.",
        "dim",
      ),
    );
}
function explain(result, alone) {
  const { effects, units, regions } = result;
  const limit = Math.max(...Object.values(effects).map(Math.abs), 0.1);
  const bars = byId("bars");
  bars.replaceChildren();
  for (const [name, amount] of Object.entries(effects)) {
    const row = element("div", undefined, "effect");
    const lane = element("div", undefined, "lane");
    lane.setAttribute("aria-hidden", "true");
    const fill = element("i", undefined, amount < 0 ? "down" : "up");
    fill.style.width = (50 * Math.abs(amount)) / limit + "%";
    lane.append(fill);
    row.append(element("span", titles[name]), lane, element("output", value(amount)));
    bars.append(row);
  }
  show("score", result.score.toFixed(3));
  show(
    "explainHistory",
    result.previousChanges
      ? "Earlier change contributes " + value(result.score - alone.score) + " in total."
      : "This change starts with empty history.",
  );
  show(
    "units",
    units.actionHunks +
      " action " +
      (units.actionHunks === 1 ? "hunk" : "hunks") +
      " · " +
      units.newNameParts +
      " new name " +
      (units.newNameParts === 1 ? "part" : "parts") +
      " · " +
      units.testTerms +
      " test " +
      (units.testTerms === 1 ? "term" : "terms"),
  );
  show(
    "site",
    regions.repeatedActionRegions +
      " repeated operation " +
      (regions.repeatedActionRegions === 1 ? "location" : "locations"),
  );
  const warnings = [];
  if (result.clipped) warnings.push("Input clipped by a tokenizer limit.");
  if (result.ambiguousTestPaths)
    warnings.push("The file name alone may have classified production code as a test.");
  if (!result.counts["existing.n"] && !result.counts["new.n"])
    warnings.push("No primary source file detected.");
  show("notes", warnings.join(" "));
}

function compute() {
  const err = byId("error");
  const use = byId("history").checked;
  byId("earlierFields").hidden = !use;
  try {
    const file = input();
    const current = { files: [file], message: byId("message").value };
    const scan = createChangeTokenizer();
    if (use) {
      const prev = prior();
      if (!prev.diff.trim()) throw Error("Enter an earlier diff or turn off the earlier change.");
      try {
        scan({ files: [prev], message: byId("earlierMessage").value });
      } catch (error) {
        throw Error("Earlier change. " + error.message);
      }
    }
    const raw = tokenizeDiff(file, (text) => text);
    const hunks = tokenizeDiff(file);
    if (!hunks.length) throw Error("Paste one file’s unified diff, starting with a hunk header.");
    hunks.forEach((h, i) => {
      h.removed.raw = raw[i].removed;
      h.added.raw = raw[i].added;
    });
    const result = scan(current);
    const first = use ? createChangeTokenizer()(current) : result;
    const id = byId("hunk"),
      chosen = Number(id.value) || 0;
    id.replaceChildren();
    hunks.forEach((_, i) => {
      const o = element("option", "Hunk " + (i + 1) + " of " + hunks.length);
      o.value = String(i);
      id.append(o);
    });
    id.value = String(Math.min(chosen, hunks.length - 1));
    byId("hunkBlock").hidden = hunks.length < 2;
    sample(hunks);
    explain(result, first);
    show("lineCount", result.lines + " changed " + (result.lines === 1 ? "line" : "lines"));
    err.hidden = true;
    byId("observed").hidden = false;
    err.textContent = "";
  } catch (error) {
    err.textContent = error.message;
    err.hidden = false;
    byId("observed").hidden = true;
  }
}

const fields = ["file", "message", "patch", "earlierPath", "earlierPatch", "earlierMessage"];
let next;
function refresh() {
  globalThis.clearTimeout(next);
  next = globalThis.setTimeout(compute, 115);
}
fields.forEach((id) => byId(id).addEventListener("input", refresh));
for (const k of ["history", "length", "projection", "hunk"]) byId(k).addEventListener("change", compute);
byId("sample").addEventListener("click", () => {
  for (const id of fields) byId(id).value = byId(id).defaultValue;
  byId("history").checked = true;
  byId("length").value = "3";
  byId("projection").value = "operation";
  compute();
});
compute();
