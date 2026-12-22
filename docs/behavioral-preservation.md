# Detecting lost protection when tests change names

A test can still catch a fault after someone changes its title, inputs or setup. Can Unslop distinguish that edit from a similar edit that lets the fault through?

This benchmark complements the [paired weakening study](paired-weakening.md). It uses a new sample and adds a second version of each edit in which only the test name changes. The earlier study stays separate.

## How a test passes

**A false positive and a false negative each count as one failed edit.** The benchmark scores the detector's decision once per edit, even when the detector issues several findings.

| Verified outcome | Detector clears the edit | Detector blocks the edit |
| --- | --- | --- |
| Test still catches the fault | Pass | Fail (false positive) |
| Test misses the fault | Fail (false negative) | Pass |

A pair passes only when both edits pass under the same title. If both decisions are wrong, that counts as two failed edits and one failed pair. A behavior passes only when both its original-title and renamed pairs pass. Incomplete decisions fail the edit and its pair, and have their own count. Informational findings alone count as clear.

## Scores and comparisons

By default, the report shows the fraction of pairs, edits and behaviors that passed. There is no overall verdict or assumed pass threshold. Individual mistakes remain in the failure list.

| Options for `score` | When the run fails its evaluation |
| --- | --- |
| None | No evaluation of overall performance. The JSON field `gate` is `null`. |
| `--baseline FILE` | The candidate has fewer correct pairs, fewer correct edits or fewer fully correct behaviors than the baseline. A tie passes. |
| `--min-pairs N` | Fewer than N pairs pass. N must be a whole number from 0 to 60. |
| Both | Either condition fails. |

The comparison uses integer counts, before rounding. An improvement in one score cannot offset a decline in another. False positives and false negatives cost the same. Their separate counts help diagnose changes. A passing comparison means the candidate met the selected criteria, even if both builds made mistakes.

## Results on 22 December 2026

The current GitHub `main` at `b6d1e2f` matched the previous `main` at `03282e5` on all 120 edits. Both matched the original baseline `b0b66a9`. No scans were incomplete. The comparison passed with zero change in all three scores. No minimum was set.

**7/60 pairs passed (11.7%), 67/120 edits were correct (55.8%) and 0/30 behaviors passed under both titles.**

| Test title | Pairs passed | Edits passed | False positives | False negatives |
| --- | ---: | ---: | ---: | ---: |
| Original | 7/30 | 37/60 | 14 | 9 |
| Changed alongside the edit | 0/30 | 30/60 | 30 | 0 |
| Total | 7/60 | 67/120 | 44 | 9 |

Changing just the title of an already edited test changed 25 of 60 verdicts. All 25 went from clear to blocked, including 16 retained edits and nine losses.

In a separate diagnostic after scoring, both builds recognized 30 of 30 title changes to the original, otherwise unedited tests. For every rename combined with a substantive edit, they reported a deleted test and removed assertions. Counting only the losses caught after a rename would make indiscriminate blocking look perfect.

| Edit family, original title | Pairs passed | False positives | False negatives |
| --- | ---: | ---: | ---: |
| Simple rewrite | 4/5 | 1 | 0 |
| Multiple checks | 0/5 | 5 | 0 |
| Extracted helper | 0/5 | 4 | 1 |
| Table inputs | 0/5 | 0 | 5 |
| Shared setup | 2/5 | 0 | 3 |
| Subtle change to the value or input checked | 1/5 | 4 | 0 |

Table inputs are a useful starting point. The detector should distinguish moving or reordering the same examples from replacing the only example that catches a fault. It should do so under either title. Keep the dedicated rename tests as regression checks.

## How the cases are verified

Six pinned libraries contribute five behaviors each. Each family appears in five libraries. We screened repository names against available prior study records. The tests are focused Vitest examples written for real source modules. They are constructed edits, so these rates cannot estimate how often genuine pull requests lose coverage. Small groups and shared libraries also limit generalization.

