# Anti-slop line · v0.4.9

A merge controller, session broker and two protected observers for one private TypeScript repository. The controller freezes a decision before routine review. It requires a human for every merge through Phase 3. A fresh installation starts at Phase 0 in measurement mode.

[Design](anti_slop_line_design_note_v0_4_9.md) · [Independent review](anti_slop_line_review_v0_4_9.md) · [Vercel and Supabase](docs/hosting.md) · [Installation](docs/installation.md) · [Operating guide](docs/operations.md) · [Inspection and oversight](docs/inspection.md) · [T1–T12 evidence](docs/acceptance.md) · [Retained results](acceptance/v0.4.9.json)

## Check a change before merge

[Unslop check](docs/check.md) compares two snapshots of a JavaScript or TypeScript project, including unchanged files that lose their last importer. It combines test and configuration protections with findings about dependencies, dead code, copied functions, unfinished implementations and error handling. The default scan needs Git and a built Unslop CLI. It runs no project code or model.

~~~sh
npm run build
node dist/src/cli.js check --repo /path/to/project --typed --out change.json
node dist/src/cli.js review --input change.json
~~~

The default comparison runs from `HEAD` to the working tree. In CI pass the merge base and proposed SHA with `--base` and `--head` and propagate the exit code. Open blockers return 1. An invalid or incomplete check returns 2. Use `--advisory` to try the added rules while retaining the existing evidence blockers. See the [rules](docs/check.md) and [pull request workflow](examples/check-pr.yml).

Pull requests into Unslop’s `main` branch must pass [Unslop change check](.github/workflows/unslop.yml). GitHub Actions builds the checker from the base commit and compares the proposed commit with the merge base using `--typed`. Open the job’s **Check the proposed change** step to see findings. Advisories alone allow the merge. Blockers and incomplete checks stop it.

A separate [Tests](.github/workflows/tests.yml) workflow runs the format check, lint and test suite on the proposed change merged into its base. It runs proposed code, so it has read-only access and shares nothing with the trusted checker.

## Discover issues without a model

Run [Unslop discovery](docs/discovery.md) at a Git commit. It learns patterns, follows context across calls and generates differential, property, metamorphic and state checks. The default invocation analyzes source and plans examples. On a trusted checkout, add `--execute` to run isolated function examples.

~~~sh
npm run build
node dist/src/cli.js discover --repo /path/to/project --scope src --execute --llm off --out discovery.json --html discovery.html
~~~

The report separates selected functions, repeatable calls, ordinary returns, lines and branch outcomes. Discovery tries up to 12 extra coverage-guided property cases per target. Use `--mutations 0` to measure the initial cases alone. For trusted code, `--cross-scope` follows local imports beyond the requested scope and `--full-modules` allows complete local modules to run their initialization when extraction fails.

Each lead includes the observed behavior and the assumption to check. Optional `--llm assist` or `--llm follow-up` writes separate notes against saved findings.

## Verify behavior and measure review value

Start with [the local verification guide](docs/behavior-review.md). `behavior` compares the original and changed tests on both implementations and replays the same artificial faults. `gaps` generates Vitest checks from explicit requirements. `review` groups duplicate signals and presents up to five priorities. The [measurement guide](docs/review-studies.md) covers `compare` for matched tasks and `experiment` for blinded three-arm reviews.

~~~sh
npm run build
node scripts/review-demo.mjs
node dist/src/cli.js review --repo /path/to/project
~~~

The demo uses disposable Git history, the installed Vitest runner and scripted reviewers. It makes no model calls. For a project, start with `node dist/src/cli.js behavior --repo /path/to/project`. Review the plan before using `--execute` on trusted code.

## Check evidence locally

