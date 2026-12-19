# Compare software factories

Use the [history audit](audit.md) to see which attributed changes raised review signals and when those rates shifted. A stable factory name on the **landed change** is enough. Versions are optional. The audit runs locally and needs no access to the factory's source, prompts, internal stages or credentials.

## Run a comparison

From a built Unslop checkout, write the private report outside the audited repository.

~~~sh
node dist/src/audit-cli.js --repo /work/project --since 8w --factories --html > factories.html
node dist/src/audit-cli.js --repo /work/project --from 2026-10-01 --to 2026-11-30 \
  --factory-map /private/factories.json --compare-from 2026-11-01 --json > factories.json
~~~

The first command compares the earlier and later halves of eight weeks. The second compares October with November. The baseline ends just before `--compare-from`. A date starts at midnight UTC. Timestamps need a zone or offset. Use a point inside the window, after its start. This changes the fixed periods for counts, coverage and matched rates. The shift scans still use the whole history in the window.

Use plain text for a quick read, `--all` to include every metric and finding, or `--html` to explore the data. Supplying a map, PR export, CI records or a split enables `--factories`. Ordinary audits omit factory data.

## Attribute a landing

A pipeline can put trailers in the final paragraph of a commit message, separated from the subject or body by a blank line.

~~~text
Correct invoice rounding

Factory: billing-fixes
Factory-Version: 3.2.1
~~~

Omit the second trailer when the version is unknown. Keep the same factory ID when a model, workflow or implementation changes. For squash and merge workflows, record the identity on the resulting first-parent commit. A label on a side branch alone does not reach this audit.

The audited repository's own Git configuration must not set `trailer.<alias>.*` keys. They change which trailer keys Git matches and prints, so an audit that reads trailers stops with `unsupported-trailer-config` and exit 2. The audit sets the trailer separator and the comment character itself, so `trailer.separators`, `core.commentChar` and `core.commentString` settings have no effect.

For a closed-source vendor, a shared account or a squash that removes trailers, export the landing SHA with the known identity from CI or your review system. Pass the resulting file explicitly. This example uses a fictitious SHA and address.

~~~json
{
  "commits": [
    {
      "commit": "d32271b92a2be95e8601b3533b4eb5f635d7da32",
      "factory": "billing-fixes",
      "task": "bugfix"
    }
  ],
  "authors": [
    {
      "email": "editor@example.invalid",
      "factory": "documentation",
      "version": "r7"
    }
  ]
}
~~~

Both arrays are optional. Each entry requires `factory` and its lookup key. Optional `task` is a recurring class of work such as `bugfix` or `feature`. A unique task ID per commit would leave no matching groups for comparison. Use the full 40-character lowercase SHA. Factory and task names accept 1–96 ASCII letters, digits, dots, underscores and hyphens, with an alphanumeric first character. Object prototype names are reserved. Versions also allow `+`. Invalid maps, extra fields or duplicate keys in either list fail with exit 2.

| Source in the report | How Unslop assigns it |
| --- | --- |
| `record` | An explicit landing SHA wins, including an omitted version. |
| `ci` | A CI record for the exact final SHA wins over trailers and PR hints. |
| `trailer` | A valid Git trailer supplies a self-reported factory and optional version. |
| `github-author`, `github-label`, `github-author-label` | Caller rules identify a group using the matched PR's author, a label or both. |
| `author` | An explicit, case-insensitive Git author email mapping supplies the fallback inference. It applies throughout the selected history. |
| `conflict` | Invalid or contradictory claims without a direct record stay unassigned. |
| `unknown` | No identity was available. The audit never guesses from names, coding style or commit subjects. |

A direct record that contradicts another claim is marked `disputed` and still counts. Claims about a publisher and a generating factory can both be true. Unslop compares contradictory identities at the same scope and never fills an omitted version from a weaker source. A malformed trailer or an ambiguous PR rule match without a direct record prevents fallback to an author guess.

## Bring GitHub and CI data

The audit reads local JSON from the caller. It does not contact GitHub, execute project code or authenticate the supplied records. Keep them outside the agent's editable checkout. Use one repository per export and snapshot the inputs, especially mutable labels. Do not map a personal account or a subject area label to a coding factory without independent evidence.

For example, export merged PRs, and check coverage before running the content audit. Ensure the export covers the entire period. Split large queries into non-overlapping ranges if needed and combine the arrays without duplicate PRs.

