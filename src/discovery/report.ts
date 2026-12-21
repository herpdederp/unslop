import type { verifyModules } from "./verify.js";
import type { Notes } from "./assist.js";
import type { Finding, Loc, Receipt } from "./model.js";

const clean = (s: string) =>
  s.replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, " ").slice(0, 600);
const where = (p: Loc) => p.path + ":" + p.line + " · " + p.name;
const format = (n: number) => n.toLocaleString("en-US");
const primary = (finding: Finding) => finding.priority >= 80;
function coverageSummary(r: Receipt) {
  const c = r.runtime.coverage;
  if (!c) return [];
  const modes = Object.entries(c.modes)
    .map(([key, n]) => format(n) + " " + key)
    .join(" · ");
  const blockers = Object.entries(c.blockers)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([reason, n]) => format(n) + " " + reason);
  const rows = [
    format(r.runtime.eligible) +
      " eligible · " +
      format(r.runtime.selected) +
      " selected" +
      (modes ? " · " + modes : ""),
    ...(blockers.length ? ["Overlapping input and dependency diagnostics · " + blockers.join(" · ")] : []),
  ];
  if (!r.settings.execute) return rows;
  const ratio = (x: number, y: number) =>
    format(x) + " / " + format(y) + (y ? " (" + ((100 * x) / y).toFixed(1) + "%)" : "");
  return [
    ...rows,
    format(c.attempted) +
      " attempted · " +
      format(c.executed) +
      " repeatable · " +
      format(c.supported) +
      " inspectable · " +
      format(c.completed) +
      " with an ordinary return",
    ratio(c.lines.hit, c.lines.total) +
      " statement lines · " +
      ratio(c.branches.hit, c.branches.total) +
      " branch outcomes in named functions · " +
      format(c.traceMisses) +
      " unavailable traces",
    format(c.guided.tried) +
      " mutations tried · " +
      format(c.guided.retained) +
      " retained · " +
      format(c.lines.gained) +
      " additional lines · " +
      format(c.branches.gained) +
      " additional outcomes",
    ...(r.runtime.repeated
      ? [
          (
            (r.findings.filter((f) => f.evidence === "repeated").length * 1000) /
            r.runtime.repeated
          ).toFixed(2) + " repeated leads per 1,000 repeated scenarios",
        ]
      : []),
  ];
}
function coverageTable(r: Receipt) {
  const c = r.runtime.coverage;
  if (!c) return "";
  return `<h2>Execution coverage</h2>${coverageSummary(r)
    .map((line) => "<p>" + escape(line) + "</p>")
    .join("")}
 <p>Line and branch totals cover instrumentable sites in top-level named functions, including unselected ones. Only direct target calls count. A throw can be repeatable without producing a normal return.</p>
 <details><summary>Individual targets · ${format(c.targets.length)}</summary><div class="scroll"><table><thead><tr><th>Function</th><th>Mode</th><th>Inputs</th><th>Outcome</th><th>Lines</th><th>Branches</th><th>Mutations</th></tr></thead><tbody>
 ${c.targets.map((x) => "<tr><td>" + escape(where(x.subject)) + "</td><td>" + x.mode + "</td><td>" + x.inputs + "</td><td>" + (x.completed ? "returned" : x.supported ? "throw / non-finite" : x.executed ? "unsupported" : x.attempted ? "incomplete" : "not attempted") + "</td><td>" + (x.measured ? x.hitLines.length + "/" + x.lines : "—") + "</td><td>" + (x.measured ? x.hitBranches.length + "/" + x.branches : "—") + "</td><td>" + x.guided + "</td></tr>").join("")}
 </tbody></table></div></details>`;
}
function headline(f: Finding) {
  const witness = f.witness;
  if (!witness || typeof witness !== "object" || Array.isArray(witness)) return "";
  const observations = witness.observations;
  if (
    f.rule === "implementations-disagree" &&
    observations &&
    typeof observations === "object" &&
    !Array.isArray(observations)
  ) {
    const value = (v: unknown) => {
      if (!v || typeof v !== "object" || !("kind" in v)) return "?";
      if ("undefinedPaths" in v) return JSON.stringify(v);
      return v.kind === "return" && "value" in v ? JSON.stringify(v.value) : String(v.kind);
    };
    const sample =
      JSON.stringify(observations.input) +
      " → " +
      value(observations.left) +
      " vs " +
      value(observations.right);
    if (sample.length <= 140) return sample;
  }
  if ("lines" in witness && Array.isArray(witness.lines)) return "Lines " + witness.lines.join(", ");
  return "";
}
export function summary(r: Receipt, top: number, notes?: Notes) {
  const { scope: s, runtime: t } = r;
  return [
    "Unslop discovery · " + r.settings.head,
    [
      format(s.files) + " source files",
      format(t.functions) + " named functions",
      format(t.selected) + " selected",
      format(t.repeated) + " scenarios repeated",
      "0 model calls during discovery",
    ].join(" / "),
    ...coverageSummary(r),
    ...r.stats.map(
      (x) =>
        x.engine.padEnd(14) +
        x.status.padEnd(10) +
        [
          x.subjects + " subjects",
          x.checks + " checks",
          x.skipped + " skipped",
          x.findings + " leads",
        ].join(" · "),
    ),
    [
      s.omitted.length + " omitted",
      s.parseErrors.length + " parse errors",
      t.incomplete.length + " incomplete jobs",
      t.unstable + " unstable",
    ].join(" · "),
    ...(s.examples
      ? [
          format(s.examples.inputs) +
            " literal inputs from " +
            format(s.examples.files) +
            " test files · " +
            format(s.examples.assertions) +
            " with expectations",
        ]
      : []),
    format(r.findings.filter(primary).length) +
      " prioritized among " +
      format(r.findings.length) +
      " review leads. Verify assumptions.",
    ...r.findings
      .slice(0, top)
      .flatMap((f) => [
        "  " +
          f.id.slice(0, 12) +
          (primary(f) ? "  priority  " : "  explore   ") +
          f.engine +
          " / " +
          clean(f.rule) +
          (f.basis ? " (" + f.basis + ")" : "") +
          " · " +
          clean(where(f.subject)),
        "    " + clean(f.title),
        ...(headline(f) ? ["    " + clean(headline(f))] : []),
      ]),
    ...(notes
      ? [
          "Separate LLM " + notes.mode + " · " + clean(notes.model) + " · " + notes.notes.length + " notes",
          ...notes.notes.flatMap((n) => [
            "  " + n.id.slice(0, 12) + "  " + n.assessment + "  " + clean(n.explanation),
            "    " + clean(n.nextCheck),
          ]),
        ]
      : []),
    "Report " + r.fingerprint,
  ].join("\n");
}
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const json = (v: unknown) => escape(JSON.stringify(v, null, 2));
export function html(r: Receipt, notes?: Notes, checks?: ReturnType<typeof verifyModules>) {
  const { runtime: t, scope: s, settings: c } = r;
  const count = r.findings.filter(primary).length;
  const cards = r.findings
    .map((f, i) => {
      const note = notes?.notes.find((n) => n.id === f.id);
      const verified = checks?.checks.find((c) => c.test.id === f.id);
      const check = verified
        ? "<details><summary>Full modules · " +
          (verified.verdict === "inconclusive"
            ? "inconclusive"
            : verified.test.kind === "expectation"
              ? "literal expectation disagreement reproduced twice"
              : verified.test.kind === "pair"
                ? "disagreement reproduced twice"
                : "missing context reproduced twice") +
          "</summary><p>Two control assertions must pass. Only the proposed common rule may fail. The generated test records what was checked.</p><pre>" +
          json(verified.observation) +
          "</pre><pre>" +
          escape(verified.test.source) +
          "</pre></details>"
        : "";
      const extra = note
        ? `<aside><b>LLM ${notes!.mode} · ${escape(notes!.model)} · ${note.assessment}</b><p>${escape(note.explanation)}</p><p>Next check — ${escape(note.nextCheck)}</p></aside>`
        : "";
      return `<article id="f-${f.id}" class="${f.engine} ${primary(f) ? "primary" : "exploratory"}${note ? " annotated" : ""}">
    <header><b>${i + 1} &nbsp; ${f.engine}</b><span>${f.evidence === "pattern" ? "Source pattern" : "Repeated example"} &nbsp; · &nbsp; ${escape(f.rule)}${f.basis ? " · " + escape(f.basis) : ""} · ${f.priority}</span><a href="#f-${f.id}">${f.id.slice(0, 12)}</a></header>
    <h3>${escape(f.title)}</h3>
    <code>${escape(where(f.subject))}</code>${f.engine === "differential" && f.related[0] ? "<code>" + escape(where(f.related[0])) + "</code>" : ""}${headline(f) ? "<pre>" + escape(headline(f)) + "</pre>" : ""}
    <p>${escape(f.assumption)}</p>
    <details><summary>Inspect evidence</summary>
    ${f.related.map((loc) => "<code>" + escape(where(loc)) + "</code>").join("")}
    <pre>${json(f.witness)}</pre></details>${check}${extra}</article>`;
    })
    .join("\n");
  const active = r.stats.filter((x) => x.findings);
  const filter = active
    .map((x) => "#" + x.engine + ":checked~section article:not(." + x.engine + "){display:none}")
    .join("");
  const choice = (id: string, label: string) =>
    `<input id="${id}" type="radio" name="view" ${id === (notes ? "annotations" : count ? "primary" : "all") ? "checked" : ""}><label for="${id}">${label}</label>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
 <title>Unslop discovery · ${c.head.slice(0, 12)}</title><style>
 *{box-sizing:border-box}body{margin:0;background:#f5f6f2;color:#192d2f;font:16px/1.55 system-ui,sans-serif}main{margin:auto;max-width:1050px;padding:36px clamp(16px,4vw,50px)}
 h1,h2,h3{letter-spacing:-.035em;line-height:1.18;margin:16px 0 10px}h1{font-size:clamp(34px,5vw,56px)}h2{margin-top:36px}h3{font-size:22px}
 p{margin:10px 0}a,b,summary{color:#006b5d}a{margin-left:auto}small,header{font-size:13px;color:#506562}
 code,pre{font:14px/1.6 ui-monospace,Consolas,monospace;display:block;overflow-wrap:anywhere}pre{padding:18px;color:#e0eee9;background:#142b2f;white-space:pre-wrap;border-radius:8px;max-height:560px;overflow:auto}
 header{display:flex;flex-wrap:wrap;align-items:center;gap:6px 16px}header b{letter-spacing:.05em;text-transform:uppercase}article{background:white;padding:24px;margin:16px 0;border:1px solid #d9dfdb;border-radius:12px;overflow-wrap:anywhere}article:target{outline:2px solid #008671}
 details{margin:12px 0}summary{cursor:pointer;font-weight:600}details[open] summary{margin-bottom:12px}
 .scroll{overflow:auto;margin:18px 0}table{border-collapse:collapse;width:100%;background:white;white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums}th,td{padding:8px 14px;border-bottom:1px solid #dae2de}td:first-child,th:first-child{text-align:left}th{background:#1b3839;color:white;font-size:13px}
 label{display:inline-block;border:1px solid #b0c7c1;padding:6px 12px;margin:4px 6px 4px 0;border-radius:20px;cursor:pointer;font-size:14px}
 input{opacity:0;position:absolute}input:checked+label{background:#095e52;color:white}input:focus-visible+label{outline:3px solid #dc802d}
 aside{background:#f9f1df;border-left:4px solid #d08429;padding:12px 16px;margin-top:16px}aside b{color:#774408}#hide:checked~section aside{display:none}
 #annotations:checked~section article:not(.annotated):not(:target){display:none} #primary:checked~section article:not(.primary):not(:target){display:none} ${filter}
 </style><main><header><b>Unslop / Discovery</b><span>${c.execute ? "Executed" : "Static + plan"} · 0 model calls during discovery</span></header>
 <h1>${count ? format(count) + " prioritized · " : ""}${format(r.findings.length)} review leads</h1>
 <code>${c.head} · ${escape(c.scope.join(", ") || "All source")}</code>
 <p>${format(s.files)} source files · ${format(t.functions)} named functions · ${format(t.selected)} selected for examples · ${format(t.repeated)} scenarios repeated</p>
 <div class="scroll"><table><thead><tr><th>Engine</th><th>Status</th><th>Subjects</th><th>Checks</th><th>Skipped</th><th>Leads</th></tr></thead><tbody>
 ${r.stats.map((x) => `<tr><td>${x.engine}</td><td>${x.status}</td><td>${format(x.subjects)}</td><td>${format(x.checks)}</td><td>${format(x.skipped)}</td><td><b>${format(x.findings)}</b></td></tr>`).join("")}
 </tbody></table></div>
 ${coverageTable(r)}
 <details><summary>Coverage and settings · ${s.omitted.length} omitted · ${s.parseErrors.length} parse errors · ${t.incomplete.length} incomplete jobs</summary><pre>${json({ settings: c, environment: r.environment, scope: s, runtime: { ...t, coverage: t.coverage ? { ...t.coverage, targets: undefined } : undefined }, fingerprint: r.fingerprint, modelNotes: notes?.fingerprint })}</pre></details>
 <h2>Evidence</h2><p>Each lead depends on an assumption. Repeated examples come from extracted functions. Verify the intended behavior in the full application.</p>
 ${notes ? choice("annotations", "Annotated " + notes.notes.length) : ""}${count ? choice("primary", "Prioritized " + count) : ""}${choice("all", "All " + r.findings.length)}${active.map((x) => choice(x.engine, x.engine + " " + x.findings)).join("")}
 ${notes ? '<input type="checkbox" id="hide"><label for="hide">Hide LLM notes</label>' : ""}
 <section>${cards}</section></main></html>`;
}
