# Audit committed changes

Use `unslop audit` to answer “What changed in the last two days, which evidence rules fired, and which signals were still visible at the end?” It runs the [standalone evidence rules](evidence.md) on local Git history. No product build, service, policy or hook installation is needed. For uncommitted edits use [the working-tree check](evidence.md).

For a [weekly review](weekly-review.md), add `--review`. The [standalone CLI](cli-install.md) can generate and score [review worksheets](evaluation.md) from saved reports.

## Run an audit

From the Unslop checkout, use Node 24.14 or newer in the 24.x line and a recent Git with `--no-lazy-fetch` and `--since-as-filter`. Install and build Unslop once.

~~~sh
npm ci --ignore-scripts
npm run build
npm run --silent audit -- --repo /work/project --since 2d
~~~

Pick a report format and keep the output outside the audited checkout. These commands each run a fresh audit.

~~~sh
node dist/src/audit-cli.js --repo /work/project --from 2026-12-11 --to 2026-12-12 --all
node dist/src/audit-cli.js --repo /work/project --head main --since 48h --to 2026-12-13T00:00:00Z --json > history.json
node dist/src/audit-cli.js --repo /work/project --since 2d --protect 'pipeline/**' --protect '**/{prompts,scenarios}/**'
node dist/src/audit-cli.js --repo /work/project --since 2d --html --github OWNER/REPO > history.html
node dist/src/audit-cli.js --repo /work/project --after "$LAST_HEAD" --head "$CURRENT_HEAD" --review --top 10 --json > week.json
~~~

The package binary `unslop audit` and `npm run --silent line -- audit` take the same arguments. Use `--help` for a short reference.