~~~sh
gh pr list --repo OWNER/REPO --state merged --base main --limit 1000 \
  --json number,author,labels,mergedAt,mergeCommit > /private/prs.json
node dist/src/audit-cli.js --repo /work/project --since 3w --attribution-only \
  --factory-map /private/rules.json --github-prs /private/prs.json --json > coverage.json
node dist/src/audit-cli.js --repo /work/project --since 3w --html \
  --factory-map /private/rules.json --github-prs /private/prs.json \
  --ci-records /private/landings.json > comparison.html
~~~

An example `rules.json` uses distinct accounts for a shared publisher and a dedicated workflow.

~~~json
{
  "github": {
    "rules": [
      { "author": "shared-bot", "factory": "team-submissions", "scope": "publisher" },
      { "author": "locales-bot", "label": "web", "factory": "web-locales", "task": "translation" }
    ]
  },
  "markers": ["Publication-Id"]
}
~~~

Each rule requires an author, a label, or both. Both fields in one rule must match. Matching is case-insensitive and exact. All matching rules must agree on the full assignment, including task and version. Rule order cannot resolve a conflict. Author-only matches default to `publisher`, label matches to `workflow`. Other records default to `factory`. Use distinct IDs for each scope. Reusing an ID across scopes in one window is an error.

An example PR array has the same fields as the export. A null author cannot match an author rule. An unmatched PR can still count toward PR coverage. The join uses the full `mergeCommit.oid` and never a subject, PR number in a title or a nearby timestamp.

~~~json
[
  {
    "number": 42,
    "mergedAt": "2026-11-01T19:00:00Z",
    "mergeCommit": { "oid": "d32271b92a2be95e8601b3533b4eb5f635d7da32" },
    "author": { "login": "locales-bot" },
    "labels": [{ "name": "web" }]
  }
]
~~~

An example `landings.json` identifies the process that produced the landed output. Do not substitute a branch tip or a test merge. Export a single final record per SHA.

~~~json
[
  {
    "commit": "d32271b92a2be95e8601b3533b4eb5f635d7da32",
    "factory": "translation-engine",
    "task": "translation"
  }
]
~~~

Either feed can be embedded instead, under `github.pullRequests` or top-level `ci` in the map. Supply each feed once. Duplicate PR numbers, duplicate SHA keys in one feed and malformed inputs fail with exit 2. Lookup emails, PR bodies, raw label lists and marker values are omitted from reports. PR numbers, author names, subjects, paths and group names can still be sensitive.

## Monitor coverage

`--attribution-only` reads Git history without scanning file contents. It produces text or JSON with `attributionOnly: true`, per-landing assignments and the same `monitor` fields as the full audit. It cannot run a gate. Use a full audit to see evidence findings.

The overall monitor uses every first-parent landing, including empty, partial and unknown commits. Each group's monitor uses its own assigned landings. Both show counts for the fixed periods, up to eight timeline bins and a separate shift scan. Counts overlap. An empty period has no rate. A matched PR may still have no known publisher or factory.

To detect missing metadata, list up to 16 Git trailer names in `markers`. Use unique case-insensitive names of up to 64 ASCII letters, digits or hyphens, starting with a letter. Marker tracking reads only keys from Git's final trailer block. A repeated marker counts once. Presence is independent of identity. For example, monitor `Factory` and `Factory-Version` within a group identified by CI, so losing a trailer does not remove the group itself.

Coverage uses the sustained shift test below with one population per monitor and no work-mix adjustment. A change can reflect missing exports, a new publishing route or changing volume. Investigate these warnings before interpreting the quality comparison.

## Read the comparison

1. **Check coverage.** Only attributed landings with a content change and no skipped files enter the rates. Clean changes count. Empty or mode-only changes, partial scans, conflicts and unknowns remain inspectable. Coverage counts overlap. Check the eligible share in each period before interpreting a trend.
2. **Compare like work.** The table shows raw counts and rates by factory. Toggle versions to see unversioned work separately. Each commit contributes at most once per metric, even if it lost many assertions. A later resolution leaves the original observation intact. A missing sample has no rate.
3. **Inspect the timeline.** Select a signal and a factory. Each of up to eight UTC intervals shows the share of eligible commits with that signal, across versions. Select an interval or a table rate to open its underlying sample. The history filters narrow the list below. The comparison stays fixed to the full audit window.
4. **Investigate shifts.** A date marks a candidate boundary between earlier and later work. Check the affected commits, the task mix and any changes to labeling, tests or review practices. An unreported upgrade is one possible explanation. The audit cannot identify an internal change or prove it caused a shift.

