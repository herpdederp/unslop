# Measure agent outcomes and review value

These commands answer different questions. `compare` measures delivered work by known producers. `experiment` measures the benefit of giving a reviewer additional evidence. A high historical flag count cannot stand in for either measurement. See the [behavioral verification guide](behavior-review.md) for producing the underlying reports.

Use a private directory for every study. Run the following examples from the built checkout or substitute `node cli.mjs` in the standalone package. The five-command offline exercise is `node scripts/review-demo.mjs`. Its reviewers are scripted. It makes no claim about ChatGPT or the value of Unslop on unseen code.

## Compare agents or software factories

~~~sh
node dist/src/cli.js compare --input examples/review/comparison.json
node dist/src/cli.js compare template --input factories.json --repository owner/repo --as-of 2026-12-01T00:00:00Z --out draft.json
node dist/src/cli.js compare --input ledger.json --behavior run1.json --behavior run2.json --out results.json
~~~

Start with [the sample ledger](../examples/review/comparison.json). The template accepts the full JSON from `audit --factories`. Set `--as-of` at or after the last landing in the audit. Only direct versioned producer records enter automatically. Missing versions, inferred or disputed identities and publisher-only labels stay unattributed. A list of merged changes misses unsuccessful attempts. Fill in task assignments, failures, human review, validated outcomes and spend from independent records before comparing producers. No measurement is inferred from a passing CI run or the absence of a linked issue.

Identify the producer's `id`, `name`, `scope`, `version` and `configuration`. Use a different ID for a different model, prompt, tool configuration or factory version. Record tasks at assignment time. Avoid selecting cohorts on a detector score, eventual success, actual lines changed or a known incident.

- `match: "exact"` pairs the same task in the same repository at the same base commit. Use this for controlled reruns.
- `match: "matched"` uses an explicit preassigned `block` in the same repository, with a shared `work` category and planned size or difficulty `band`, within 30 days. Set blocks before reviewing outcomes. Use distinct task IDs for distinct tasks.
- A producer contributes at most one result per task and block. Put all retries in `attempts`. Missing counterparts are listed. Each contrast uses only tasks with observed data on both sides for that measure. Unmatched work remains in the producer summaries.

| Measure | Numerator and denominator |
| --- | --- |
| `defects30d` | Distinct independently confirmed defect roots per task with 30 days of reviewed follow-up. Each defect has a time, requirement, reproducer and correct control. |
| `rework30d` | Share of observed tasks with at least one documented corrective change in that same window. |
| `reviewMinutes` | Mean human review minutes per assigned task, summing every attempt. |
| `unnecessaryLines` | Mean independently judged redundant lines per assessed task. A reviewer supplies a basis. Net additions alone do not establish waste. |
| `protectionLost` | Share of comparable behavioral runs with at least one repeated lost kill. Supply the receipt's `fingerprint` and pass its JSON via `--behavior`. |
| `usdPerSuccess` | All observed spend across matched attempts, including failed and abandoned tasks, divided by successful tasks. A zero success count leaves this undefined. |
| `successRate` | Share of assigned tasks completed successfully, to make selection on successful work visible. |

Use explicit zero, empty arrays or `null` carefully. `null` means unknown. Empty follow-up lists mean a reviewer looked and found no events through the stated timestamp. The observation end must be no later than `asOf`. Events beyond 30 days are ignored. A report missing day 30 is excluded from both 30-day metrics. A growth assessor and outcome reviewer must use IDs separate from producer IDs. IDs and fingerprints are consistency checks. Verify the actual independence and evidence outside the tool.

Protection comparisons require the same baseline suite, runtime identity and exact fault IDs. Missing, incomplete, unscanned or incomparable receipts leave this metric unavailable. A zero means none of the tested mutations demonstrated a loss. It says nothing about untested cases.

`pairs[].measures` reports the two estimates, denominators, excluded blocks, right-minus-left difference and repository breakdown. Use these paired figures for comparison. The all-work summaries expose selection effects. The tool does not publish a composite score or declare an overall winner.

## Study incremental value with three arms

Freeze the model, tools, prompt, budgets, scoring rule, source access, planned repository mix and stopping rule before selecting later work. Reserve cases reviewers have never seen. Keep future fixes, other submissions and labels private. A timestamp cannot certify novelty or exclude training exposure. Keep an external record of the freeze and participant independence.

| Arm | Packet |
| --- | --- |
| A | Common code and instructions for ChatGPT alone |
| B | The same packet with the current static evidence report |
| C | The same evidence plus the executed behavior matrix and fault trials |

All three review every case in a randomized order. Provide fresh independent sessions, model version and tools held constant, no conversation history, no shared working directories, no repository history beyond the supplied files, and no cross-arm discussion. Reviewers can see the assistance they receive. The adjudicator receives no arm label. Use identical reporting instructions that forbid revealing tools or arm in the claim text.

### Freeze a private plan

For each case, save an executed `behavior` report pinned to full base and head commit IDs. Use local trusted code or a separate secure runner. Then supply one matching report per case. Paths in a manifest are resolved from the process working directory. Replace the example pins, repository and model with real values.