| Choice | What it means |
| --- | --- |
| `--repo DIR` | A local checkout, linked worktree, or bare Git repository. Defaults to the current directory. |
| `--head REV` | Walk the first-parent ancestry of this local revision, defaulting to `HEAD`. Use a full commit SHA for a repeatable run. |
| `--after SHA` | Exclude the full previous SHA and include the resolved head on the same first-parent chain. Replaces all date flags. Missing history or an incompatible base stops the audit. |
| `--review` | Rank distinct commits with open blockers, show contextual changes separately and compare with the preceding period under the same rules. Defaults to seven days. |
| `--top N` | With `--review`, show up to N ranked commits and up to N contextual commits in text. JSON and HTML retain the full contextual list. Accepts 1 to 100, default 10. |
| `--review-threads FILE` | With `--review`, attach [unresolved GitHub discussions](github-export.md#optional-review-discussions) by exact merge SHA and path. The audit reads the local file offline. |
| `--net-loss-only` | With `--review`, rank only complete commits with a net decrease in tests before applying `--top`. This can omit weakened assertions. The full audit and contextual review remain available. |
| `--exclude-commit SHA` | With `--review`, omit a full landing SHA from both periods. Repeat for additional imports. |
| `--exclude-path GLOB` | With `--review`, omit matching path changes from both periods. See [review exclusions](weekly-review.md#exclude-a-bulk-import) for how counts are computed. |
| `--include-path GLOB` | Limit both review periods to matching paths. Repeat for additional paths. Exclusions win. |
| `--exclude-merges` | Omit merge landings in both review periods. This keeps the first-parent walk. |
| `--previous-after SHA` | With `--review --after`, pin the exclusive base of the previous period. By default it has the same number of commits as the current one. |
| `--profile FILE` | Apply a caller-supplied [JSON profile](evidence.md#shared-profiles) outside the target and record the effective settings digest. |
| `--cache DIR` or `--cache-dir DIR` | Reuse checks for overlapping histories in a trusted external directory. Applies to both review periods. |
| `--progress` | Show stages, completed landings, cache hits and elapsed seconds on stderr. By default progress appears when stderr is a terminal. Use `--no-progress` for a quiet run. |
| `--hostname HOST` | Set the GitHub host for links with `--github OWNER/REPO`. An [outcome snapshot](github-export.md) supplies its own host. |
| `--since 2d` | A rolling duration ending at `--to`, otherwise at an explicit `--head` commit’s time, otherwise now. Defaults to 48 hours outside review mode. Accepts positive whole hours, days or weeks such as `12h`, `2d`, `1w`. |
| `--from DATE` | An explicit start instead of `--since`. |
| `--to DATE` | An explicit end. A calendar date includes that entire UTC day. Timestamps require `Z` or an offset such as `-08:00`. |
| `--unprotect GLOB` | Repeat to exclude built-in standalone path matches. Explicit protections and content checks still apply. |
| `--protect GLOB` | Repeat for extra [protected paths](evidence.md#unattended-pipelines). Supply quoted repository-relative globs from the caller. The same list applies to each commit and every later recheck in this audit, regardless of historical repository settings. |
| `--factories` | Enable [factory comparisons](factories.md) and a scan for sustained changes. Reads `Factory` and optional `Factory-Version` Git trailers from first-parent landings and checks newly merged branch commits for otherwise unassigned merges. |
| `--known-agents` | Enable [built-in mappings](factories.md#recognize-known-agents) for Factory Droid, Devin, Google Jules, GitHub Copilot and Claude credits. Reads co-author credits locally and matches publishers if given merged PR data. Enables `--factories`. |
| `--factory-map FILE` | Supply [mapping rules](factories.md) for landed SHAs, co-author aliases, emails, GitHub authors or PR labels. Optionally monitor Git trailer keys. Enables `--factories`. |
| `--github-prs FILE` | Read an array of merged PRs. Join by exact merge SHA. A PR match alone leaves the group unknown. Enables `--factories`. |
| `--ci-records FILE` | Read an array of [validation results and producer records](factories.md#bring-github-and-ci-data) keyed by final landing SHA. Enables `--factories`. |
| `--outcomes FILE` | Compare signals at landing with [independent outcomes](outcomes.md) linked by SHA. Enables `--factories`. |
| `--git-outcomes` | Look for explicit rollback and repair references up to `--head`, including after `--to`. Can be combined with reviewed records. Enables `--factories`. |
| `--github-outcomes FILE` | Find provisional repair, regression and rollback links in [exported merged PRs and issues](github-export.md). Reads local JSON. Enables `--factories`. |
| `--follow-up-days N` | Set the observation period per landing for either outcome option. Defaults to 30 days. |
| `--attribution-only` | Check attribution coverage without scanning file contents. Text or JSON only. Incompatible with review, outcomes, `--cache`, `--fail-on-open`, `--protect`, `--profile` and `--html`. A successful run says nothing about the safety of the changes. |
| `--compare-from DATE` | Start the recent period here instead of at the midpoint. Enables `--factories`. The drift scan still uses the whole audit window. |
| `--all` | Full text including individual assertions, informational and resolved findings. The default shows totals and up to ten recent open review items. |
| `--json` | One JSON object with the resolved head, UTC bounds, summary, and commits in first-parent order, oldest first. |
| `--summary` | Compact JSON with totals, endpoint counts and any requested review trends, factory coverage, outcome baselines or weekly flow. Works alone or with `--json`. Omits commit history and individual findings. Head IDs, dates and factory names can remain. |
| `--flow` | Add [weekly metrics by factory](flow.md), including net debt, line survival and test changes. Enables factory attribution. Reads the initial source tree and additional local history. |
| `--html` | A self-contained report with the newest commits first. Open it in a browser, select a time interval, filter the results and expand a commit to inspect its findings. |
| `--github OWNER/REPO` | Optional with HTML or review mode. Adds links to commits and original file lines on GitHub. The audit needs no network access. Opening a link contacts GitHub. |
| `--fail-on-open` | Exit 1 if any blocking finding remains outstanding. Without this flag a completed audit exits 0. Invalid inputs or a failed read exit 2. |

Choose full text with `--all`, JSON with `--json` or `--summary`, or HTML with `--html`. The audit does not apply working-tree declarations, change a repository, or control merges. The attribution-only shortcut cannot produce a summary or flow report.

## Repeat a large audit

~~~sh
unslop audit --repo /work/project --review --since 7d --progress \
  --cache-dir /private/unslop-cache --summary > weekly.json
~~~

The cache is optional. Only use a directory you control outside the checkout, Git directory and common Git directory. Entries include paths, test names, counts and diagnostics. Checksums detect accidental corruption. Anyone able to rewrite the cache can alter the analysis. Treat it as private and discard it to force a fresh scan.

Unslop still reads local Git history and blobs. It reuses evidence checks by landing SHA, parent, changed entries, checker build, runtime and profile. Rechecks also include the original parent and the baseline and current file identities. When a helper check depends on unchanged tests, the audit verifies that their blobs remain available. It leaves incomplete importer checks uncached. Rankings, pending findings, attribution, CI status and outcomes are rebuilt for the requested range. A damaged entry is recomputed. Entries larger than 32 MiB are left uncached. Progress counts are on stderr so JSON and HTML stay usable on stdout.

The cache records the Git tree and blob IDs each lookup used, including unchanged callers, re-exports, setup files and snapshots. Each audit checks object availability in offline Git batches. It reuses a check only for the same parent revision, lookup purpose and set of target paths. A missing object or damaged dependency manifest triggers a fresh lookup. Missing callers still limit coverage, and restoring their blobs lets a later audit recover.

The current and preceding review periods share the on-disk cache. Each period starts its own availability checks, even when both use the same cache directory. Progress reports per-period hits and cumulative cache statistics across both periods.

`--summary` keeps totals, endpoint changes, review periods, ranked SHAs and scores, aggregate factory counts and repository outcome comparisons. It reports counts for files with parse errors and for review filters in place of paths. It omits file details, per-landing outcomes, and the data needed for blind sampling or forensic review. The CLI still computes the full audit in memory. The exit policy is unchanged. Keep full JSON for investigations. Progress never changes stdout.

## Read the results

For time windows, Git committer time selects commits, with both bounds inclusive at Git's one-second precision. Dates supplied as `--from` and `--to` include whole UTC days. For adjacent windows choose non-overlapping bounds. For SHA ranges the displayed dates describe the selected commits. The displayed author is Git's author name. A merge is compared with its first parent once. Commits on the merged branch are not counted separately. A real root commit is compared with an empty tree. Worktree changes, untracked files and index changes are excluded.

The report counts changed paths per commit, so a path edited three times contributes three to the total. Each commit is counted once in one of three groups. A commit can have at least one blocking finding, have only informational findings, or have no findings on the paths inspected. **A blocking finding means the local evidence rule would ask for a fix or explanation.** It does not establish a defect, an author's intent, or a failed CI check.

Each finding records the introducing commit, author, rule, severity, path and available line reference. A deletion points to the commit's first parent. The recommended action describes what to review. Commit counts and finding counts use different units. Several findings can come from one commit or describe parts of the same edit.

### Grouped test deletions

Deleting a test with three assertions can produce four open blockers. The audit presents them as **one open review item**. Expand the assertion count under the test in the HTML commit history to inspect each check. Filtering by `assertion-removed` shows the matching assertions individually. Use `--all` for every finding in text.

Grouping requires an outstanding test deletion and assertion removals from a unique, enabled, static registration in the same file and commit. Duplicate titles, dynamic names, table-driven registrations and uncertain matches stay separate. If a later change restores just the test, any remaining lost assertions appear individually.

In JSON, `commits[].lossGroups` links the `deletion` finding ID to an array of `assertions` IDs. `summary.grouping.openItems` equals `summary.blocking.outstanding` minus `summary.grouping.groupedAssertions`. The summary also records `groupedDeletions`. The grouping fields are omitted when nothing groups. In that case the open blocker count is the review item count. Weekly comparisons show both counts for the selected scope. Grouping preserves the original finding IDs, rule totals and `--fail-on-open` behavior.

The [test evidence checks](evidence.md#imported-checks-and-test-data) can find a weaker assertion or a smaller table in a module imported by an unchanged test. When a changed export needs context, the audit indexes relative imports from local test blobs and checks the caller in the relevant revisions. It reuses import information by blob ID across the audit.

If some test sources are missing, binary or too large, the commit's `counts.incomplete` and `counts.context` record the limitation. In that case `counts.partialImportTargets` lists the changed modules whose callers could only be checked in part. The range summary also marks affected totals as incomplete. The audit still requires the changed blobs themselves.

Swallowed assertion failures enter weekly review alongside other direct weakening signals. Test-specific production returns appear as informational findings in the full audit and do not raise a commit's rank.

### Calibrate individual rules

`ruleCalibration` appears in full and compact JSON. See **Historical blocking signals** in HTML or use `--all` for text. Each rule counts a first-parent commit at most once, even when it contains multiple occurrences or touches several packages.

- **Affected** counts commits with an observed blocking signal at introduction, including signals later resolved. An informational note does not count.
- **Eligible** includes affected commits and comparable changes to the input named by `basis`. For example, removing an assertion requires prior assertions, losing a row requires a known table, and path protection evaluates changes to any path.
- **Unknown** counts comparisons that missing inputs, parse errors or opaque tables prevent the rule from evaluating. A confirmed blocker still counts once when another file was skipped. Unrelated non-source omissions leave assertion comparisons usable.
- **Rate** divides affected by eligible. A zero denominator gives `null`. These historical proportions estimate potential interruptions under the selected profile. They do not change severity, measure defects or replace the [hook stop and session counts](evidence.md#measure-interruptions-before-enforcing).

### Check PR claims about added tests

Pass a local `--github-prs` array with the [attribution fields](factories.md#bring-github-and-ci-data) plus `title`, `body` and `lastEditedAt`, or use a [GitHub outcomes export](outcomes.md). Supply `null` for `lastEditedAt` when the source confirms the PR was never edited. The audit only joins records by exact merge SHA. It skips unchecked templates, quotations, code and speculative or negated language. An ordinary history audit needs no PR export.

For affirmative claims such as “added regression tests”, inspect `testClaims.items` in JSON or **Test addition claims** in the report. A new enabled registration supports the claim. Renaming, moving, deleting, skipping or focusing tests alone leaves a discrepancy. An ambiguous identity, incomplete scan, missing edit history or post-merge edit leaves the result unknown. Each result contains a PR number, commit, status, count and reason. Raw PR prose stays out of the result.

The comparison covers recognized test registrations. It cannot establish that the tests ran, passed or checked the right behavior. A discrepancy is a review prompt and has no effect on blocking counts or factory ratings.

### Net change and historical events

For a weekly review, run `unslop audit --repo /work/project --since 1w --html > week.html`. Start with **Net change in test evidence**. The audit compares the first selected commit's parent with the last selected commit. A root starts at the empty tree. The last selected commit can precede `--head`. An empty window has no endpoint revisions.

Only files that differ between the two trees contribute to the endpoint totals. For example, deleting a test on Monday and restoring the file on Friday leaves zero net change. The Monday deletion remains in the historical findings. In JSON, use `endpoints.before`, `endpoints.after` and `endpoints.net` for the period and `commits[].counts` for [individual changes](evidence.md#test-and-assertion-counts). Avoid summing the before and after columns across commits.

Check `endpoints.gaps` when committer timestamps omit an intervening commit. The trees include its effects even when the event list excludes it. Inspect `endpoints.skipped` and `endpoints.incomplete` for limited coverage at the boundaries. Skips and parse errors in intermediate commits are recorded separately.

Use `--all` for package and file detail in text. In HTML, expand a commit and use **Area** to filter findings. Package paths under `packages`, `apps` and `services` are grouped by child directory. The report separates `e2e`, `examples` and `scripts/lint` from other paths grouped as `(root)`. Filters leave the whole-period table unchanged.

**Review first** highlights files with an unmatched test deletion that lost at least half of two or more original declarations. A gain elsewhere cannot cancel this flag. Commit subjects mentioning cleanup or migration, and tests added in other files, provide context for reviewing replacement coverage. Neither changes the verdict. See the [Solid and Rstest validation runs](p0-validation.md) for examples.

### Finding status

| Status | Interpretation |
| --- | --- |
| Outstanding | The signal appeared in the period and no later recheck in the period removed it. |
| Resolved | A later comparison with the introducing parent stopped producing this signal. `resolvedBy` identifies that commit. Inspect it to decide whether the behavior was restored. |
| Event | The audit observed a rename, a move, or an added, tightened or unchanged baseline. These events need no resolution. |
| Unknown | A skipped file, incompatible baseline or change in test identity interrupted tracking. Inspect the change manually. |

On a subsequent edit to the same path, the audit compares the new file with the file from the introducing commit's first parent. Line shifts and ordinary expression formatting are ignored when matching parsed syntax. Repeated identical findings within that comparison are counted separately. Unambiguous, identical source-file moves are followed, with `currentPath` recording the destination. A later reintroduction can open a fresh finding. Counts represent historical occurrences, so repeated changes to a configuration or expression can generate several findings.

For a protected path, the audit can recognize a restoration even when it skips the file contents. It compares the Git entry type and object ID, normalizing CRLF to LF for text it can read. Changing only a regular file's executable bit produces no finding. Replacing a file with a symlink counts as a change even if both share a blob. Deleting a newly added protected binary resolves the addition and opens a separate finding for the deletion.

A [protected upper-limit baseline](evidence.md#ratchet-baselines) reports a `ratchet` finding. JSON records `ratchet.direction`, `ratchet.before` when available and `ratchet.after`. The `summary.ratchets` counts distinguish added, unchanged, tightened and loosened baselines. A new allowance or a higher value on any key opens a blocker, even if a different key falls. Each finding tracks its original increases. The finding closes when all those allowances return to their previous bounds and all entries introduced by that change are gone. A separate increase on another key has its own history. An intervening unreadable or incompatible file can leave the status unknown. The audit records a tightening as an event even when the reduction only partially reverses a previous increase. With `--factories`, the `ratchet-tightened` and `ratchet-loosened` metrics each count at most once per landing.

This measures signals introduced **during the selected window**. Older open issues and changes after the end are outside it. Rewriting, removing, splitting or relocating code can make a signal disappear even if the underlying problem persists. Unusual commit timestamps can create gaps in the selected history. The report cannot determine which changes were reviewed, which were generated by an agent, or whether the flags prevented rework. It runs no spec, surface budget, product tests or full-line approvals.

## Coverage and privacy

Use a local SHA-1 Git history with the necessary parent commits and blobs available. A shallow boundary inside or newer than the requested period stops the audit. Fetch sufficient history separately and retry. With an older boundary the audit runs, but it cannot see behind that commit. Committer times can run backwards, so a landing there can still belong to the period and is then missing. Each report names the commit, as `shallowBoundary` in JSON. Use a full clone when the result gates a merge. Git converts commits from their declared encoding. For those commits, the audit compares each decoded committer time with the original time Git used to select the landing. An unreadable or changed time stops the audit with `unsupported-commit-encoding`, even if both times fall in the selected period. The audit does not fetch objects, check out a revision, install project dependencies, run the target's scripts or execute its tests. It disables external diffs and text conversion and reads the changed blobs in batches. Large periods or very large individual commits can take substantial time and memory.

Binary or non-UTF-8 content, non-regular files, files over 16 MiB on either side, and invalid `package.json` objects are listed as skipped in JSON and HTML. A skip can leave a path unevaluated even on a successful run. The protected-path rule is the exception. It reads only the path, so a skipped change under a built-in or `--protect` pattern still gets its blocking `protected` finding. So does a symlink or submodule that stands exactly where a pattern such as `pipeline/**` expects a directory. A `package.json` that starts with a byte-order mark is read, as package managers read it. Check coverage before interpreting a zero count. Use a local clone you trust and treat the report as private. It contains commit subjects, author names, paths and test or symbol names even though full source blobs are omitted.
