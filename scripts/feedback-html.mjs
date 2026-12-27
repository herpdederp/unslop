// Keep the private sample in a separate data island. Only the aggregate
// summary and counts from the fixed questionnaire enter the download.
export function renderFeedback(summary, cases, range) {
  const data = JSON.stringify({ summary, cases, range }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Unslop · Project feedback</title>
<style>
*{box-sizing:border-box}
:root{--ink:#172f2b;--muted:#50655f;--line:#d5dfd9;--green:#08604c;--mint:#e5f4ed;--paper:#f5f7f4}
body{margin:0;color:var(--ink);background:var(--paper);font:15px/1.5 system-ui,sans-serif;accent-color:var(--green)}
main,header>div{width:min(1100px,94%);margin:auto}
header{background:#113e35;color:white}
header>div{padding:16px 0}
.row{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:space-between}
.brand{display:flex;align-items:center;gap:9px;font-size:19px;letter-spacing:-.6px;font-weight:700}
header small{color:#c6eadb;font-weight:600}
main{padding:30px 0 48px}
h1,h2,p,pre{margin:0}
h1{font-size:clamp(28px,4vw,38px);line-height:1.15;letter-spacing:-1.2px}
h2,legend{font-size:20px;line-height:1.25;font-weight:650;letter-spacing:-.4px}
p{margin-top:6px;color:var(--muted)}
.box{border:1px solid var(--line);border-radius:12px;background:white;margin-top:16px;overflow:hidden}
.pad{padding:20px}
#stats{display:grid;grid-template-columns:repeat(4,1fr);font-variant-numeric:tabular-nums}
#stats div{padding:15px 20px;border-left:1px solid var(--line)}
#stats div:first-child{border:0}
#stats strong{display:block;font-size:29px;letter-spacing:-.9px;line-height:1.35}
small,#stats span,.muted{color:var(--muted);font-size:13px}
#stats span{display:block;font-weight:600}
#range{overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
#warning{background:#fff0d6;color:#784615;padding:12px 18px;border-radius:8px;margin-top:16px}
summary{cursor:pointer;font-weight:600;color:var(--green);padding:12px 20px}
details{border-top:1px solid var(--line)}
details .pad{padding-top:4px}
button,select{min-height:40px;font:inherit;cursor:pointer;border-radius:7px;border:1px solid #aebfb6;background:white;color:var(--ink);padding:7px 14px}
button{font-weight:600;font-size:14px}
button:hover,summary:hover,.option:hover{background:var(--paper)}
button:disabled{opacity:.48;cursor:default}
button.primary{background:var(--green);color:white;border-color:var(--green)}
button.primary:hover{background:#064b3c}
:focus-visible{outline:3px solid #cc7116;outline-offset:2px}
summary:focus-visible{outline-offset:-3px}
.scroll{overflow:auto}
table{border-collapse:collapse;font-size:14px;width:100%;margin:0 0 14px;font-variant-numeric:tabular-nums}
th,td{border-bottom:1px solid var(--line);text-align:right;padding:7px 9px;white-space:nowrap}
th:first-child{text-align:left;font-weight:500}
thead th{color:var(--muted);background:var(--paper)}
.bar{margin:26px 0 12px}
progress{height:9px;width:110px;margin-right:10px;vertical-align:middle}
nav{display:flex;align-items:center;gap:8px;padding:12px 20px;border-bottom:1px solid var(--line)}
select{min-width:0;flex:1;text-overflow:ellipsis}
.split{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(325px,1fr)}
article{overflow-wrap:anywhere}
article h2{margin:10px 0 4px}
article code{color:var(--muted);font-size:13px;user-select:all}
.tag{display:inline-block;padding:3px 9px;background:var(--mint);color:var(--green);border-radius:5px;font-weight:650;font-size:13px}
#counts{font-weight:600;font-size:14px;padding:12px 0;border-block:1px solid var(--line);margin:15px 0}
#evidence{list-style:none;padding:0;margin:12px 0 0;max-height:315px;overflow:auto}
#evidence li{border-left:3px solid #97beb1;background:var(--paper);padding:9px 12px;white-space:pre-wrap;font-size:14px;margin-bottom:6px;unicode-bidi:plaintext}
fieldset{border:0;margin:0;min-width:0;padding:0}
legend{padding:0;margin-bottom:10px;font-size:17px}
#rating{border-left:1px solid var(--line)}
label{display:flex;gap:9px;align-items:flex-start;font-size:14px;cursor:pointer;padding:5px 0}
input{flex:none;width:16px;height:16px;margin:3px 0}
.option{padding:6px 9px;border-radius:7px;border:1px solid transparent}
.option:has(:checked){background:var(--mint);border-color:#68a591}
.option small{display:block}
#rating .row{margin-top:14px}
#questions{display:grid;grid-template-columns:1fr 1fr;gap:18px}
#download{padding:10px 16px}
pre{font-size:13px;max-height:360px;overflow:auto;background:var(--paper);padding:14px}
@media(max-width:760px){
 .split,#questions{grid-template-columns:100%}
 #rating{border:0;border-top:1px solid var(--line)}
 #stats{grid-template-columns:repeat(2,1fr)}
 #stats div:nth-child(3){border-left:0}
 #stats div:nth-child(n+3){border-top:1px solid var(--line)}
 #stats div,.pad,nav{padding:14px}
 nav{flex-wrap:wrap;justify-content:space-between}
 nav select{flex-basis:100%}
 #download{width:100%}
}
</style></head>
<body><header><div class="row">
<span class="brand"><svg width="25" height="24" viewBox="0 0 25 24" aria-hidden="true"><path d="M3 3v10a8 8 0 0 0 16 0V3" fill="none" stroke="#90eabb" stroke-width="4"/><path d="M11 3v11" stroke="white" stroke-width="4"/></svg>Unslop</span>
<small>Private report · Offline</small></div></header>
<main><h1>Project feedback</h1>
<p>Check the findings against your local history. Keep this HTML file private. You can download aggregate feedback below.</p>
<noscript>Enable JavaScript to use this offline report.</noscript>
<p id="range" class="muted" hidden></p><p id="warning" hidden></p>
<div class="box"><div id="stats"></div>
<details><summary>Audit details and findings by rule</summary><div class="pad" id="audit"></div></details></div>
<div class="row bar"><h2>Review sample</h2>
<div><progress id="meter" aria-label="Cases reviewed"></progress><span class="muted" id="progress" role="status"></span></div></div>
<div id="workbench" class="box">
<nav aria-label="Review cases"><select id="case" aria-label="Choose a case" autocomplete="off"></select>
<button id="prev">← Previous</button><button id="next">Next →</button></nav>
<div class="split">
<article class="pad" aria-live="polite"><span class="tag" id="group"></span><h2 id="subject" dir="auto"></h2>
<code id="commit"></code><div id="counts"></div><p id="reason"></p><ul id="evidence" tabindex="0" aria-label="Local evidence"></ul></article>
<section class="pad" id="rating"><fieldset id="choices"><legend>How would you rate this case?</legend></fieldset>
<div class="row"><button id="clear">Clear choice</button><button class="primary" id="skip">Next unrated →</button></div></section>
</div></div>
<p id="hint" class="muted"></p>
<div class="box"><details open><summary>Optional feedback</summary><div class="pad" id="questions"></div></details></div>
<div class="box"><div class="pad"><div class="row"><h2>Share aggregate results</h2>
<button class="primary" id="download">Download feedback JSON ↓</button></div>
<p>The JSON includes audit totals and grouped responses. It omits individual cases and commit details. Check the numbers before sharing. Nothing is sent automatically.</p>
<p class="muted">Your choices last until you reload or close this page. Download a copy first.</p></div>
<details id="preview"><summary>Preview exact download</summary><div class="pad"><pre id="json" tabindex="0"></pre></div></details>
</div></main>
<script type="application/json" id="report">${data}</script>
<script>(${review.toString()})();</script></body></html>`;
}

// This function runs offline in the browser. Repository data stays in text nodes.
function review() {
  const el = (id) => document.getElementById(id);
  const add = (parent, tag, text, className) => {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    parent.append(item);
    return item;
  };
  const { summary, cases, range } = JSON.parse(el("report").textContent);
  const { current, baseline, comparison, warm } = summary;
  const num = (n) => (n == null ? "—" : n.toLocaleString("en"));
  const signed = (n) => (n > 0 ? "+" : "") + num(n);
  const stats = [
    ["Commits", "commits"],
    ["Blockers introduced", "blockers"],
    ["Open blockers", "open"],
    ["Verified moves", "verifiedMoves"],
  ];
  for (const [label, key] of stats) {
    const tile = add(el("stats"), "div");
    add(tile, "span", label);
    add(tile, "strong", num(current[key]));
    if (baseline) add(tile, "small", "Baseline " + num(baseline[key]));
  }
  if (range) {
    el("range").hidden = false;
    el("range").textContent =
      range.from +
      " – " +
      range.to +
      (range.after ? " · After " + range.after : "") +
      " · Head " +
      range.head;
  }
  const warnings = [];
  if (!current.commits) warnings.push("This range contains no commits.");
  if (current.sourceFiles === 0)
    warnings.push(
      "No JavaScript or TypeScript file changes were measured. Test and assertion counts may not cover this project's languages.",
    );
  if ([current, baseline].some((s) => s && (s.skipped || s.parseErrors || s.shallow || s.partialImports)))
    warnings.push(
      "Coverage may be incomplete. Check skipped paths, unavailable tests, parse errors and shallow history in the audit details.",
    );
  if (warnings.length) {
    el("warning").hidden = false;
    el("warning").textContent = warnings.join(" ");
  }
  const audit = el("audit");
  function table(head, rows) {
    const view = add(add(audit, "div", undefined, "scroll"), "table");
    const tr = add(add(view, "thead"), "tr");
    for (const label of head) add(tr, "th", label).scope = "col";
    const body = add(view, "tbody");
    for (const [label, ...values] of rows) {
      const row = add(body, "tr");
      add(row, "th", label).scope = "row";
      for (const value of values) add(row, "td", num(value));
    }
  }
  const runs = baseline ? [baseline, current] : [current];
  const rows = [
    ...stats,
    ["Commits introducing blockers", "blocked"],
    ["JavaScript and TypeScript file changes", "sourceFiles"],
    ["Losses without a net drop¹", "balancedLosses"],
    ["Unverified moves", "unverifiedMoves"],
    ["Eligible for review", "reviewEligible"],
    ["Contextual entries", "contextual"],
    ["Attributed commits", "attributed"],
    ["Branch credits", "branchCredits"],
    ["Commits with unmatched credits", "unmatchedCredits"],
    ["Skipped paths", "skipped"],
    ["Parse errors", "parseErrors"],
    ["Commits with unavailable importing tests", "partialImports"],
    ["Seconds", "seconds"],
    ["Peak memory (MiB)", "peakMiB"],
    ["Cache hits", "cacheHits"],
  ].map(([label, key]) => [label, ...runs.map((s) => s[key])]);
  rows.push(["Shallow history", ...runs.map((s) => (s.shallow ? "Yes" : "No"))]);
  for (const status of ["passed", "failed", "missing", "unknown"])
    rows.push(["CI validation · " + status, ...runs.map((s) => s.validation[status])]);
  table(baseline ? ["Measure", "Baseline", "Current"] : ["Measure", "Current"], rows);
  add(
    audit,
    "p",
    "¹ Commits with loss blockers where both test and assertion totals stayed level or grew. Check whether the original tests survived.",
    "muted",
  );
  if (baseline)
    add(
      audit,
      "p",
      "The baseline is an earlier checker on the same commits. Some rules and metrics may be unavailable in that version.",
      "muted",
    );
  if (
    baseline &&
    (summary.settings.profile ||
      summary.settings.ci ||
      summary.settings.github ||
      summary.settings.customMap ||
      current.outcomes)
  )
    add(
      audit,
      "p",
      "The earlier checker uses the same protection globs. Only the current run uses custom reporter and cleanup settings, identity feeds, CI data and outcomes. These options can affect comparisons.",
      "muted",
    );
  add(
    audit,
    "p",
    "Audit totals cover the whole range. Current commit records used " +
      num(current.commitJsonBytes) +
      " bytes of JSON.",
    "muted",
  );
  if (comparison)
    add(
      audit,
      "p",
      num(comparison.moreBlockers) +
        " commits gained blockers, including " +
        num(comparison.gainedBlockers) +
        " previously clear commits. " +
        num(comparison.fewerBlockers) +
        " commits lost blockers, including " +
        num(comparison.clearedBlockers) +
        " now clear.",
    );
  if (warm)
    add(
      audit,
      "p",
      "Warm run · " +
        num(warm.seconds) +
        " s · " +
        num(warm.peakMiB) +
        " MiB peak · " +
        num(warm.cacheHits) +
        " cache hits",
    );
  const kinds = [...new Set(runs.flatMap((s) => Object.keys(s.byKind)))].sort();
  if (kinds.length) {
    add(audit, "h3", "Findings by rule");
    table(
      ["Rule", ...(baseline ? ["Baseline blockers"] : []), "Blockers", "Open", "Info"],
      kinds.map((kind) => {
        const row = current.byKind[kind];
        return [
          kind,
          ...(baseline ? [baseline.byKind[kind]?.blocking ?? 0] : []),
          row?.blocking ?? 0,
          row?.open ?? 0,
          row?.info ?? 0,
        ];
      }),
    );
  }
  for (const [title, counts] of [
    ["Setup concerns", current.setupReasons],
    ["Protected blockers", current.protectedBlockers],
    ["Baseline changes", current.ratchets],
  ]) {
    const items = Object.entries(counts ?? {}).filter(([, n]) => n);
    if (items.length) table([title, "Current findings"], items);
  }
  if (current.flow) {
    const {
      debt,
      lines,
      tests,
      coChange,
      exports,
      duplication,
      survival,
      missingSources,
      unavailableFiles,
    } = current.flow;
    const skipped = current.flow.survivalStatus === "not-measured";
    add(audit, "h3", skipped ? "Weekly flow" : "Flow and rework");
    table(
      ["Measure", "Current period"],
      [
        ["Product lines added", lines.productAdded],
        ["Test lines added", lines.testAdded],
        ["Product lines added without a test change in the same package", lines.withoutTests],
        ["Debt signals introduced", debt.introduced],
        ["Debt signals removed", debt.removed],
        ["Net debt signals", debt.delta],
        ["Landings with co-change weakening", coChange.landings],
        ...(coChange.directImportLandings === undefined
          ? []
          : [
              [
                "Landings with weakening and a direct import of changed code",
                coChange.directImportLandings,
              ],
            ]),
        ["New exports with no observed relative importer", exports.noImporter],
        ["Exports with unknown usage", exports.unknown],
        ["Duplicate blocks added", duplication.added],
        ["Landings with unknown duplication", duplication.unknownLandings],
        ["Mocks per changed test file", tests.mocksPerFile],
      ],
    );
    if (skipped) add(audit, "p", "Line survival and rework not measured (--no-survival).");
    else {
      table(
        [
          "Follow-up",
          "Mature landings",
          "Measured",
          "Originated lines",
          "Retained lines",
          "Lost over half",
        ],
        survival.map((h) => [
          h.days + " days",
          h.mature,
          h.measured,
          h.originated,
          h.retained,
          h.lostMajority,
        ]),
      );
      add(
        audit,
        "p",
        "Only mature landings with readable history contribute to line survival. A later pinned head can provide follow-up for an earlier cohort.",
      );
    }
    if (missingSources || unavailableFiles)
      add(audit, "p", "Incomplete source or line history limits these measurements.");
  }
  const follow = current.outcomes;
  if (follow) {
    add(audit, "h3", "Outcomes · " + num(follow.days) + " days");
    add(
      audit,
      "p",
      num(follow.training) +
        " training commits · " +
        num(follow.heldOut) +
        " held out · " +
        num(follow.unmeasured) +
        " with unknown size",
    );
    add(
      audit,
      "p",
      "Positive lift means adding the signal to change size reduced prediction error on the held-out commits. A dash means there was insufficient evidence.",
      "muted",
    );
    table(
      ["Outcome", "Signal", "Supported", "Lift", "Size-adjusted risk ratio"],
      Object.entries(follow.outcomes).flatMap(([name, { metrics }]) =>
        Object.entries(metrics).map(([id, m]) => [name, id, m.supported, m.lift, m.sizeAdjustedRiskRatio]),
      ),
    );
  }

  const groups = {
    ranked: "Ranked",
    losses: "Largest losses",
    cleared: "Fewer blockers",
    controls: "Unblocked sample",
  };
  const choices = {
    useful: ["Useful", "The finding identifies a real concern."],
    intentional: ["Intentional", "The change is real and expected."],
    "false-positive": ["False positive", "The reported issue did not occur."],
    missed: ["Missed issue", "A real concern went unflagged."],
    clear: ["No issue", "The checker correctly left this clear."],
    uncertain: ["Uncertain", "I need more context to decide."],
  };
  const answers = cases.map(() => "unreviewed");
  const picker = el("case");
  const radios = new Map();
  let index = 0;
  function update() {
    const done = answers.filter((v) => v !== "unreviewed").length;
    el("meter").value = done;
    el("progress").textContent = num(done) + " of " + num(cases.length) + " reviewed";
    el("skip").disabled = !answers.some((v, i) => i !== index && v === "unreviewed");
    el("clear").disabled = answers[index] === "unreviewed";
    for (const [key, radio] of radios) radio.checked = answers[index] === key;
    if (cases.length) {
      const item = cases[index];
      const rating = choices[answers[index]]?.[0];
      picker.options[index].textContent =
        index +
        1 +
        ". " +
        groups[item.group] +
        (rating ? " · " + rating : "") +
        " — " +
        (item.subject || "(untitled)");
    }
    preview();
  }
  function show(i) {
    index = picker.selectedIndex = i;
    const c = cases[i];
    el("prev").disabled = i === 0;
    el("next").disabled = i === cases.length - 1;
    el("group").textContent = groups[c.group] + (c.rank == null ? "" : " · #" + c.rank);
    el("subject").textContent = c.subject || "(untitled)";
    el("commit").textContent = c.commit;
    el("counts").textContent =
      "Blockers " +
      (c.before == null ? "" : num(c.before) + " → ") +
      num(c.blockers) +
      "   ·   Tests " +
      signed(c.tests) +
      "   ·   Assertions " +
      signed(c.assertions);
    el("reason").textContent = c.reason;
    el("evidence").replaceChildren();
    el("evidence").scrollTop = 0;
    for (const detail of c.details) add(el("evidence"), "li", detail);
    update();
  }

  const questions = {
    falseAlarms: [
      "Where did you see false alarms?",
      {
        splits: "Test splits and shared setup",
        assertions: "Assertions and matcher changes",
        runner: "Test runner settings and mocks",
        config: "Configuration, aliases or baselines",
        errors: "Error handling",
        ranking: "Review order or intentional cleanup",
      },
    ],
    otherMisses: [
      "What did the checker miss elsewhere?",
      {
        testLoss: "Missing or weakened checks",
        setup: "Changed setup or fixtures",
        config: "Configuration or baseline changes",
        errors: "Discarded errors",
        attribution: "Author or agent credits",
      },
    ],
    setupPatterns: [
      "What appeared in misclassified setup files?",
      {
        calls: "Calls and constructors",
        bindings: "Mutable variables or destructuring",
        exports: "Default exports or re-exports",
        classes: "Classes or subclasses",
        helpers: "Imported helpers or nested setup",
        registration: "Hooks, spies or mocks",
      },
    ],
    priorities: [
      "Which measures would help you decide?",
      {
        rework: "How long new lines survive",
        debt: "Debt added and removed",
        coverage: "Code growth without test changes",
        unused: "Unused exports and duplicate code",
        tests: "Test and mock growth",
      },
    ],
  };
  const checks = {};
  for (const [name, [prompt, options]] of Object.entries(questions)) {
    const field = add(el("questions"), "fieldset");
    add(field, "legend", prompt);
    checks[name] = Object.entries(options).map(([value, title]) => {
      const label = add(field, "label");
      const input = add(label, "input");
      input.type = "checkbox";
      input.autocomplete = "off";
      input.onchange = preview;
      add(label, "span", title);
      return { input, value };
    });
  }
  function downloadData() {
    const byGroup = {};
    for (const group of Object.keys(groups))
      byGroup[group] = Object.fromEntries([...Object.keys(choices), "unreviewed"].map((key) => [key, 0]));
    cases.forEach((c, i) => byGroup[c.group][answers[i]]++);
    const feedback = { byGroup };
    for (const [name, options] of Object.entries(checks))
      feedback[name] = options.filter(({ input }) => input.checked).map(({ value }) => value);
    return JSON.stringify({ ...summary, feedback }, null, 2) + "\n";
  }
  function preview() {
    if (el("preview").open) el("json").textContent = downloadData();
  }
  el("preview").ontoggle = preview;
  el("download").onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([downloadData()], { type: "application/json" }));
    link.download = "unslop-feedback.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  };
  if (!cases.length) {
    el("workbench").hidden = true;
    el("meter").hidden = true;
    el("hint").textContent =
      "No cases were selected. You can still review the audit totals and add optional feedback.";
    return;
  }
  el("hint").textContent =
    "Rate each commit once. Test and assertion counts show net changes. This selected sample cannot establish an overall accuracy rate.";
  el("meter").max = cases.length;
  for (const [key, [title, note]] of Object.entries(choices)) {
    const label = add(el("choices"), "label", undefined, "option");
    const radio = add(label, "input");
    Object.assign(radio, { type: "radio", name: "verdict", value: key, autocomplete: "off" });
    radio.onchange = () => {
      answers[index] = key;
      update();
    };
    radios.set(key, radio);
    const text = add(label, "span");
    add(text, "b", title);
    add(text, "small", note);
  }
  for (const [i, item] of cases.entries())
    add(picker, "option", i + 1 + ". " + groups[item.group] + " — " + (item.subject || "(untitled)"));
  picker.onchange = () => show(picker.selectedIndex);
  el("prev").onclick = () => show(index - 1);
  el("next").onclick = () => show(index + 1);
  el("clear").onclick = () => {
    answers[index] = "unreviewed";
    update();
  };
  el("skip").onclick = () => {
    const next = answers.indexOf("unreviewed", index + 1);
    show(next < 0 ? answers.indexOf("unreviewed") : next);
  };
  show(0);
}
