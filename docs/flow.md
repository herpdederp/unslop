# Weekly flow and line survival

Use `unslop audit --flow` to investigate two questions. Which changes left more checks, code and debt at the end of each week? How much of the product code can Git still trace to the same landing a week or a month later?

These measurements are for review. They never change the evidence rules, ranking or exit code. A deliberate rollback, a useful simplification and a defect fix can all remove lines. A high survival rate can also describe unused code.

## Choose a cohort and an observation head

Choose a trusted local Git repository. Use an older week and a later head so Git can observe follow-up. Replace the dates with a range in your history. Output goes to stdout and progress goes to stderr.

~~~sh
unslop audit --repo /work/project --head main --from 2025-04-07 --to 2025-04-13 --flow --summary > totals.json
unslop audit --repo /work/project --head main --since 8w --flow --no-survival --summary > changes.json
unslop audit --repo /work/project --head main --since 8w --flow --html > weekly.html
unslop audit --repo /work/project --head main --since 8w --flow --json --cache /private/history-cache > landings.json
~~~

From a built checkout use `node dist/src/audit-cli.js` in place of `unslop audit`. Save the exact head and date range for a repeatable run. The last selected landing can precede the observation head. The audit uses the head's committer time to decide which follow-up horizons have elapsed. With `--after BASE --head TIP`, the tip ends both the cohort and follow-up. The newest landings will be immature.

- The text report shows totals and the number of mature observations measured at each horizon.
- Add `--no-survival` to `--flow` to skip follow-up history and Git blame. This keeps change, debt, test, export, duplication and baseline measurements. JSON sets `flow.survivalStatus` to `not-measured`, leaves the survival and rework tables empty and uses null for unavailable history measurements. The default `--flow` run still measures survival. Compact output alone does not skip that work.
- In the HTML report expand **Weekly flow and line survival**. Pick a factory and a view. Weeks begin on Monday UTC. A dash means no rate was measurable.
- `--summary` writes compact JSON with `flow.overall`, `flow.weekly`, `flow.rework` and `flow.coverage`. Each week includes a `factories` array. `--json` adds a `flow.landings` array. Join it to the main audit by commit ID. Each landing includes `survival.share` by horizon and a `removals` list with the original path and, where available, the parent line number.
- `--flow` enables [factory attribution](factories.md). Supply the same private map, PR export or known-agent options you use in a regular audit. A null factory groups unassigned landings. Inspect attribution coverage and conflicts before comparing groups.
- With [weekly review](weekly-review.md), flow covers the current selection. Excluded paths are outside the measured area. An excluded commit can still change what exists in a later snapshot. The full raw evidence summary keeps its original scope.

## Read the measurements

| Field | Interpretation |
| --- | --- |
| `lines` | Git additions and deletions in product and test files. An exact file move within a class contributes no lines. An edited rename can count as a deletion and an addition. `withoutTests` counts product additions in areas without a changed test file in that landing. |
| `debt` | Additions minus removals across casts, explicit any, non-null assertions, suppressions, silent catches, dependencies and tests without assertions. A negative delta means more signals were removed than introduced. `perThousandAdded` divides the signed delta by product additions and multiplies by 1,000. |
| `byKind` | Each rule's introductions and their end-of-audit status. A reverse comparison counts removals even for debt that predates the window. It also tracks mocks and exports separately. A null removal or delta means the rule lacks a symmetric comparison. |
| `coChange` | A landing counts once when a blocking test weakening outside the contextual category and a product change share an area. The denominator is all selected landings in the group. `directImportLandings` separately counts landings where a weakened test file directly imports a changed production source. Such imports can cross package boundaries. |
| `ratchets` | Recognized protected baselines tightened, loosened, unchanged or newly added. Configure additional protected paths with your profile. |
| `tests` | Assertions per test and mock calls per file in the resulting versions of changed test files. Repeated edits of the same file contribute one observation per landing. `lines.testToProduct` compares added test lines with added product lines. |
| `exports` | For each new product export, the status at the last selected snapshot of its UTC week. A named or default relative import or named re-export is positive evidence. A missing name at that path counts as removed. A namespace, wildcard, ambiguous edge or missing source can leave usage unknown. |
| `duplication` | Extra occurrences of product function bodies with at least three statements. The comparison normalizes bound local and parameter names and preserves literals and property names. It looks at the change in copy count across the landing, so relocating a whole body alone adds no copy. |

For example, suppose the first landing removes two old casts and introduces one suppression. The second removes that suppression. The period has one introduction, one resolution, three removals and a signed delta of −2. The same suppression contributed to both resolution and removal. Subtracting both from introductions would double count it.

Areas follow the [nearest package manifest](weekly-review.md) at each revision, with a path-based fallback. Co-change and test presence say nothing about which lines a test executes. Export usage is a static local signal. Consumers outside the repository, package aliases, generated code and dynamic resolution can be invisible. Treat missing importers and similar function bodies as leads for inspection.

## Trace originated product lines

For each selected landing, the audit follows the local first-parent chain through the last needed observation. It reads changed product files with the same Git blame options at origin and follow-up, including `--first-parent -w -M -C`. It tracks unique nonblank lines by original commit, original path and line number. A merge receives its side-branch additions once. A move between product files can preserve a line's identity. Multiple surviving copies count once. Git's own similarity thresholds still apply, especially for short moves.

Each horizon uses the last state at or before 7, 14 or 30 elapsed days after the landing, including edits exactly at the deadline. Idle days preserve the previous state. A missing or immature observation stays null. Subject prefixes such as `style`, `format`, `lint`, `prettier` and `chore(lint)` put a landing in the separate formatting count. Those commits can still affect later snapshots. Whitespace is ignored in blame.

The weekly survival share divides total retained lines by total originated lines from the same measured landings. Check `mature`, `measured` and `adding` before comparing. `lostMajority` counts landings that lost strictly more than half their originated lines. Zero originated lines supply no denominator.

`flow.rework` compares that majority-loss outcome with earlier signals, including blocking findings, weakening, co-change and untested growth. It uses the [size baseline](outcomes.md), excludes partial observations and leaves a full follow-up interval before the time split. Sparse samples can leave estimates null. Associations alone cannot establish a cause.

## Cost, coverage and privacy

The first run indexes the source tree at the parent of the first landing, then updates changed paths. The reverse evidence check and Git blame calls can dominate runtime. A [private external cache](audit.md#repeat-a-large-audit) can reuse source features, removal counts and line ranges. The cache can contain filenames, imports, exported names, evidence details and derived identifiers. Keep it in a trusted directory outside the repository.

Check `partial`, the audit's shallow boundary, `coverage.gaps`, `peakMissingSources`, `unavailable` and `clockReversals`. Skipped, missing or unparseable files can limit measurements. A missing product source makes duplication uncertain and an unreadable follow-up can prevent a survival measurement. Reversed committer times complicate the first-parent timeline. Use a complete local history for comparisons.

Both the full and compact audit outputs can contain identifying information, including dates, commit IDs and factory labels. For a shareable aggregate use the [feedback kit](feedback.md) and inspect its JSON before sending it.