The [standalone CLI](docs/cli-install.md) includes `check`, `audit`, `evidence` and `evaluate`. Use a [shared profile](docs/evidence.md#shared-profiles) to apply the same protected paths in local checks and history reports.

Use the [standalone evidence command](docs/evidence.md) to compare a Git base with files on disk, including untracked files. It needs no product build, policy, spec, service, or hook installation. Build Unslop once with Node 24 and its dependencies installed.

~~~sh
npm run build
node dist/src/evidence-cli.js --repo /path/to/project --base HEAD
node dist/src/evidence-cli.js --repo /path/to/project --base HEAD --file src/math.test.ts
~~~

JSON goes to stdout and guidance goes to stderr. Exit 1 means at least one blocking finding still needs a fix or a reason. This local check has no merge authority. The guide covers declarations, private review logs, and [optional hooks for Claude Code, Codex and GitHub Copilot](docs/evidence.md#optional-agent-hooks).

[Unattended pipelines](docs/evidence.md#unattended-pipelines) can run the CLI in a fresh CI clone and use its exit code to decide whether to continue. Pass `--protect GLOB` for each additional path pattern, such as `'**/{prompts,scenarios}/**'`. The same option works in history audits.

## Audit committed changes

For the public trials, see [validation and remaining evidence](docs/validation-followup.md) and the [retrospective comparison against change size](docs/retrospective-size.md).

Use the [history audit](docs/audit.md) to see which commits introduced evidence findings and which signals were still present at the end of a period. Run this from the built Unslop checkout.

~~~sh
npm run --silent audit -- --repo /path/to/project --since 2d
npm run --silent audit -- --repo /path/to/project --review --top 10 --html > week.html
npm run --silent audit -- --repo /path/to/project --since 8w --flow --summary > weekly.json
npm run --silent audit -- --repo /path/to/project --review --progress --cache-dir /private/audit-cache --summary > week.json
npm run --silent audit -- --repo /path/to/project --from 2026-12-11 --to 2026-12-12 --html > audit.html
~~~

The audit reads local first-parent history and compares every commit with its first parent. It also shows [net changes between the endpoint trees](docs/audit.md#net-change-and-historical-events). The offline HTML report filters by area, time, author, commit, file, test, rule, severity and status. Use `--json` for data or `--all` for complete text. A completed audit exits zero by default. A flag calls for review and does not block a merge.

Use [weekly flow](docs/flow.md) to see how much code survives, which debt signals were removed and where product changes landed alongside weaker tests. Add `--flow` to an HTML audit for a factory filter. Use `--summary` with any full audit for compact JSON. This output includes local identifiers.

For [project feedback](docs/feedback.md), run `npm run pack:feedback` to produce `reports/feedback-kit.zip`. Recipients can compare two checker builds offline, review a sample privately and return aggregate counts without sending their source or commit details.

Both local commands support [Solid, Rstest and Biome](docs/evidence.md#solid-rstest-and-biome). The [roadmap](docs/roadmap.md) links to regression cases and [reproducible upstream audits](docs/p0-validation.md).

For large histories, [reuse analysis and request an aggregate report](docs/audit.md#repeat-a-large-audit). Check [measurement definitions and landing sets](docs/measurement.md) before comparing rates. The [outcome report](docs/outcomes.md#compare-signals-with-change-size) separates CI failures from production incidents and scores predictions on later landings.

Use [weekly review](docs/weekly-review.md) to rank distinct commits, inspect possible migrations separately and compare periods. Pass `--after` with the previous head and `--head` with the current one for a repeatable range. The [evaluation guide](docs/evaluation.md) covers blind review and equal-time comparisons. The [P1 validation notes](docs/p1-validation.md) record the pinned replays and limits.

## Prioritize committed changes for review

The optional [change tokenizer](docs/token-changes.md) ranks Git changes using code, tests, paths, commit text and recent history. It runs locally with a fixed scoring rule. Unslop’s evidence checks and merge policy are unchanged.

On **278,844 PRs in 386 held-out projects**, 10,075 PRs had a public report linking them to a failure within 30 days. Under the same per-project limits of 10% of PRs and 10% of changed lines, each method selected 28,055 PRs. The change tokenizer reached **1,976** linked cases, versus **1,651** for Unslop findings alone and **1,904** for findings plus volume and file mix. The gain over the stronger ranking was 0.71 percentage points of recall (95% interval −0.03 to +1.44). This missed the [prespecified threshold](benchmarks/renew-protocol.md).

Overlapping BPE patterns reached 1,742 cases, compared with 1,669 for BPE token counts. Adding code patterns to a richer score showed no clear advantage over simpler counts. Use the ranking for optional review triage. A low score cannot certify a PR or identify its author.

An [earlier evaluation on 212 projects](docs/token-defects.md#independent-test-on-212-repositories) tested the previous edit rule. It also missed its decision threshold. Those 212 projects became development data for the new rule and were excluded from the new test.

~~~sh
npm run build
npm run --silent rank:changes -- --after "$(git rev-parse HEAD~20)" --percent 10 --line-percent 10
npm run --silent rank:edits -- --after "$(git rev-parse HEAD~20)" --percent 10 --line-percent 10
npm run --silent rank:tokens -- --after "$(git rev-parse HEAD~20)" --top 5
npm run --silent rank:tokens -- --after "$(git rev-parse HEAD~20)" --effort --percent 10 --json
~~~

Use Node 24 and a Git build that accepts `git --no-lazy-fetch --version`. The Git commands read local objects, so any partial clone must already contain the required history and blobs.

Use a full first-parent base SHA from the target project with `--repo DIR`. Scores indicate review order within a project. The [saved results](benchmarks/results/README.md) include totals for every ranking and project. The [benchmark guide](benchmarks/README.md) explains how to reproduce the comparisons, including the tokenizer-only rules and the BPE study.

For raw subword IDs and overlapping 2–4 token windows, run `npm run pack:bpe` and pipe UTF-8 text to `node reports/token-defects/bpe.mjs --windows`. The [standalone BPE tokenizer](docs/token-changes.md#inspect-the-bpe-tokens-directly) also accepts unified diffs. It uses `o200k_base` with no classifier.

The [change tokenizer](docs/token-changes.md) groups each operation with its two neighbours. It remembers which hunk locations changed an operation in the previous 128 landings. The tool and its editable example both run locally. Run `npm run pack:changes` to build `reports/token-defects/rank-changes.mjs` and `reports/token-defects/tokenizer.html`. The example shows words, roles, overlapping windows and the pieces of a score. After replaying the benchmark, run `npm run view:renew` to build the offline comparison in `reports/token-defects/changes.html`.

The [edit command](docs/token-defects.md#try-the-edit-tokenizer) counts changed operations, new name fragments and terms in files with test-like paths. The example fills up to two review slots while limiting their combined size to 10% of the changed lines. Run `npm run pack:edits` to make `reports/token-defects/rank-edits.mjs`. It needs only Git and Node 24 at the destination. Pass `--json` for score contributions and input limits.

The [in-memory tokenizer](docs/token-defects.md#use-the-tokenizer-directly) is available from the same file. Import `tokenizeCode` for words and token roles, or `createEditTokenizer` for a sequence of unified diffs. The latter returns counts, review scores and warnings for ambiguous test paths. [Select reviews from those results](docs/token-defects.md#allocate-a-review-queue-without-git) with `selectEditReviews`.

For the fitted patch score, run `npm run pack:tokens` in Unslop. Take `reports/token-defects/rank-tokens.mjs` to a machine with Node 24 and Git. From any target repository, run `node /path/to/rank-tokens.mjs --after "$(git rev-parse HEAD~20)" --top 5`. The file includes the weights and needs no package installation at the destination.

For the [history experiment](docs/token-methods.md#try-the-history-tokenizer), `npm run --silent rank:history -- --context "$(git rev-parse HEAD~20)" --after "$(git rev-parse HEAD~5)" --top 2` ranks five changes with 15 earlier changes as context. `npm run pack:history` packages that command separately.

## Compare software factories

Add `--factories` to [compare factory output over time](docs/factories.md). A `Factory: build-team` trailer on a landed commit is enough. Versions are optional. For existing history, combine a private `--factory-map FILE` with exported GitHub PRs or CI records. The audit can distinguish a shared publisher from a known factory without access to the factory's source or runtime.

Use [`--known-agents`](docs/factories.md#recognize-known-agents) to recognize Factory Droid, Devin, Google Jules, GitHub Copilot and Claude from Git co-author credits. Add `--github-prs FILE` to match PR publishers by merge SHA. The [six-repository regression benchmark](docs/factory-benchmark.md) checks both sources and replays reviewed code changes.

~~~sh
node dist/src/audit-cli.js --repo /work/project --since 8w --factories --html > factories.html
~~~

Start with `--attribution-only` to check how many landings can be assigned and whether reporting has changed. The full comparison shows raw and matched rates, distinguishes new conditional tests from possible losses of coverage and checks for sustained shifts. These signals are advisory.

Use [independent outcomes](docs/outcomes.md) to compare test weakening, other blockers and changes without blockers over equal follow-up periods. Find review leads in later Git messages with `--git-outcomes` and in [exported GitHub PRs and issues](docs/github-export.md) with `--github-outcomes FILE`. Supply reviewed fixes, regression reports, incidents or rollbacks with `--outcomes FILE`. The audit withholds precision and recall when defect assessments are incomplete.

## Host a measurement line

Follow [the hosted deployment guide](docs/hosting.md) for a dedicated Vercel container, Supabase PostgreSQL and two private GitHub Actions observers. The hosted entrypoint accepts only `measure`. It can start with a real maintainer key before a reviewer or App is enrolled. GitHub deliveries and observer identity checks have their own audit records. A signed threshold starts the baseline clock.

The [rehearsal exporter](scripts/rehearsal.mjs) produces three clean seed trees locally. The [setup helper](scripts/hosting.mjs) verifies the linked project and keeps credentials outside Git. Opt in to a digest-pinned Vercel Sandbox builder only after testing the enrolled environment. The [self-hosted service](docs/installation.md) remains available for local fixtures and later phases.

## Try it locally

Use Node.js 24.14 or later in the 24.x line, npm and Git. Run from the repository root. These commands use local fixtures. They require no GitHub installation or product credentials.

```sh
npm ci --ignore-scripts
npm test
npm run line -- policy --policy examples/policy.yaml
npm run line -- spec --spec examples/invoice.yaml
npm run line -- replay --policy examples/policy.yaml
npm run line -- stats
npm run line -- help
```

The replay checks a fixed set of planted shortcuts and clean changes. The statistics command reproduces the proposed thresholds and pass chances. The example IDs, workflow revisions, worker digest and reviewer roster are fictitious. The sample invoice scenarios are public test data.

## Reproduce the acceptance run

Use a local Linux Docker engine with enough space for Node, the pinned npm toolchain and PostgreSQL. The build needs access to the image registry and package sources. Candidate processes and the example builder run with networking disabled. The SQL fixture uses a new database in a temporary container and a random loopback port. It removes the container on exit.

```sh
npm run verify
npm run verify:report -- reports/latest.json
```

- `npm test` compiles and runs the local suite with embedded PostgreSQL, Git repositories, signed requests, mock GitHub responses and HTTP endpoints.
- `npm run test:integration` runs the container fixtures and isolated PostgreSQL path. It writes `reports/integration.json`.
- `npm run verify` checks formatting, runs ESLint, builds, executes both suites and writes `reports/latest.json`. Add `-- --release` to update the retained release result.
- `npm run verify:report` compares the retained input manifest with the current files. This checks consistency. It cannot certify an untrusted report.

The case index includes the expected limiting rule, test ID, outcome and a digest. Two checks run with both embedded and external PostgreSQL. The report counts both executions. The suite uses real TypeScript, Vitest, StrykerJS, ESLint, Prettier, dependency-cruiser, Knip and jscpd on a disposable product.

**Local acceptance cannot approve a pilot.** The tests substitute GitHub API responses, signed fixture tokens, synthetic reviews and controlled clocks. T11 still requires the enrolled builder account and equivalent private fixtures. T12 needs a human rehearsal of blinding. Real CI cost, service availability, review burden, deployment history and clean release days come from the pilot.

## How one change travels

1. The maintainer signs the intent and records the author and sponsor. A stable change ID owns the sampling draw, retry history and costs.
2. The broker exports the approved base, symbols, work and edit rules into a disposable session. It accepts a list of changed files after the session stops. It writes the branch, title and PR. An ordinary human PR follows a separately identified route.
3. The App reads the current PR, base and prospective merge tree. The controller classifies the diff, reserves a plan and dispatches the protected CI workflow.
4. The build observer checks out immutable objects on the trusted host. It runs checks in fresh guests and hashes the finalized bytes. A separate protected workflow retrieves the artifact by digest and runs private cases outside the app process.
5. The record service checks the observer’s GitHub OIDC identity, dispatch, attempt, check run, challenge and batch. PostgreSQL retains append-only observations. The controller independently reconciles the attempt and all job pages.
6. The controller evaluates the active policy. It requires evidence approvals and records what would happen without routine review. On the serialized landing path it verifies live reviews, source restrictions, base and tree again before the App publishes success and squashes. A separate deployment path retains its own release hold.
7. The ledger carries release outcomes, intervention and escape history, blind controls, oversight, appeals, signed clearance and promotion attempts. A missed control or overdue audit affects the corresponding classes. A merged shortcut pauses ordinary landings through repair and a sweep for copies.

## Implementation map

| Area | Entry points |
| --- | --- |
| Signed commands, webhook and reconciliation | [CLI](src/cli.ts) · [HTTP service](src/service/server.ts) · [operations](src/service/operations.ts) · [controller](src/service/controller.ts) |
| Hosted measurement | [Runtime](src/service/runtime.ts) · [baseline profile](src/service/measurement.ts) · [transfers](src/records/transfers.ts) · [Sandbox](src/sandbox.ts) |
| Configured authority and evidence | [Policy](src/policy.ts) · [contract](src/records/contract.ts) · [OIDC](src/records/identity.ts) · [PostgreSQL](db/001_line.sql) |
| Write-time isolation | [Broker](src/broker.ts) · [builder](src/builder.ts) · [feedback](src/feedback.ts) · [product rule templates](deploy/product) |
| Deterministic checks and behavior | [Diff](src/analysis/diff.ts) · [supervisor](src/worker/supervisor.ts) · [holdouts](src/worker/verify.ts) · [mutation](src/analysis/mutation.ts) |
| Maintenance | [Selector](src/trim/selector.ts) · [decoys](src/trim/decoys.ts) · [probes](src/inspection/probes.ts) · [replay](src/inspection/replay.ts) |
| Decisions and oversight | [Verdict](src/line/verdict.ts) · [controls](src/line/controls.ts) · [timers](src/line/schedule.ts) · [statistics](src/line/statistics.ts) · [metrics](src/line/metrics.ts) |

## Installation choices

The supported landing path uses strict, current PRs and one App writer. A native merge-group event pauses this installation. The example begins with `full` history, five reviews for a capped placement, a 45-minute execution lifetime, pre-merge sampling, release at merge and exceptional recovery disabled. Missing history selects `snapshot`. A switch to `snapshot` is permanent. The example does not register a catch-rate threshold, promote a class, grant access or enable landing.

The supplied worker targets npm, TypeScript, Vitest and a process that accepts one JSON request on stdin and returns JSON on stdout. Adapt the protected image, tests, framework inventory and private adapter to the pilot product. A builder or advisory model must be supplied separately. The line never grants a model a merge credential.

## License

Unslop is licensed under the [BSD 3-Clause License](LICENSE).