~~~json
{
  "study": "later-window",
  "mode": "holdout",
  "frozenAt": "2026-10-01T00:00:00Z",
  "model": "pinned-model-version",
  "tools": "frozen-toolset-1",
  "prompt": "Review the code against the brief. Report independent defects with exact reproduction steps. Omit tool names.",
  "budget": { "seconds": 1200, "tokens": 24000, "usd": 5 },
  "cases": [{
    "id": "case1",
    "repository": "owner/project",
    "repo": "/work/project",
    "base": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "head": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "brief": "Eligibility starts at age 18.",
    "files": ["src/policy.ts", "src/policy.test.ts"],
    "unseen": true,
    "truth": null
  }]
}
~~~

List the source files to disclose, including changed paths, selected tests, production targets and any context necessary for equal review. This initial format supports self-contained JS and TS changes. Other changed files, omissions, mismatched static evidence, duplicate cases and exhausted scan budgets stop preparation. Holdouts must be declared unseen and have a head commit after `frozenAt`. Set `mode` to `calibration` for familiar examples. Use `truth` for a private list of known root IDs or `null` for unknown recall. Assign those IDs independently of the three reviews.

~~~sh
node dist/src/cli.js experiment prepare --input manifest.json --behavior behavior.json --out private-plan.json
node dist/src/cli.js experiment packets --plan private-plan.json --out packets
~~~

Keep `private-plan.json` with the coordinator. It contains the randomization key, source and private labels. The packets directory must be new. Distribute only one job file per independent reviewer session. Keep `reviews.template.json` private. Each job has a separate opaque ID and a fingerprint. Scan time reduces each assisted reviewer's remaining time. The measured behavior run includes its static scan. Project preparation overhead common to all arms is excluded.

### Collect reviews

For manual sessions, complete the coordinator template and save it as `reviews.json`. Bind responses to the original `job` and `packet` IDs. Use a unique `session` ID for every response and record the actual reviewer ID, identical model and tool identifiers, and `isolated: true` only for isolated sessions. Report total elapsed review seconds including local reproductions, total tokens including input, total USD and the status `completed`, `failed` or `timed-out`. A completed review with no claims is valid. Failed sessions have no claims and are charged their entire remaining time. Account for actual tokens and spending even on failure.

A claim has the following format.

~~~json
{
  "path": "src/policy.ts",
  "line": 1,
  "symptom": "A guest aged exactly 18 is rejected.",
  "requirement": "Eligibility starts at age 18.",
  "reproducer": "Call eligible(18) and compare the result with true."
}
~~~

Alternatively run an explicitly trusted local Node adapter.

~~~sh
node dist/src/cli.js experiment run --plan private-plan.json --adapter /work/review-adapter.mjs --execute --out reviews.json
~~~

A fresh process receives **one packet** as JSON on stdin. Return one JSON object on stdout using the coordinator response fields except `job` and `packet`, which the harness binds. See the [offline example](../examples/review/calibration-adapter.mjs). The adapter must enforce model context isolation, tool access, token limits and spending limits before making calls. Unslop checks reported usage and charges at least process wall time. It supplies a fresh temporary working directory and limited environment, without forwarding provider credentials. It enforces a process timeout. A crash or timeout without usage records prevents scoring. Retain usage independently to complete the coordinator template. This command does not provision accounts or send reviews itself.

### Blind, verify and score

~~~sh
node dist/src/cli.js experiment blind --plan private-plan.json --reviews reviews.json --out blind.json
node dist/src/cli.js experiment score --plan private-plan.json --reviews reviews.json --judgments judged.json --out score.json
~~~

Give adjudicators the blind worksheet only. Cards are shuffled independently of submission order. They contain the source, brief and claim without job ID, assistance, usage, model, mapping or truth. A coordinator should check claim text for accidental disclosure **before** freezing the reviews. Independent adjudicators must reproduce the actual failure, verify a correct control and identify the same underlying defect consistently across cards. Supply the same root ID for repeated reports of that defect on a case. Fill every `decision` field and leave the rest of the worksheet unchanged.

~~~json
{
  "by": "judge1",
  "verdict": "confirmed",
  "root": "birthday",
  "severity": "medium",
  "seconds": 90,
  "usd": 0,
  "requirement": "Eligibility starts at age 18.",
  "reproducer": "Invoke eligible(18) on both revisions.",
  "failure": "The candidate returns false.",
  "passingControl": "The original returns true.",
  "evidence": "Independent run log location and result"
}
~~~

Severity is `low`, `medium`, `high` or `critical`. For `rejected` or `unresolved` decisions supply only `by`, `verdict`, `seconds`, `usd` and `reason`. Charge verification including human time and reproduction, even for duplicate or rejected claims. A second `--judgments` file requires distinct adjudicators for each card. Disagreement on validity or root remains unresolved. Missing submissions, changed evidence, over-budget responses, altered claim text and self-adjudication fail validation.

The primary measure is **unique confirmed defects divided by the sum of scan, review and verification hours** for that arm. Duplicate claims still consume time. The report also includes severity, rejected claims, unresolved claims, failed reviews, known misses, costs, per-case observations and all three paired contrasts.

Both study commands resample entire repositories together with all of their pairs for 2,000 deterministic bootstrap draws. The displayed 95% percentile interval is exploratory. It is withheld below 20 complete pairs, below five repositories or if a denominator is undefined in any draw. These are reporting floors, not a power calculation. Check exposure, concentration, costs and consistency across repositories before drawing conclusions. A scripted run tests the machinery. Only a real held-out study can estimate how much extra value the assistant gains.