The eleven original measures cover any blocker, test or assertion weakening, test deletion, disabled or focused tests, removed assertions, wider matchers, suppressions, protected changes, runner changes or interference, per-file growth over 100 lines, and new dependencies. Weakening includes literal assertions. Measures overlap.

Eight additional measures distinguish growth in tests and other files, new conditional tests or suites, guards on existing or ambiguous tests, platform references in conditions, unconditional skips or focus or expected failures, and narrower counts of weakening and all blockers. A landing can enter multiple categories.

The narrower counts exclude a conditional finding only when syntax identifies a unique new test or suite without evidence of a move. A guard on a known test, an ambiguous match, a suite with opaque registration or an unconditional skip remains a review signal. A new guard cannot hide another blocking change. A platform reference alone is no exemption. Static analysis cannot establish how often a condition runs or whether a test is useful. Original findings and exit codes stay intact.

For the fixed split, `adjustment` compares both periods using the same weights for shared types of work. It requires five eligible commits per shared group per period, at least 30 comparable landings and 70% coverage on each side. The matched rates and delta are null if the comparison fails. Raw rates use all eligible landings. The difference between the two estimates can reflect both work mix and the exclusion of unmatched work. The fixed comparison is descriptive and does not test persistence.

The audit sees only first-parent landings. It cannot measure discarded attempts, merge success, labor cost or escaped defects from these data alone. Comparisons across factories are descriptive. A factory handling difficult migrations may legitimately produce more signals than one editing documentation.

## How the shift scan works

The scan uses each factory's entire eligible history in the selected window, across known and unknown versions. It checks all metrics independently of the table's selected metric and dates. It reports at most one sustained shift per metric and factory.

- Order landings by Git committer time. Try distinct time boundaries nearest the nine deciles of landing count. Never divide landings with identical timestamps. Require at least 30 observations on each side and a split of the later sample into two chronological parts, each holding at least a third of that sample.
- Group by attribution source, supplied task class, repository area, file types and number of changed paths (1, 2–5 or 6+). Area uses the top folder, the package under `packages`, `apps` or `services`, or a shared category for root or multiple areas. File types distinguish JS/TS source, tests, documentation and other files. These are coarse controls for work mix. They cannot measure task difficulty.
- Keep groups with at least five landings on each side and two in each later part. Require 30 comparable landings per side, at least ten per later part and 70% coverage of the earlier sample and each later part. Use the same group weights throughout, proportional to the smaller count in each matched group.
- Require an absolute change of at least five percentage points and more than the uncertainty bound below. Choose the strongest change relative to its bound. Both later parts must independently retain the direction, at least five points and at least half the overall change relative to the earlier rate.

For group weights `w` summing to one and earlier and later counts `a` and `b`, the weighted two-sided Hoeffding bound is `sqrt(0.5 × ln(2 × tests / 0.05) × sum(w² × (1/a + 1/b)))`. The test count multiplies factories, metrics and candidate dates for this factory. This conservative adjustment assumes independent observations and unchanged expected rates within comparable groups. Correlated commits, selective attribution and repeated audits can undermine that assumption. Small shifts can go undetected.

| Scan status | Meaning |
| --- | --- |
| `insufficient` | Too few eligible landings or distinct times to form the required samples. |
| `incomparable` | Candidate dates exist but too little comparable work remains. |
| `no-shift` | The scan ran and found no shift meeting both the size and persistence checks. |
| `shift` | One or more signals met the checks. Investigate the direction and candidate date. |

## Reproduce a result

Pin `--head`, both time bounds, the comparison split, the map, exported PR and CI feeds and every `--protect` pattern. Both periods are rescanned under the same checker. The `ruleset` digest covers the built detector and comparison modules, runtime versions and protection rules. Keep the inputs separately. If the map or checker changes, rerun the entire period before comparing results.

JSON adds `factory` on each commit and `work` on fully scanned content changes. The top-level `factories` section contains coverage, period counts, the metric catalog and groups with versions, timeline and drift results. Divide each metric count by `eligible` only when positive. Shift rates, differences, uncertainty bounds and overlap are fractions. The displayed percentages multiply them by 100.

Shifts never change a CLI exit status, approve a merge or grant autonomy. The existing `--fail-on-open` flag still depends solely on outstanding blocking findings.
