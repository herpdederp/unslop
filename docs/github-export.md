# Export GitHub evidence

The optional developer script reads a public repository on GitHub.com or a selected GitHub server with an authenticated GitHub CLI. It uses Node 24 and needs no package installation. Only the export contacts GitHub. The [outcome audit](outcomes.md) reads local files.

For a separate server add `--hostname git.example.org`. Supply a DNS name without a protocol, path, port or credentials. The exporter passes the selected hostname to every request and records it in the outcome snapshot. GitHub.com is the default for legacy snapshots. Private and internal repositories require an explicit `--include-private` and an account with access. Add `--progress` for page counts on stderr.

The audit and worksheet use the same hostname for reference matching and links. A review source on another server looks like `github:git.example.org/owner/project#456`. Use that exact source to confirm or dismiss the link. Passing a conflicting hostname with a snapshot stops the audit. For links without a snapshot, combine `--github OWNER/REPO` with `--hostname HOST`.

For example, to follow October changes for 30 days, collect the original PRs and the subsequent month. Use a new directory under an existing private parent outside the audited checkout.

~~~sh
node scripts/export-outcomes.mjs --repo OWNER/REPO --branch main \
  --from 2026-10-01 --through 2026-11-30T23:59:59Z --out /private/october

node dist/src/audit-cli.js --repo /work/project --head "$OBSERVATION_SHA" \
  --from 2026-10-01 --to 2026-10-31 --follow-up-days 30 \
  --github-outcomes /private/october/github-outcomes.json \
  --known-agents --github-prs /private/october/github-prs.json --json
~~~

For GitHub Enterprise, authenticate the CLI with the intended host and pass `--hostname git.example.org` to the exporter. Supply a bare DNS name. Add `--allow-private` only to include a private or internal repository you are authorized to read. Store the export securely. For example, use the following command with an existing private parent directory.

~~~sh
node scripts/export-outcomes.mjs --hostname git.example.org --allow-private \
  --repo OWNER/REPO --branch main --from 2026-10-01 --through 2026-11-30 \
  --out /private/enterprise-october
~~~

The outcome snapshot carries its host through discovery, review links and the issue worksheet. Enterprise source IDs include the host, for example `github:git.example.org/owner/repo#42`. GitHub.com retains `github:owner/repo#42`. Without a snapshot, use `--github OWNER/REPO --hostname git.example.org` on the audit to generate links. A conflicting explicit host and snapshot fail validation.

Choose a pinned observation commit on the same branch covering the full follow-up period. Use inclusive UTC dates or whole-second timestamps ending in `Z`. A date starts at midnight for `--from` and ends at 23:59:59 for `--through`. The exporter rejects future cutoffs. Begin no later than the first audited landing.

- `github-outcomes.json` contains the repository, branch, time bounds, titles, bodies and last edit times. PRs must have merged into the named branch during the window. Issues can be open or closed and are selected by creation time across the repository. Comments, review threads and issue closures are excluded.
- `github-prs.json` contains PR numbers, merge timestamps, full merge SHAs, author logins and labels for [attribution](factories.md). Both files use the same merged PRs. A PR author identifies a publisher. The audit checks exact Git history before linking merged changes.

The script paginates all merged PRs on the branch, including old work merged much later. It scans issues newest first until passing the lower bound. A large repository can require many requests. It exits with code 2 on errors, including incomplete pages, count changes, over 100 labels on one PR, missing merge SHAs and duplicate numbers or merge SHAs. Retry transient failures. If PRs share a SHA, inspect the merge history before preparing a reviewed feed. Use the files only after a successful exit.

Descriptions and labels can change during or after collection. The audit skips claims edited after the observation cutoff or a landing's follow-up deadline. Earlier wording cannot be recovered from this snapshot. Links are leads for review, and silence cannot confirm an absence of defects. Keep both files private because bodies and logins can contain personal or sensitive data. Treat all text as untrusted data.

## Optional review discussions

Add `--review-threads` to the exporter to write a third, separate file. Supply just that file to the weekly audit if you only want discussion context.

```sh
node scripts/export-outcomes.mjs --repo OWNER/REPO --branch main --review-threads \
  --from 2026-10-01 --through 2026-10-31T23:59:59Z --out /private/review-october
unslop audit --repo /work/project --review --from 2026-10-01 --to 2026-10-31 \
  --review-threads /private/review-october/github-review-threads.json --html > review.html
```

The optional [GitHub GraphQL query](https://docs.github.com/en/graphql/reference/pulls#pullrequestreviewthread) reads up to ten pages of 100 threads per merged PR in the window. It requests no review text, author, diff or approval decision. The extra file keeps scope, merge identity, coverage and the file path, outdated flag and first comment ID of unresolved threads. The other two files retain their usual sensitive fields. Keep the directory and linked report private.

The weekly review links only exact merge SHA and file matches. The capture time describes when the export finished. Resolution can change after merge or after export. `review.threadCoverage` separates fully checked, partial, unavailable and unmatched eligible commits. A failed page or inaccessible comment leaves coverage incomplete. Compact summaries keep the coverage without individual links. Discussions supply context only and never affect rank, severity or outcome labels.

## Prepare a blind issue review

Save the audit JSON from the example above, then run this optional local script from an Unslop checkout with dependencies installed.

~~~sh
node scripts/review-issue-references.mjs --audit /private/october/audit.json \
  --snapshot /private/october/github-outcomes.json > /private/october/worksheet.json
~~~

The worksheet lists each eligible PR and later issue pair once, including mentions that deny a connection. It looks for exact PR numbers, same-repository GitHub links and full commit SHAs in issue titles and bodies. A target must have an exact merge SHA mapping in the snapshot or a PR number already joined by the audit. It excludes partial, empty, parser-incomplete and immature changes, issues outside the follow-up period and text edited after the deadline.

Share only the worksheet with the reviewer. Rows contain IDs, GitHub links, the issue creation time and a source key. The script omits findings, scores and source text and never confirms a defect. Review the actual change and issue independently, including whether the problem already existed. Keep using the original export because matching repository, branch and date bounds cannot verify that its contents are identical.