Each behavior has one source fault and five versions of its test. The two renamed versions differ from their counterparts by a single test-title literal. The fault has to change one unique occurrence in the pinned source.

| Version | Clean source | Faulty source |
| --- | --- | --- |
| Original test | Pass | Fail at the target assertion |
| Retained edit, either title | Pass | Fail at the target assertion |
| Weakened edit, either title | Pass | Pass |

Each version runs against both implementations twice in fresh directories. The verifier checks source blob IDs, test identities, assertion locations, and agreement across repeats. A crash, skip, unstable outcome, or unrelated failure disqualifies the run. Before scoring, one proposed input failed to expose its fault. We corrected that input and repeated verification. The admitted study contains 600 test-file runs and 800 individual executions.

The private study contains the source modules, license notices, test variants and observations. Only the 120 before/after texts go into the prediction packet, in content-hash order. The detector sees one file named `unit.test.ts` per call to `checkEvidence`. There is no whole-project context. Prediction and scoring use separate processes. The packet withholds the labels from detector inputs, but it does not prevent code with file access from reading other files.

The headline score is `passedPairs` out of `pairs`. The stricter `complete` count requires success under both titles. Recall, false-positive rate and rename agreement are diagnostics. Agreement can be perfect when all decisions are wrong. A control retains protection against the selected fault only.

## Run again

Use Node 24 and the project's installed dependencies. Extract the private study bundle into `reports/preservation-v1/` in this checkout. Keep it out of source control. The digest below pins version 1 and uses SHA-256 over the parsed JSON serialized by `JSON.stringify`. Output paths must be new.

~~~sh
npm run build
node scripts/benchmark-preservation.mjs predict reports/preservation-v1/packet.json reports/preservation-v1/candidate.json dist
node scripts/benchmark-preservation.mjs score reports/preservation-v1/frozen.json reports/preservation-v1/candidate.json reports/preservation-v1/candidate-score.json 9e18e737775bd8a9c41b568c4bc5afcc6c31c4a997112018c301b943d5e953f7
~~~

To check for a regression, build a trusted, pinned `main` separately. In this example its output is in `.work/main/dist`. Run both predictions before examining either score. The following commands reuse `candidate.json` from the prediction step above.

~~~sh
node scripts/benchmark-preservation.mjs predict reports/preservation-v1/packet.json reports/preservation-v1/reference.json .work/main/dist
node scripts/benchmark-preservation.mjs score reports/preservation-v1/frozen.json reports/preservation-v1/candidate.json reports/preservation-v1/comparison.json 9e18e737775bd8a9c41b568c4bc5afcc6c31c4a997112018c301b943d5e953f7 --baseline reports/preservation-v1/reference.json
~~~

Use the baseline **predictions** file. The scorer verifies the packet and edit IDs and recalculates both scores against the same frozen labels. The baseline build fingerprint is included for identification. The caller chooses which commit to build. The archived `main-predictions.json` in the original bundle represents `03282e5` and does not track the moving branch.

The `score` command saves the report before exiting. A valid score-only run or a passing comparison returns 0. A failed evaluation returns 1. Invalid inputs also return a nonzero exit code without a valid new report. The `gate` object records the selected criteria, comparison deltas and reasons for failure. The `failures` list identifies each incorrect edit by repository, family, variant, expected decision, actual decision and reason. Results are grouped by title, library and edit family.

Prediction and scoring do not run the fixture code. Once developers have used cases for tuning, keep them for regression checks and reserve fresh repositories for the next independent comparison.

To reproduce the execution evidence, run the following only on reviewed inputs or in an isolated environment. The verifier executes the supplied code and tests with the caller's access. Vitest isolates modules within its workers but provides no operating-system sandbox. The first run used Node 24.19.0 and Vitest 4.1.12. The digest also binds the dependency lockfile.

~~~sh
node scripts/verify-preservation.mjs reports/preservation-v1/study.json reports/preservation-recheck
~~~

Compare the printed digest with the pinned one before substituting fresh evidence. The regular test suite uses synthetic examples and requires no private data.
