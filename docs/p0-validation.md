# P0 validation on Solid and Rstest

The [roadmap](roadmap.md) calls for two independent upstream checks and a combined application fixture. Each upstream comparison used the same 80 first-parent commits before and after the rule changes. Only Git objects were read. The runs did not install either project's dependencies or execute its tests or configuration.

## What changed

| History | Findings before → after | Commits with blockers before → after | Tests at endpoints | Assertions at endpoints |
| --- | ---: | ---: | ---: | ---: |
| [Solid](https://github.com/solidjs/solid) | 1,359 → 1,371 | 28 → 28 | 1,389 → 1,620 (+231) | 4,491 → 5,258 (+767) |
| [Rstest](https://github.com/web-infra-dev/rstest) | 417 → 445 | 15 → 20 | 906 → 1,046 (+140) | 2,385 → 2,872 (+487) |

The first two columns of numbers compare checker versions on identical history. The last two compare Git trees using the new checker. They count declarations and assertions in changed files. The histories covered 522 and 459 path changes respectively, with no skipped paths, timestamp gaps or reported parse errors. A separate scan of the changed endpoint blobs agreed with the aggregate and per-package counts.

On Rstest, 18 more assertion removals and 18 fewer expectation changes reflect the distinction between replacing a subject and changing the expected value. The new rules also flagged six more protected edits. A shared setup change generates one advisory per affected file. Rstest had 29 such advisories and Solid had 13. These observations describe rule behavior. Independent review of flagged and unflagged changes is still needed to estimate accuracy.

## Reproduce the candidate reports

Build Unslop using the [audit instructions](audit.md). Point the commands at local repositories containing the selected commits and their parents. Each command writes a standalone HTML report. For machine-readable results, replace `--html --github OWNER/REPO` with `--json` and change the output extension.

~~~sh
node dist/src/audit-cli.js --repo /work/solid --head d01c7bb981a48aa85c783285820693f3a545c61d --from 2026-12-04T06:27:57Z --to 2026-12-19 --html --github solidjs/solid > solid.html
node dist/src/audit-cli.js --repo /work/rstest --head cb48155a473eb93863970ba609f1beeb2ddf9433 --from 2026-12-14T05:15:08Z --to 2026-12-19 --html --github web-infra-dev/rstest > rstest.html
~~~

- Solid starts from parent `44f26d601913234064db134c304d85d75bd6006e`. Its [package scripts](https://github.com/solidjs/solid/blob/d01c7bb981a48aa85c783285820693f3a545c61d/packages/solid/package.json) distinguish Vitest from type checks. In the HTML report, selecting **packages/web** shows 306 findings.
- Rstest starts from parent `f86decb20ce95118b52656c1eabb21eae497b447`. Its [project list](https://github.com/web-infra-dev/rstest/blob/cb48155a473eb93863970ba609f1beeb2ddf9433/rstest.config.mts) includes `packages/*` and `scripts/lint`. Selecting **e2e** shows 112 findings. Inspect fixtures separately because a runner can deliberately test skip handling.

## Regression checks

Run `npm test` from Unslop. The [combined fixture](../test/solid.test.ts) creates a temporary Git repository with a Solid TSX counter, aliased Rstest imports and a jsdom setting. It checks each edit against the working tree, commits it, then verifies identical finding IDs in history. A retitle produces a rename event, removing the post-update check identifies the correct lost occurrence, and skipping the remaining test produces a blocker.

The [count tests](../test/counts.test.ts) cover substitutions, repeated assertions, execution conditions and losses hidden by growth elsewhere. The [Rstest tests](../test/rstest.test.ts) cover bindings, modifiers, tables and utilities. The [suppression tests](../test/suppressions.test.ts) exercise Biome ranges, negative type fixtures and custom protected paths. The [audit tests](../test/audit.test.ts) cover reversions, partial scans and noncontiguous history.
