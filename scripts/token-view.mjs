// Serialized into the offline report by token-report.mjs.
export function view(document, interval) {
  const get = (k) => document.getElementById(k);
  const { series, budget, labels } = JSON.parse(get("dataset").textContent);
  const budgets = [
    "Top 5%",
    "Top 10%",
    "10% of PRs and lines · fill slots",
    "Top 20%",
    "Blocking queue · same PR count",
    "Blocking queue · PR and line caps",
    "Blocking queue · fill slots under both caps",
    "10% of PRs · skip over 10% line cap",
    "10% of PRs · skip over 25% line cap",
    "10% of PRs · skip over 50% line cap",
    "Weakened tests · PR and line caps",
  ];
  const lineKeys = {
    focus: "Changed operation patterns",
    matched: "Matched character features",
    characters: "Line length",
    tokens: "Token count",
    subwords: "Subword count",
    words: "Distinct names",
    exact: "Exact edit overlap",
    order: "Patch order",
  };
  const title = {
    confirmation: "Edit study",
    panel: "Context study",
    replication: "Intent study",
    overflow: "Workload study",
    triples: "Role triple study",
    priority: "Patch tokenizer study",
    external: "Fixed-budget replication",
    field: "Tokenizers on new projects",
  };
  const nf = new Intl.NumberFormat("en-US");
  const number = (x) => nf.format(x);
  const sign = (x) => (x > 0 ? "+" : "") + number(x);
  const rate = (x, n) => (n ? ((100 * x) / n).toFixed(1) + "%" : "—");
  const points = (v) => (v > 0 ? "+" : "") + (100 * v).toFixed(2);
  const scope = () => series[get("study").value];
  const pct = (v) => (v.low === null ? "unavailable" : points(v.low) + " to " + points(v.high) + " pp");
  const html = (id, v) => {
    get(id).innerHTML = v;
  };
  const text = (id, v) => {
    get(id).textContent = v;
  };
  const safe = (v) =>
    String(v)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  function options(id, pairs, defaultValue) {
    html(id, pairs.map(([v, s]) => '<option value="' + safe(v) + '">' + safe(s) + "</option>").join(""));
    if (pairs.some(([v]) => v === defaultValue)) get(id).value = defaultValue;
  }
  function table(id, headers, rows) {
    html(
      id,
      "<table><thead><tr>" +
        headers.map((s) => '<th scope="col">' + safe(s) + "</th>").join("") +
        "</tr></thead><tbody>" +
        rows
          .map(
            ([css, ...cells]) =>
              '<tr class="' + css + '">' + cells.map((s) => "<td>" + s + "</td>").join("") + "</tr>",
          )
          .join("") +
        "</tbody></table>",
    );
  }
  const metric = (heading, value, note) =>
    '<div><span class="eyebrow">' +
    heading +
    '</span><span class="metric">' +
    value +
    '</span><div class="compare">' +
    note +
    "</div></div>";
  const delta = (n) =>
    '<strong class="' + (n === 0 ? "" : n > 0 ? "positive" : "negative") + '">' + sign(n) + "</strong>";
  function bar(x, opposite = false) {
    return (
      '<div class="track"><span class="fill ' +
      (opposite ? (x < 0 ? "minus" : "plus") : "") +
      '" style="width:' +
      Math.abs(x) * (opposite ? 50 : 100) +
      '%"></span></div>'
    );
  }
  let priced = false;
  function controls(fresh) {
    const { projects, keys, traced } = scope();
    get("traced").hidden = !traced;
    if (!traced && get("outcome").value === "traced") get("outcome").value = "all";
    const mode = get("budget").value;
    const current = get("project").value;
    const isBlocked = ["blocked", "blockedSlots", "balanced"].includes(mode);
    const priority = keys.includes("tokenRisk");
    get("priorityMode").hidden = !priority;
    if (fresh) {
      priced = false;
      get("basis").value = priority ? "1" : "0";
    }
    get("price").setAttribute("aria-pressed", String(priced));
    text("price", priced ? "Return to score order" : "Rank by review effort");
    text(
      "costGuide",
      priced
        ? "The edit rule and fitted rankings now account for lines changed. The chart below measures the combined cost of opening and reading."
        : "The ranking uses review scores. Switch to include the cost of opening and reading each PR.",
    );
    const choice = (k) => (priced ? k.replace(/^token/, "cost") : k.replace(/^cost/, "token"));
    const choices = keys
      .filter((k) => choice(k) === k)
      .filter((k) => (k === "blocked" ? isBlocked : k === "weakened" ? mode === "weakened" : true))
      .map((k) => [k, labels[k]]);
    const list = projects.map((p) => [p.repo, p.repo]).sort(([a], [b]) => a.localeCompare(b));
    options("project", [["", "All " + projects.length + " repositories"], ...list], current);
    const a = choice(get("pickA").value),
      b = choice(get("pickB").value);
    const triples = get("study").value.startsWith("triples");
    const field = get("study").value.startsWith("field");
    const primary = priority
      ? choice(field ? "tokenEdits" : "tokenRisk")
      : triples
        ? "patterns"
        : keys.includes("intent")
          ? "intent"
          : "activity";
    const control = priority
      ? choice(field ? "tokenBaseline" : "tokenContext")
      : triples
        ? "areaCharacters"
        : keys.includes("intent")
          ? "intentChars"
          : "detectors";
    const start = isBlocked ? "blocked" : mode === "weakened" ? "weakened" : control;
    options("pickA", choices, fresh || !choices.some(([key]) => key === a) ? primary : a);
    options("pickB", choices, fresh || !choices.some(([key]) => key === b) ? start : b);
    refresh();
  }
  let visible = [],
    page = 0;
  function lines() {
    const { lines } = scope();
    const outcome = get("outcome").value;
    const detail = lines?.[outcome === "product" ? "product" : "overall"];
    const hidden = !detail || !!get("project").value || ["fix", "traced"].includes(outcome);
    get("local").hidden = hidden;
    if (hidden) return;
    text(
      "lineDescription",
      "Separate analysis of " +
        number(detail.cases) +
        " changes with a linked repair to a trackable JS/TS line. Each method selects the top 10% of added source lines in each eligible PR. The repair touching a line does not establish which line caused the bug.",
    );
    table(
      "lineTable",
      ["Method", "Selected lines", "PRs reached", "Share"],
      detail.methods
        .filter(([k]) => lineKeys[k])
        .sort((a, b) => b[1] - a[1])
        .map(([k, n, m]) => [
          k === "focus" ? "this" : "",
          lineKeys[k],
          number(m),
          number(n),
          rate(n, detail.cases),
        ]),
    );
  }

  function describe(r) {
    const value = r.reason;
    if (!value) return "";
    const chosen = [get("pickA").value, get("pickB").value];
    const ranks = [...new Set(chosen)]
      .flatMap((key) => {
        const point = r.work[scope().keys.indexOf(key)];
        if (!point) return [];
        return [
          safe(labels[key]) +
            " ranked this PR <strong>" +
            number(point[1]) +
            " of " +
            number(r.total) +
            "</strong>.",
        ];
      })
      .join(" ");
    const signed = (v) => (Math.round(v * 1000) === 0 ? "0.000" : (v > 0 ? "+" : "") + v.toFixed(3));
    const count = (n, name) => number(n) + " " + name + (n === 1 ? "" : "s");
    const e = value.effects;
    const weights = [
      ["Starting score", e.intercept],
      ["Change and token counts", e.change + e.volume],
      ["Message and paths", e.message + e.title + e.body + e.path],
      ["Code and term overlap", e.code],
      ["Tests", e.tests],
      ["Patch score", value.score],
    ];
    const lines = weights.map(([name, f]) => "<dt>" + name + "</dt><dd>" + signed(f) + "</dd>").join("");
    return (
      '<details class="why"><summary>Queue positions and token counts</summary>' +
      (ranks
        ? "<p>" + ranks + " Positions use the complete project queues before budget limits.</p>"
        : "") +
      (r.units
        ? "<p><strong>Fixed edit rule</strong> counted " +
          count(r.units[0], "action hunk") +
          ", " +
          count(r.units[1], "new name part") +
          " and " +
          count(r.units[2], "term") +
          " from test-like paths. That can include product folders named integration or unit. The rule also considers scope, the original message and how closely this resembles earlier changes.</p>"
        : "") +
      "<p>" +
      count(value.lines, "changed line") +
      " in " +
      count(value.files, "file") +
      ". The added code contained " +
      count(value.operations, "distinct operation pattern") +
      " absent from the removed code. " +
      "Of the newly introduced name fragments, " +
      number(value.title) +
      " matched the title and " +
      number(value.tests) +
      " matched added test text." +
      (value.clipped ? " <strong>Input limits reached.</strong>" : "") +
      "</p>" +
      "<dl>" +
      lines +
      '</dl><p class="muted">These are contributions to the original patch tokenizer score, before any effort adjustment. Higher scores move a PR up that queue. Values are rounded and do not explain the cause of a failure.</p></details>'
    );
  }

  function showCases() {
    const mode = get("match").value;
    const search = get("search").value.trim().toLowerCase();
    const a = labels[get("pickA").value],
      b = labels[get("pickB").value];
    const cases = visible.filter(
      (r) =>
        (mode === "all" || r.which === Number(mode)) &&
        (!search ||
          (
            r.repo +
            " #" +
            r.pr +
            " " +
            r.sha +
            " " +
            r.links.flat().join(" ") +
            " " +
            (r.repairs ?? []).flat().join(" ")
          )
            .toLowerCase()
            .includes(search)),
    );
    const perPage = 8,
      total = Math.ceil(cases.length / perPage);
    page = Math.min(Math.max(0, total - 1), Math.max(0, page));
    const first = page * perPage;
    text(
      "page",
      cases.length
        ? number(first + 1) +
            "–" +
            number(Math.min(first + perPage, cases.length)) +
            " of " +
            number(cases.length) +
            " cases"
        : "No cases match these filters.",
    );
    get("prev").disabled = page === 0;
    get("next").disabled = page >= total - 1;
    html(
      "records",
      cases
        .slice(first, first + perPage)
        .map((r) => {
          const link = (path, caption) =>
            '<a target="_blank" rel="noopener noreferrer" href="https://github.com/' +
            safe(r.repo) +
            "/" +
            safe(path) +
            '">' +
            safe(caption) +
            "</a>";
          const note = ["Neither method", a + " only", b + " only", "Both methods"][r.which];
          const proof = r.links
            .map(
              ([, url, date, basis]) =>
                '<div class="link"><div>' +
                link(url, url.slice(0, 17)) +
                '<br><small class="muted">' +
                safe(date.slice(0, 10)) +
                "</small></div><span>" +
                safe(basis) +
                "</span></div>",
            )
            .join("");
          const edits = (r.repairs ?? [])
            .map(
              ([sha, n]) =>
                '<div class="link"><div>' +
                link("commit/" + sha, sha.slice(0, 10)) +
                "</div><span>The linked follow-up changed " +
                number(n) +
                " added source " +
                (n === 1 ? "line" : "lines") +
                ".</span></div>",
            )
            .join("");
          return (
            '<article><div class="row"><h3>' +
            link("pull/" + r.pr, r.repo + " #" + r.pr) +
            ' <span class="label">' +
            (r.product ? "Product" : "Other") +
            '</span></h3><span class="muted">' +
            safe(note) +
            '</span></div><small class="muted">Landed ' +
            new Date(r.time).toISOString().slice(0, 10) +
            " · " +
            link("commit/" + r.sha, r.sha.slice(0, 10)) +
            '</small><div class="links">' +
            proof +
            edits +
            "</div>" +
            describe(r) +
            "</article>"
          );
        })
        .join(""),
    );
  }
  function workload() {
    const { projects, keys } = scope();
    const a = get("pickA").value,
      b = get("pickB").value;
    const available = visible.length && ![a, b].some((k) => k === "blocked" || k === "weakened");
    get("work").hidden = !available;
    if (!available) return;
    const basis = Number(get("basis").value);
    const totals = new Map(projects.map((p) => [p.repo, p.cost]));
    const cost = (row, key) => {
      const sizes = totals.get(row.repo),
        n = row.work[keys.indexOf(key)];
      const part = (i) => (sizes[i] ? n[i] / sizes[i] : 0);
      return basis === 3 ? (part(0) + part(1)) / 2 : part(basis);
    };
    const first = [],
      second = [],
      weeks = new Map(),
      repos = new Map();
    for (const row of visible) {
      const x = cost(row, a),
        y = cost(row, b);
      first.push(x);
      second.push(y);
      const add = (blocks, id) => {
        const v = blocks.get(id) ?? [0, 0];
        v[0] += y - x;
        v[1]++;
        blocks.set(id, v);
      };
      add(weeks, row.repo + "/" + Math.floor(row.time / (7 * 86400000)));
      add(repos, row.repo);
    }
    const size = first.length;
    const mean = (v) => v.reduce((sum, x) => sum + x, 0) / size;
    const p = mean(first),
      q = mean(second);
    const x = get("basis").selectedOptions[0].textContent;
    text("axis", x + " reviewed in each repository");
    html(
      "workTitle",
      "Mean effort to reach a case &nbsp; <strong class='first'>" +
        safe(labels[a]) +
        " " +
        rate(p, 1) +
        "</strong> &nbsp; / &nbsp; <strong class='second'>" +
        safe(labels[b]) +
        " " +
        rate(q, 1) +
        "</strong>",
    );
    const ci = interval([...weeks.values()]),
      other = interval([...repos.values()]);
    text(
      "workDelta",
      "Effort saved with " +
        labels[a] +
        " was " +
        points(q - p) +
        " percentage points. Paired 95% intervals by project-week " +
        pct(ci) +
        " and by project " +
        pct(other) +
        ".",
    );
    // Cumulative recall through each 0.1% of effort. No interpolation across a large PR.
    function path(v) {
      v.sort((l, r) => l - r);
      let n = 0,
        d = "M0 250";
      for (let j = 0; j <= 1000; j++) {
        if (n === size || v[n] > j / 1000 + Number.EPSILON * 4) continue;
        while (n < size && v[n] <= j / 1000 + Number.EPSILON * 4) n++;
        d += "H" + j + "V" + (250 * (1 - n / size)).toFixed(2);
      }
      return d + "H1000";
    }
    get("curveA").setAttribute("d", path(first));
    get("curveB").setAttribute("d", path(second));
    function readout() {
      const limit = Number(get("limit").value);
      const found = (v) => v.filter((item) => item <= limit / 100 + Number.EPSILON * 4).length;
      const bill = (key) => {
        let opened = 0,
          lines = 0;
        const selected = get("project").value;
        for (const project of projects) {
          if (selected && selected !== project.repo) continue;
          const [n, l] = project.spending[keys.indexOf(key)][basis][limit / 5];
          opened += n;
          lines += l;
        }
        return " · " + number(opened) + " PRs · " + number(lines) + " lines";
      };
      const marker = get("marker");
      marker.setAttribute("x1", limit * 10);
      marker.setAttribute("x2", limit * 10);
      text("limitName", limit + "% of effort");
      text(
        "foundA",
        labels[a] + " · " + number(found(first)) + " cases (" + rate(found(first), size) + ")" + bill(a),
      );
      text(
        "foundB",
        labels[b] + " · " + number(found(second)) + " cases (" + rate(found(second), size) + ")" + bill(b),
      );
    }
    get("limit").oninput = readout;
    get("chart").onpointerdown = (e) => {
      const box = get("chart").getBoundingClientRect();
      get("limit").value = 5 * Math.round((20 * (e.clientX - box.left)) / box.width);
      readout();
    };
    readout();
  }
  function decision(test) {
    get("decision").hidden = !test;
    if (!test || get("decisionTitle").textContent) return;
    const passed = test.filter((s) => s.result === "pass").length;
    const titles = [
      "The edit rule missed its first test against the two Unslop rankings.",
      "The rule beat both Unslop rankings. The benefit beyond size is uncertain.",
      "The rule beat Unslop and both size controls. The role of source edits is uncertain.",
      "The rule beat both Unslop rankings and all three token controls.",
    ];
    text("decisionTitle", "Primary test · " + titles[passed]);
    const comparisons = test.flatMap(({ result, rows }, i) =>
      rows.map((r) => ({ ...r, result, step: i + 1 })),
    );
    table(
      "decisionTable",
      ["Compare with", "Step result", "Net cases", "Recall change", "95% interval"],
      comparisons.map(({ key, result, step, hits, recall }) => [
        "",
        '<button type="button">' + safe(labels[key]) + "</button>",
        "Step " + number(step) + " · " + safe(result),
        delta(hits),
        points(recall.difference) + " pp",
        pct(recall),
      ]),
    );
    get("decisionTable")
      .querySelectorAll("button")
      .forEach((button, i) => {
        button.onclick = () => {
          get("pickA").value = "tokenEdits";
          get("pickB").value = comparisons[i].key;
          refresh();
          get("pickB").focus();
        };
      });
  }
  function refresh() {
    const { projects, keys } = scope();
    const mode = get("budget").value,
      idx = budget.indexOf(mode);
    const repo = get("project").value;
    const outcome = get("outcome").value;
    const a = get("pickA").value,
      b = get("pickB").value;
    const left = keys.indexOf(a),
      right = keys.indexOf(b);
    const foundAt = (mask, i) => Math.floor(mask / 2 ** i) % 2;
    const totals = keys.map(() => [0, 0, 0]);
    const active = projects.filter((p) => !repo || p.repo === repo);
    const report = [],
      weeks = new Map(),
      whole = [];
    visible = [];
    let n = 0,
      gain = 0,
      loss = 0;
    for (const p of active) {
      n += p.n;
      const data = p.stats[idx];
      const cases = p.cases.filter((c) => {
        if (outcome === "all") return true;
        if (outcome === "product") return c.product;
        if (outcome === "traced") return !!c.repairs;
        return c.links.some(([, url]) => !url.startsWith("issues/"));
      });
      const hits = keys.map((k, i) => {
        const found = cases.filter((c) => foundAt(c.picks[idx], i)).length;
        totals[i][0] += data[i][0];
        totals[i][1] += data[i][1];
        totals[i][2] += found;
        return found;
      });
      for (const r of cases) {
        const m = r.picks[idx];
        const which = foundAt(m, left) + 2 * foundAt(m, right);
        const block = p.repo + "/" + Math.floor(r.time / (7 * 86400000));
        const v = weeks.get(block) ?? [0, 0];
        if (which === 1) {
          v[0]++;
          gain++;
        }
        if (which === 2) {
          v[0]--;
          loss++;
        }
        v[1]++;
        weeks.set(block, v);
        visible.push({ ...r, repo: p.repo, total: p.n, which });
      }
      const delta = hits[left] - hits[right];
      report.push({ repo: p.repo, rows: p.n, cases: cases.length, a: hits[left], b: hits[right], delta });
      if (cases.length) whole.push([delta, cases.length]);
    }
    const [m, l, found] = totals[left],
      [m0, l0, old] = totals[right],
      count = visible.length;
    const ci = interval([...weeks.values()]),
      other = interval(whole);
    const name = labels[a],
      reference = labels[b];
    const cap = ["blocked", "weakened", "balanced", "balanced10"].includes(mode) || mode.startsWith("cap");
    const note = cap
      ? mode.startsWith("balanced")
        ? "Both rankings fill as many slots as possible, adjusting for size."
        : "Both rankings skip whole changes that exceed the remaining line allowance."
      : "No line cap. Rankings use the same number of PRs within each repository.";
    const study = get("study").value;
    const exploratory =
      !study.startsWith("field") && [a, b].some((key) => /^(token|cost)Edit/.test(key))
        ? " These projects helped develop the edit rule. Treat this comparison as exploratory."
        : study.startsWith("priority") &&
            [a, b].some((key) => /^(token|cost)(Past|Without|WithSizes)/.test(key))
          ? " These projects helped develop the history ranking."
          : "";
    text(
      "explain",
      number(n) +
        " merged changes · " +
        number(count) +
        " linked cases · " +
        rate(count, n) +
        " link rate. " +
        note +
        exploratory,
    );
    text(
      "headline",
      name + " found " + number(found) + " cases and " + reference + " found " + number(old) + ".",
    );
    html(
      "stats",
      [
        metric("Cases gained", delta(found - old), number(gain) + " added · " + number(loss) + " lost"),
        metric("Recall", rate(found, count), "vs " + rate(old, count)),
        metric("PRs reviewed", number(m), "vs " + number(m0)),
        metric("Changed lines", number(l), "vs " + number(l0)),
      ].join(""),
    );
    let body = "There are no linked cases in this selection.";
    if (count) {
      const useProjects = keys.includes("tokenRisk");
      const primary = useProjects ? other : ci;
      const unit = useProjects ? "whole-project" : "week";
      const conclusion =
        primary.low === null
          ? "Insufficient blocks for a confidence interval."
          : "The " +
            unit +
            " interval " +
            (primary.low <= 0 && primary.high >= 0 ? "includes" : "excludes") +
            " zero.";
      body =
        "<p>Recall changed by <strong>" +
        points((found - old) / count) +
        " percentage points</strong>. " +
        conclusion +
        "</p><p>Paired 95% intervals &nbsp; · &nbsp; Project-weeks <strong>" +
        pct(ci) +
        "</strong> &nbsp; · &nbsp; Whole projects <strong>" +
        pct(other) +
        "</strong></p>";
    }
    html("intervals", body);
    decision(!repo && outcome === "all" && mode === "balanced10" && !priced && scope().tests);
    text("totals", "Ranked by cases found. The bars are scaled to the best result at the selected budget.");
    const options = Array.from(get("pickA").options, (o) => o.value);
    const best = Math.max(1, ...options.map((k) => totals[keys.indexOf(k)][2]));
    const data = options.map((k) => {
      const [pr, lines, hits] = totals[keys.indexOf(k)];
      return [
        k === a ? "this" : k === b ? "that" : "",
        labels[k],
        bar(hits / best),
        number(hits),
        rate(hits, count),
        rate(hits, pr),
        number(pr),
        number(lines),
        hits,
      ];
    });
    table(
      "methods",
      ["Method", "Cases", "Found", "Recall", "Precision", "PRs", "Lines"],
      data.sort((x, y) => y.at(-1) - x.at(-1)).map((r) => r.slice(0, -1)),
    );
    for (const cell of get("methods").querySelectorAll("td:nth-child(2)")) cell.className = "measure";
    get("byRepo").hidden = !!repo;
    if (!repo) {
      const wins = report.filter((r) => r.delta > 0).length,
        losses = report.filter((r) => r.delta < 0).length;
      text(
        "spread",
        name +
          " found more cases in " +
          wins +
          " repositories, fewer in " +
          losses +
          ", and tied in " +
          (report.length - wins - losses) +
          ".",
      );
      const scale = Math.max(1, ...report.map((r) => Math.abs(r.delta)));
      table(
        "repoTable",
        ["Repository", "Eligible", "Cases", "Priority", "Comparison", "Net", "Difference"],
        report
          .sort((x, y) => y.delta - x.delta || y.cases - x.cases)
          .map((r) => [
            "",
            safe(r.repo),
            number(r.rows),
            number(r.cases),
            number(r.a),
            number(r.b),
            delta(r.delta),
            bar(r.delta / scale, true),
          ]),
      );
      for (const cell of get("repoTable").querySelectorAll("td:last-child")) cell.className = "measure";
    }
    page = 0;
    showCases();
    workload();
    lines();
  }
  options(
    "study",
    Object.entries(series).map(([value, study]) => [
      value,
      title[value.replace("2026", "")] +
        " · " +
        study.projects.length +
        " projects" +
        (value.endsWith("2026") ? " · 2026" : ""),
    ]),
  );
  options(
    "budget",
    budget.map((s, i) => [s, budgets[i]]),
    get("study").value === "field" ? "balanced10" : "10",
  );
  get("price").onclick = () => {
    priced = !priced;
    get("basis").value = priced ? "3" : "1";
    get("limit").value = "10";
    controls(false);
  };
  get("basis").onchange = workload;
  get("study").onchange = () => controls(true);
  get("budget").onchange = () => controls(false);
  for (const k of ["project", "outcome", "pickA", "pickB"]) get(k).onchange = refresh;
  get("flip").onclick = () => {
    const a = get("pickA").value;
    get("pickA").value = get("pickB").value;
    get("pickB").value = a;
    refresh();
  };
  get("search").oninput = get("match").onchange = () => {
    page = 0;
    showCases();
  };
  get("next").onclick = () => {
    page++;
    showCases();
  };
  get("prev").onclick = () => {
    page--;
    showCases();
  };
  controls(true);
}
