# Unslop project feedback

Run a local Git audit, check the results against real changes and return aggregate feedback. No account, uploads, network calls or dependency installation are needed to use the extracted kit. The checker reads committed history. It does not run the project's tests or build.

## Quick start

Use Node.js 24.14 or later in the 24.x line and a recent Git with `--no-lazy-fetch`. Extract the ZIP outside the project. From the extracted folder run

~~~sh
node scripts/feedback.mjs --repo "/path/to/project" --compare --warm
~~~

Open **unslop-feedback/review.html** in a browser. This private page shows the time range, commit IDs, subjects, paths, findings and review questions. Keep the HTML on your machine.

1. Inspect the sample against your local diffs. For a merge compare against its first parent. For a root commit inspect the initial tree. Mark the most important issue in each case. Leave any cases you did not inspect unrated.
2. Use **Optional feedback** for other missed issues and measurements you would find useful.
3. Expand **Preview exact download** and inspect the numbers. Select **Download feedback JSON** before closing or refreshing the page. Your selections are kept in memory only.
4. If you are comfortable sharing these counts, send **unslop-feedback.json** to the person who requested feedback. Without a manual review, you can send **summary.json** instead. Please send only one of these files. Nothing is submitted automatically.

Both JSON files omit project names, paths, commit identifiers, dates, labels, people, code, raw messages, custom input values and individual cases. They include aggregate project counts, timings, memory measurements and option flags. Even aggregate results can be distinctive in small or unusual projects. Inspect them before sharing. Keep the original files, inputs and repository private. If you want to illustrate a problem, supply a separate minimal example with invented names, values and data.

Use only a trusted checkout or bare repository. Git can honor local repository configuration. Ensure that the commits and blobs are available locally. The checker understands JS and TS test syntax, including JSX and TSX, plus selected configuration formats. Git history and attribution can still be useful in other projects. Zero findings give little information about unsupported languages.

## Choose a range

The default is seven days ending at the selected head's committer time. The tool resolves the head once. All passes use that same first-parent range. For a quick run omit both `--compare` and `--warm`. Use a new output directory on every run, outside the target checkout and its Git directories, with an existing parent.

~~~sh
node scripts/feedback.mjs --repo "../project" --since 2d --top 5 --out "./quick-review"
node scripts/feedback.mjs --repo "../project" --after FULL_BASE_SHA --head FULL_HEAD_SHA --compare --out "./repeat"
~~~

- `--head REV` defaults to HEAD. `--after` takes a full first-parent SHA and excludes it. Replace both placeholders with your own commit IDs. For a single ordinary change, use its first parent as the base.
- Use `--since 24h`, `--since 7d` or `--since 2w`, or use `--from YYYY-MM-DD --to YYYY-MM-DD`. Calendar dates include the whole UTC day. Use an offset or Z for timestamps. Date options and `--after` are mutually exclusive.
- `--compare` runs the bundled earlier checker first. The two sets of commit IDs must match in order. See `builds.json` for the checker builds. In a source checkout, run `npm run build` first and omit `--compare`, or run `npm run pack:feedback` and extract the resulting kit.
- `--warm` starts the current pass with a fresh temporary cache and repeats it in another process. The runner verifies that the commit results, counts and review sample match. It cleans up the cache on normal exit. The earlier checker runs without a cache.

## Optional weekly measures

Add `--flow` to the current checker for aggregate paydown, test and product line counts, test density, co-change, duplication, export usage and line survival. The earlier build still runs its usual checks. The extra source scan and Git history reads can take time. Use `--flow --no-survival` for the other measurements without the follow-up history and blame pass. The local review labels survival and rework as unmeasured and the summary records `settings.survival` as false. For a short trial choose a week at least 30 days before the selected head. Replace the dates with a period in your history.

~~~sh
node scripts/feedback.mjs --repo "../project" --head main --from 2025-04-07 --to 2025-04-13 --flow --warm --out "./follow-up"
~~~

The feedback files include totals across the selected period. They omit weekly dates and factory names. A blank survival rate means that no originated lines were measurable for that horizon. A range ending at the tip often has too little follow-up. For a private breakdown by week and factory, run the bundled CLI from the extracted folder.

~~~sh
node dist/cli.mjs audit --repo "../project" --head main --since 8w --flow --html > private.html
~~~

Read the [weekly flow guide](flow.md) for definitions, follow-up windows and coverage limits. Keep the CLI reports local, including output from `audit --summary`. Only the feedback runner prepares aggregate JSON for sharing.

## Interpret the sample

The private page starts with the highest-ranked commits with outstanding direct blockers. `--top N` sets the limit from 1 to 100, default 20. Three additional groups each take up to ten commits, or the chosen limit if smaller. Each commit appears just once.

| Group | What to check |
| --- | --- |
| Ranked | Does the priority match the real risk? Inspect simultaneous changes to tests and production code. |
| Fewer blockers | Of the largest decreases since the earlier check, did any hide a real problem? |
| Largest losses | Were checks actually deleted or did they survive in other files? Inspect shared setup and teardown. |
| Unblocked sample | Check for missed weakening in evenly spaced commits that touched tests and had complete coverage. |

The sample is for finding mistakes. It cannot establish a population-wide accuracy rate. Counts of lost checks without a net drop include unrelated replacements. Each case shows a limited number of examples. A blocker is a request for inspection. A reported move does not prove that the test still runs.

## Optional inputs

Known agent mappings are enabled for both passes. Attribution can be inferred and may be incomplete. The current checker accepts local JSON files via `--ci-records`, `--factory-map`, `--github-prs`, `--profile` and `--outcomes`. Supply only files you trust. An external profile must be outside the audited repository. For example

~~~json
{"version":1,"protect":["**/*-baseline.json"],"reporters":["notifyFailure"],"policyCleanup":{"subjects":["*retire legacy checks*"]}}
~~~

Repeat `--protect GLOB` for additional protected paths. Both checkers use the same protection and exception globs. Custom reporter and policy settings, external identity feeds, CI records and outcome analysis apply only to the current checker. Leave those options off for a direct comparison of the built-in rules.

A CI feed is a JSON array, one record per full landing SHA. Validation can be `passed`, `failed`, `missing` for a confirmed absent run, or `unknown`. The checker does not poll CI. Example with a fictional ID

~~~json
[{"commit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","validation":"passed"}]
~~~

For follow-up analysis, select a cohort ending well before the observation head. You can use explicit Git references or a local outcome feed. For example

~~~sh
node scripts/feedback.mjs --repo "../project" --from 2025-01-01 --to 2025-03-31 --compare-from 2025-02-15 --git-outcomes --follow-up-days 7 --out "./follow-up"
~~~

Choose dates covered by the history. Git references alone miss many incidents. A positive lift means the signal reduced squared prediction error relative to change size alone on held-out commits. Null means insufficient data. These are associations, and depend on the completeness of the outcome data.

## Reading the numbers

Blockers introduced count findings when first detected. Open blockers remain outstanding at the end of the range. The comparison counts commits with increases or decreases and how many crossed zero. Setup concerns group diagnostic messages into broad categories. Check original examples locally. CI and attribution counts describe landings, including merges once. Timings measure the audit and ranking. Peak memory covers the Node worker alone. The commit JSON byte count sums individual serialized commit records and excludes report metadata. Samples and output sizes can vary with the history and flags.
