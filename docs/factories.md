# Compare software factories

Use the [history audit](audit.md) to see which attributed changes raised review signals and when those rates shifted. A stable factory name on the **landed change** is enough. Versions are optional. The audit runs locally and needs no access to the factory's source, prompts, internal stages or credentials.

## Run a comparison

From a built Unslop checkout, write the private report outside the audited repository.

~~~sh
node dist/src/audit-cli.js --repo /work/project --since 8w --factories --html > factories.html
node dist/src/audit-cli.js --repo /work/project --from 2026-10-01 --to 2026-11-30 \
  --factory-map /private/factories.json --compare-from 2026-11-01 --json > factories.json
~~~

The first command compares the earlier and later halves of eight weeks. The second compares October with November. The baseline ends just before `--compare-from`. A date starts at midnight UTC. Timestamps need a zone or offset. Use a point inside the window, after its start. Changing this split affects the raw comparison only.

Use plain text for a quick read, `--all` to include every metric and finding, or `--html` to explore the data. Supplying `--factory-map` or `--compare-from` enables `--factories`. Without these options, the ordinary audit omits factory data.

## Attribute a landing

A pipeline can put trailers in the final paragraph of a commit message, separated from the subject or body by a blank line.

~~~text
Correct invoice rounding

Factory: billing-fixes
Factory-Version: 3.2.1
~~~

Omit the second trailer when the version is unknown. Keep the same factory ID when a model, workflow or implementation changes. For squash and merge workflows, record the identity on the resulting first-parent commit. A label on a side branch alone does not reach this audit.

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
| `record` | An explicit commit mapping takes precedence. The entire mapping wins, including an omitted version. A conflicting or malformed trailer marks the result `disputed`. The record still counts. |
| `trailer` | A valid Git trailer block supplies a self-reported factory and optional version. |
| `author` | If neither is present, an explicit, case-insensitive author email mapping supplies an inference. It applies throughout the selected history. |
| `conflict` | Invalid, contradictory or orphaned factory trailers without a commit record leave the landing unassigned. |
| `unknown` | No identity was available. The audit never guesses from names, coding style or commit subjects. |

A private mapping is only as trustworthy as its producer. Keep it separate from the agent's editable checkout. Unslop does not authenticate identities or fetch PR labels. Leave mixed work unassigned when a single factory would be misleading. The report omits lookup emails and message bodies, but subjects, author names, paths and factory labels can still be sensitive.

## Read the comparison

1. **Check coverage.** Only attributed landings with a content change and no skipped files enter the rates. Clean changes count. Empty or mode-only changes, partial scans, conflicts and unknowns remain inspectable. Coverage counts overlap. Check the eligible share in each period before interpreting a trend.
2. **Compare like work.** The table shows raw counts and rates by factory. Toggle versions to see unversioned work separately. Each commit contributes at most once per metric, even if it lost many assertions. A later resolution leaves the original observation intact. A missing sample has no rate.
3. **Inspect the timeline.** Select a signal and a factory. Each of up to eight UTC intervals shows the share of eligible commits with that signal, across versions. Select an interval or a table rate to open its underlying sample. The history filters narrow the list below. The comparison stays fixed to the full audit window.
4. **Investigate shifts.** A date marks a candidate boundary between earlier and later work. Check the affected commits, the task mix and any changes to labeling, tests or review practices. An unreported upgrade is one possible explanation. The audit cannot identify an internal change or prove it caused a shift.

The eleven measures cover any blocker, test or assertion weakening, test deletion, disabled or focused tests, removed assertions, wider matchers, suppressions, protected changes, runner changes or interference, per-file growth over 100 lines, and new dependencies. Weakening includes literal assertions. Measures overlap. A single new suppression can move both its own rate and the overall blocking rate. An increase in growth or protected changes may reflect intended work. The rates measure review signals. Confirm defects separately.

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

Pin `--head`, both time bounds, the comparison split, the map and every `--protect` pattern. Both periods are rescanned under the same checker. The `ruleset` digest covers the built detector and comparison modules, runtime versions and protection rules. Keep the caller map separately. If the map or checker changes, rerun the entire period before comparing results.

JSON adds `factory` on each commit and `work` on fully scanned content changes. The top-level `factories` section contains coverage, period counts, the metric catalog and groups with versions, timeline and drift results. Divide each metric count by `eligible` only when positive. Shift rates, differences, uncertainty bounds and overlap are fractions. The displayed percentages multiply them by 100.

Shifts never change a CLI exit status, approve a merge or grant autonomy. The existing `--fail-on-open` flag still depends solely on outstanding blocking findings.
