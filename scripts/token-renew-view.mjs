// This function is also the complete client. Use the DOM's text setters
// for all evidence. A project name or note must never become markup.
export function reviewPage(document) {
  const get = (id) => document.getElementById(id);
  const data = JSON.parse(get("study").textContent);
  const { labels, items, pairs, decision, flags, stats, cases } = data;
  const keys = Object.keys(labels);
  const idx = (k) => keys.indexOf(k);
  const num = (n) => n.toLocaleString("en-US");
  const percent = (x) => (100 * x).toFixed(2) + "%";
  function signed(n, decimals = 0) {
    const value = decimals ? Math.abs(n).toFixed(decimals) : num(Math.abs(n));
    return (n > 0 ? "+" : n < 0 ? "−" : "") + value;
  }
  function point(n) {
    if (n === null) return "n/a";
    if (n !== 0 && Math.abs(n) < 0.00005) return (n > 0 ? "+" : "−") + Math.abs(n * 100).toPrecision(2);
    return signed(n * 100, 2);
  }
  function interval(q) {
    return point(q.low) + " to " + point(q.high);
  }
  const elem = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const put = (id, text) => {
    get(id).textContent = text;
  };
  function options(id, list, value) {
    get(id).replaceChildren(
      ...list.map(([key, title]) => {
        const o = elem("option", title);
        o.value = key;
        return o;
      }),
    );
    get(id).value = value;
  }
  const design = [
    "Improve on Unslop findings alone and with volume.",
    "Improve on size and file activity using token and character counts.",
    "Add information beyond the same message and path features.",
    "Add information beyond repeated code and test vocabulary.",
    "Gain from matching the operation at a revisited location.",
  ];
  const prior = {
    tokenChanges: [
      "tokenBaseline",
      "tokenRules",
      "changeSizeWords",
      "changeWords",
      "changeTestWords",
      "changeAny",
      "tokenEdits",
      "tokenPast",
      "rawBpe",
    ],
    rawBpe: ["bpeCount", "bpeChars", "tokenRules", "tokenBaseline", "tokenChanges", "tokenPast"],
    bpeHistory: [
      "tokenPast",
      "frequencyHistory",
      "syntaxHistory",
      "tfidfHistory",
      "tokenChanges",
      "tokenBaseline",
    ],
    tfidfHistory: [
      "tokenPast",
      "frequencyTfIdf",
      "syntaxHistory",
      "bpeHistory",
      "tokenChanges",
      "tokenBaseline",
    ],
  };
  const descriptions = {
    tokenChanges:
      "The fixed rule counts action hunks, new name parts and terms added to tests. It also considers scope, message tokens, recent repetition and changed operations at revisited locations.",
    tokenRules: "The findings ranking uses only the existing Unslop detectors.",
    tokenBaseline: "The volume comparison adds size, file mix and token counts to the Unslop findings.",
    tokenEdits: "The earlier rule uses different weights and no bonus for revisited operations.",
    tokenPast: "The earlier fitted model includes token patterns, message and path history.",
    changeSizeWords: "Ordinary token and hunk counts use message lengths and file activity for context.",
    changeSizeLength:
      "Character lengths and hunk counts use message lengths and file activity for context.",
    changeWords:
      "The same message and path terms accompany simpler counts of hunks, tokens and test lines.",
    changeLength: "The same message and path terms accompany character and hunk counts.",
    changeRepeatWords: "Simple counts keep the same message, path and local code repetition effects.",
    changeRepeatLength: "Character lengths keep the same message, path and code repetition effects.",
    changeTestWords: "Ordinary code counts keep the test vocabulary and code repetition effects.",
    changeAny: "Every revisit to a nonempty Git hunk header earns credit regardless of the operation.",
    changeNoRegion: "This version drops the bonus for revisiting an operation.",
    changeCodeOnly: "This restricted score uses code, tests and their history alone.",
    rawBpe:
      "The raw score counts overlapping sequences of two to four BPE tokens in added JS/TS. A sequence that occurs four times contributes twice as much as one occurrence.",
    bpeCount: "This counts BPE tokens in the additions within the same text limit.",
    bpeChars: "This counts the length of the added JS/TS.",
    bpeHistory:
      "This adds the weights of distinct BPE windows to the fitted history score. The weights come from earlier projects.",
    tfidfHistory:
      "This adds BPE weights to the fitted history score, accounting for within-change frequency and rarity in earlier projects.",
    frequencyHistory:
      "This control replaces individual window weights with the mean for similarly common windows.",
    frequencyTfIdf:
      "This control uses the same frequency and rarity weighting with average weights for similarly common windows.",
    syntaxHistory: "This adds weights for sequences of code token kinds to the fitted history score.",
  };
  const readout = [
    "The change tokenizer missed the first step against the two Unslop rankings.",
    "It beat both Unslop rankings. The next comparison with size and activity was inconclusive.",
    "It beat both Unslop and the size controls. The isolated contribution from code is uncertain.",
    "It beat the same-context controls. The contribution beyond repetition and test vocabulary is uncertain.",
    "It beat the repetition and test controls. The operation-specific location bonus remains uncertain.",
    "It passed all five steps, including the comparison with any location revisit.",
  ];
  const target = () => get("target").value,
    base = () => get("baseline").value;
  const recordsPerPage = 6;
  let page = 0;
  function measure(key, id) {
    const x = stats[key],
      rail = elem("div", undefined, "rail");
    const bar = elem("div", undefined, "fill");
    const fraction = x.hits / cases;
    bar.style.width = 100 * fraction + "%";
    rail.append(bar);
    get(id).replaceChildren(
      elem("b", labels[key]),
      elem("strong", percent(fraction)),
      rail,
      elem("span", num(x.hits) + " of " + num(cases) + " cases · " + num(x.lines) + " lines", "helper"),
    );
  }
  function contrast(a, b) {
    const q = pairs[a][b],
      x = q.recall,
      n = q.gained - q.lost;
    measure(a, "first");
    measure(b, "second");
    put("delta", signed(n) + " net " + (Math.abs(n) === 1 ? "case" : "cases"));
    get("delta").className = x.low > 0 ? "up" : x.high < 0 ? "down" : "";
    put("ci", point(x.difference) + " percentage points of recall · 95% interval " + interval(x));
    put(
      "exchange",
      num(q.gained) +
        " gained · " +
        num(q.lost) +
        " lost · " +
        num(stats[a].hits - q.gained) +
        " in both lists",
    );
    const step = a === "tokenChanges" && decision.find((s) => s.bases.includes(b));
    const status =
      step && step.decision !== "descriptive"
        ? "Step " +
          step.step +
          " " +
          (step.decision === "pass" ? "passed. " : "missed its overall target. ")
        : "Descriptive comparison. ";
    const result =
      x.low > 0
        ? "The interval favors " + labels[a] + ". "
        : x.high < 0
          ? "The interval favors " + labels[b] + ". "
          : "The interval includes zero. ";
    put(
      "interp",
      status +
        result +
        "In projects with cases, " +
        labels[a] +
        " reached more cases in " +
        num(q.wins) +
        ", fewer in " +
        num(q.losses) +
        " and the same number in " +
        num(q.ties) +
        ".",
    );
    put("definition", descriptions[a] + " " + descriptions[b]);
  }
  function draw(a, b) {
    const methods = [...new Set([...prior[a], b])];
    const max = Math.max(
      1,
      Math.ceil(
        100 *
          Math.max(
            ...methods.flatMap((k) => {
              const q = pairs[a][k].recall;
              return [Math.abs(q.low), Math.abs(q.high), Math.abs(q.difference)];
            }),
          ),
      ),
    );
    const pos = (x) => 50 + (5000 * x) / max;
    put("contrastTitle", labels[a] + " compared with other rankings");
    const head = elem("div", undefined, "compare head");
    const axis = elem("span", undefined, "axis");
    for (const s of ["−" + max + " pp", "0", "+" + max + " pp"]) axis.append(elem("span", s));
    head.append(
      elem("span", "Compare with"),
      axis,
      elem("strong", "Net cases"),
      elem("span", "Recall · 95% interval"),
    );
    const forest = get("forest");
    forest.replaceChildren(head);
    for (const k of methods) {
      const row = elem("div", undefined, "compare" + (k === b ? " active" : ""));
      const button = elem("button", labels[k]);
      button.type = "button";
      button.setAttribute("aria-pressed", String(k === b));
      button.onclick = () => {
        get("baseline").value = k;
        refresh();
        const next = get("forest").querySelector('button[aria-pressed="true"]');
        next.focus({ preventScroll: true });
      };
      const q = pairs[a][k],
        x = q.recall;
      const kind = x.low > 0 ? "up" : x.high < 0 ? "down" : "";
      const line = elem("div", undefined, "interval " + kind);
      line.setAttribute("aria-hidden", "true");
      const w = elem("span", undefined, "whisker"),
        dot = elem("span", undefined, "dot");
      w.style.left = pos(x.low) + "%";
      w.style.width = pos(x.high) - pos(x.low) + "%";
      dot.style.left = pos(x.difference) + "%";
      line.append(w, dot);
      row.append(
        button,
        line,
        elem("strong", signed(q.gained - q.lost), kind),
        elem("span", point(x.difference) + " (" + interval(x) + ")"),
      );
      forest.append(row);
    }
  }
  function alertRows(a) {
    put(
      "alertIntro",
      "For each project, give " +
        labels[a] +
        " the exact number of alerts and at most their total changed lines. Keep the original alerts as the comparison. These are separate budgets for each signal.",
    );
    const rows = get("alertRows");
    rows.replaceChildren();
    for (const [key, name] of Object.entries({
      blocked: "Unslop block",
      calibrated: "Calibrated block",
      growth: "Growth",
      weakened: "Weakened tests",
    })) {
      const r = flags[key],
        s = r[a];
      const div = elem("div");
      div.append(
        elem("h3", name + " · " + num(r.n) + " reviews"),
        elem("b", num(s.hits) + " vs " + num(r.hits) + " cases"),
        elem("p", point(s.recall.difference) + " pp · 95% interval " + interval(s.recall), "helper"),
        elem("p", num(s.lines) + " vs " + num(r.lines) + " changed lines", "helper"),
      );
      rows.append(div);
    }
  }
  function link(repo, ref, name) {
    const node = elem("a", name);
    node.href = "https://github.com/" + repo + "/" + ref;
    node.target = "_blank";
    node.rel = "noopener noreferrer";
    return node;
  }
  const state = (item, method) => item.ranks[idx(method)];
  const date = (time) => new Date(time).toISOString().slice(0, 10);
  function example(r, a, b) {
    const article = elem("article"),
      head = elem("div"),
      content = elem("div");
    const title = elem("h3");
    title.append(link(r.repo, "pull/" + r.pr, r.repo + " #" + r.pr));
    const line = elem("time", date(r.at) + " · " + num(r.lines) + " lines");
    head.append(title, line);
    for (const k of [a, b]) {
      const rank = state(r, k);
      head.append(
        elem("p", labels[k] + (rank > 0 ? " · selected" : " · skipped"), rank > 0 ? "up" : "helper"),
      );
    }
    for (const x of r.links) {
      const note = elem("p", x.note + " ");
      note.append(
        link(r.repo, x.ref, (x.category === "product" ? "Product" : "Other") + " · " + date(x.utc)),
      );
      content.append(note);
    }
    const details = elem("details");
    details.append(elem("summary", "Queue positions and edit counts"));
    for (const k of [a, b])
      details.append(
        elem(
          "p",
          labels[k] + " ranked this change " + num(Math.abs(state(r, k))) + " of " + num(r.n) + ".",
        ),
      );
    const [hunks, words, tests] = r.edits;
    details.append(
      elem(
        "p",
        "The change had " +
          num(hunks) +
          " action hunks, " +
          num(words) +
          " new name parts, " +
          num(tests) +
          " test terms and " +
          num(r.locations) +
          " revisited operation locations. The available history contained " +
          num(r.depth) +
          " earlier changes.",
      ),
    );
    details.append(
      elem(
        "p",
        "Positions are before the line cap. Cost can move a smaller change ahead of a larger one. " +
          (r.blocked ? "Unslop flagged a block. " : "Unslop recorded no block. ") +
          (r.incomplete ? "Detector input was incomplete. " : "") +
          (r.clipped ? "The tokenizer clipped some input." : ""),
        "helper",
      ),
    );
    content.append(details);
    article.append(head, content);
    return article;
  }
  function examples() {
    const a = target(),
      b = base(),
      project = get("project").value,
      choose = get("selection").value;
    const list = items.filter((r) => {
      if (project && r.repo !== project) return false;
      const x = state(r, a) > 0,
        y = state(r, b) > 0;
      return choose === "all" || (x ? (y ? "both" : "gained") : y ? "lost" : "neither") === choose;
    });
    const start = page * recordsPerPage,
      n = list.length;
    get("records").replaceChildren(
      ...list.slice(start, start + recordsPerPage).map((r) => example(r, a, b)),
    );
    get("prev").disabled = page === 0;
    get("next").disabled = start + recordsPerPage >= n;
    put(
      "total",
      n
        ? num(start + 1) + "–" + num(Math.min(start + recordsPerPage, n)) + " of " + num(n) + " cases"
        : "No cases in this selection.",
    );
  }
  function refresh() {
    const a = target(),
      b = base();
    contrast(a, b);
    draw(a, b);
    alertRows(a);
    const x = pairs[a][b];
    options(
      "selection",
      [
        ["gained", "Only " + labels[a]],
        ["lost", "Only " + labels[b]],
        ["both", "Both lists"],
        ["neither", "Neither list"],
        ["all", "All linked cases"],
      ],
      x.gained ? "gained" : x.lost ? "lost" : "all",
    );
    page = 0;
    examples();
  }
  function change() {
    const a = target();
    options(
      "baseline",
      keys.filter((k) => k !== a).map((k) => [k, labels[k]]),
      prior[a][0],
    );
    refresh();
  }
  put(
    "scope",
    num(data.repositories) +
      " projects · " +
      num(data.changes) +
      " PRs · " +
      num(data.opened) +
      " reviews per ranking",
  );
  put("conclusion", readout[decision.filter((s) => s.decision === "pass").length]);
  for (const s of decision) {
    const line = elem("li", design[s.step - 1] + " ");
    line.append(
      elem("strong", { pass: "Passed", failed: "Missed", descriptive: "Descriptive" }[s.decision]),
    );
    get("steps").append(line);
  }
  options(
    "project",
    [["", "All projects with cases"], ...[...new Set(items.map((x) => x.repo))].sort().map((s) => [s, s])],
    "",
  );
  options(
    "target",
    Object.keys(pairs).map((k) => [k, labels[k]]),
    "tokenChanges",
  );
  get("target").onchange = change;
  get("baseline").onchange = refresh;
  get("project").onchange = get("selection").onchange = () => {
    page = 0;
    examples();
  };
  get("prev").onclick = () => {
    page--;
    examples();
  };
  get("next").onclick = () => {
    page++;
    examples();
  };
  change();
}
