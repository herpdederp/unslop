# Factory regression benchmark

The benchmark replays six public repositories with known agent activity. It checks whether Unslop attributes the same commits to the same publishers, preserves separate co-author credits and detects changes in the set of PRs that trigger review. The sample is intentionally enriched for agent PRs. It cannot estimate defect rates or rank agents.

## Run it

Use the [audit prerequisites](audit.md#run-an-audit) from the Unslop checkout. `npm test` includes offline checks of the pinned metadata and small detector fixtures. Those tests require no GitHub access.

For the first full replay, fetch the pinned public histories into a local bare Git cache.

~~~sh
npm run benchmark:factories -- --fetch
~~~

Repeat the full replay offline with `npm run benchmark:factories`. Use `--metadata-only` to check identities against actual Git history without scanning content. Use `--only OWNER/REPO` to replay one project.

~~~sh
npm run benchmark:factories -- --metadata-only
npm run benchmark:factories -- --only Factory-AI/droid-action
~~~

The default cache is `.work/factory-check`. Select another directory with `--cache DIR`. Only `--fetch` downloads missing histories. Existing cache directories are reused as-is. If an upstream disappears or rewrites history, retain the original Git objects for offline use. The benchmark never checks out, installs or runs the upstream projects.

The full run writes one JSON report per project under `reports/factory-benchmark/`. A mismatch exits nonzero. Review the affected commits before changing expectations. Keep the original snapshot for changes to the detector and use a separate snapshot to expand coverage.

## Pinned sample

| Repository | Publisher | First-parent commits | Publisher matches | Extra credits | Eligible | Flagged before → after |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [pum](https://github.com/louisclement-bot/pum) | Factory Droid | 76 | 53 | 0 | 52 | 4 → 4 |
| [droid-action](https://github.com/Factory-AI/droid-action) | Factory Droid | 149 | 7 | 28 | 7 | 3 → 2 |
| [goodgraph](https://github.com/compulim/goodgraph) | GitHub Copilot | 15 | 9 | 1 | 9 | 8 → 8 |
| [Fridge-Check](https://github.com/davidlin39/Fridge-Check) | Devin | 26 | 15 | 10 | 15 | 5 → 4 |
| [react-ddd-inventory-client](https://github.com/bjohnson1279/react-ddd-inventory-client) | Google Jules | 493 | 284 | 0 | 283 | 47 → 47 |
| [agent-canvas](https://github.com/tatitoxt/agent-canvas) | Devin | 339 | 256 | 58 | 245 | 39 → 39 |
| **Total** | | **1,098** | **624** | **97** | **611** | **106 → 104** |

The last column compares the initial scan with the revised detector on the same eligible publisher commits. Each commit counts once if it introduced any blocking finding. Twelve partial scans and one empty commit are excluded. The [runner](../test/factory-benchmark.ts) checks the exact flagged PR numbers, including cases where one finding disappears but an unrelated blocker remains.

The [pins](../test/fixtures/factories/pins.json) give the branch, exclusive base, inclusive head, app login and expected counts. For each repository, the corresponding TSV contains first-parent SHAs in chronological Git traversal order, PR numbers, merge times, app logins and the presence of the pinned bot credit. Personal logins are replaced with `other`. A dash means absent. Rows marked `outside` are exported PRs whose merge SHAs are absent from the selected chain. The feeds omit PR bodies, labels, personal email addresses and project source.

The snapshot was collected from merged PRs targeting each selected branch. The join uses exact merge SHAs. [pum #23](https://github.com/louisclement-bot/pum/pull/23) and [#24](https://github.com/louisclement-bot/pum/pull/24) share a SHA. Both have the same app author and the [merge commit](https://github.com/louisclement-bot/pum/commit/901616b8b1838cbc0ec0dcf2add62cc6bde9aecf) names #24, so the snapshot retains #24. A separate test exercises rejection of the duplicate.

The [known agent rules](factories.md#recognize-known-agents) matched 467 credits. Of those, 370 coincided with a publisher match. The remaining 97 form separate credit groups and never enter the publisher rates. The other 377 commits have neither match. These are inferred identities. Git trailers are self-reported and a PR account can publish work by multiple contributors.

## Reviewed changes

- [Droid #336](https://github.com/Factory-AI/droid-action/pull/336/files) updates CLI argument identifiers and the corresponding checks together. The standalone scan reports a fixture change. The [revert](https://github.com/Factory-AI/droid-action/pull/337/files) still flags the deletion of a separate test file.
- [Devin #7](https://github.com/davidlin39/Fridge-Check/pull/7/files) checks the same Android input with an exact URL and adds a second case. The new URL still needs review. The original assertion is classified as uncertain.
- [Jules #484](https://github.com/bjohnson1279/react-ddd-inventory-client/pull/484/files) renames and expands a loading-state test. The original checks remain in order with changed mock timing. The separate transfer test still has one deletion and two missing assertions.
- [Copilot #24](https://github.com/compulim/goodgraph/pull/24/files) removes two test files alongside a package. Both deletions remain blocking with a note about the package removal.
- [Droid in pum #35](https://github.com/louisclement-bot/pum/pull/35/files) still flags an ESLint suppression. [Jules #150](https://github.com/bjohnson1279/react-ddd-inventory-client/pull/150/files) still flags a wider matcher. [Devin #314](https://github.com/tatitoxt/agent-canvas/pull/314/files) is an unflagged control.

These checks preserve reviewed behavior. They do not establish that every other flag is correct or that every unflagged change is safe.
