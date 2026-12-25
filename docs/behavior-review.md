# Which behavior would now pass?

A static review shows where a check changed. A replay can show which incorrect result that check used to reject. A separate written requirement can expose a case the old and new tests both missed.

Use Node 24.14 or later in 24.x and Git. From the full checkout, run `npm run build`. For an installed [standalone archive](cli-install.md), substitute `node cli.mjs` for `node dist/src/cli.js`.

## Try all five commands locally

~~~sh
node scripts/review-demo.mjs
~~~

The [demo](../scripts/review-demo.mjs) creates a disposable repository under `reports/review-demo-*`. An age rule initially admits everyone 18 or older. Moving a test from age 18 to 20 hides a potential off-by-one error. The demo runs the original test, changes the test, mutates the rule, generates independent checks and combines the evidence. It then introduces the actual error and exercises the [comparison and trial commands](review-studies.md). All judgments and model usage in that calibration are scripted.

## Start with a plan

~~~sh
node dist/src/cli.js behavior --repo /work/app --base HEAD
node dist/src/cli.js behavior --repo /work/app --base HEAD~1 --head HEAD --json
~~~

The default compares HEAD to the working tree, including untracked changes Git would consider. A supplied `--head` reads committed files only. Plans use Git and static syntax analysis. They never load the target's test runner. Inspect the selected tests and source targets before execution.

**Trust boundary.** `--execute` runs project tests, imported modules and installed dependencies with your local account's access. Use trusted code only. For untrusted contributions, provision a disposable offline environment separately. Unslop does not provide process isolation from the host, a network firewall or a read-only filesystem. Treat reports as private. They can include file names, assertions, input data and actual values.

~~~sh
node dist/src/cli.js behavior --repo /work/app --base HEAD~1 --head HEAD --execute --out behavior.json
node dist/src/cli.js review --behavior behavior.json
node dist/src/cli.js review --repo /work/app --execute --contracts rules.json --out review.json
~~~

For a single pass over trusted work, use the last command with your own requirements file. Omit `--contracts` for mutation testing alone. The combined JSON embeds the full raw findings and the `behavior` and `gaps` receipts. Identical controls and fault runs are shared within that invocation.

The default looks for `node_modules/vitest/vitest.mjs` under the project. Supply `--deps /work/installed-package` for a different existing Vitest 4 installation. Both revisions use **one** dependency tree to hold it constant. The report records the CLI entry hash, installed Vitest version, runtime, platform and available lockfile hashes. Verify the installed tree separately if dependency versions matter.

The runner writes fresh copies in a temporary directory and removes those copies afterward. Use `--scratch DIR` for an existing writable parent if the system temp path contains `#` or `?`. It uses its own Node environment and Vitest configuration, no shell, a limited environment, zero retries, two workers at most and a default 20-second timeout per process. Use `--timeout-ms 60000` for a slower suite. It runs no package installer. No hook, hosted policy or merge gate is enabled.

### What is compared

| | Original implementation | Changed implementation |
| --- | --- | --- |
| Original tests | `oldBase` | `oldHead` |
| Changed tests | `newBase` | `newHead` |

The two diagonal cells are the historical and proposed controls. `old-only-rejection` means the previous tests reject the changed implementation and the changed suite accepts both. `expectations-switched` means each suite only accepts its own implementation. Either can reflect a legitimate requirement change. `new-only-rejection` can be the signature of a new regression test. Inspect the actual assertion and requirement.

For mutation testing, both suites face **the same edit to the changed implementation**. The original baseline and both suites on unchanged head code must pass. The changed tests must either pass on the baseline or reject it with a reproducible assertion. Both suites must preserve their own test identities across runs. A test run capable of supporting a finding is repeated in a fresh directory. Identical inputs within the command reuse the repeated observation. A failure needs an assertion stack frame in a selected test body. Failed `.resolves` and `.rejects` checks count too. Vitest 4.0 sometimes reports them without a line from the test, and those stay inconclusive. Errors in setup, timeouts, unstable repeats, missing results, different test discovery, pending tests, duplicate full names and empty selections cannot establish a loss. The CLI records the reason where available.

| Trial result | Old suite | New suite |
| --- | --- | --- |
| `lost` | Rejects the fault | Passes |
| `retained` | Rejects it | Rejects it |
| `gained` | Passes | Rejects it |
| `survived` | Passes | Passes |
| `inconclusive` | A comparable observation is missing | Check the run details |

A loss establishes a difference for the selected tests and artificial fault. Equivalent mutants and intentionally retired behavior are possible. A passing matrix or a short mutation list cannot certify full coverage.

### External snapshots

For a changed `__snapshots__/name.test.ts.snap`, Unslop looks for the sibling `name.test.ts` and matches a named key to one enabled, literal registration on both revisions. It recognizes an unambiguous direct snapshot assertion and can flag a literal function input that disappeared from the expected output. It leaves a missing owner, duplicate name, computed key, table or uncertain ordinal unresolved.

The local plan includes the owner even when its test source did not change. A specified `--file` still limits execution. When implementation code also changes, the protected worker exchanges the snapshot with the tests and repeats each of the four comparisons. A greeting changed from “Hello, Ada” to “Hello” can switch expectations in both directions, just like an intentional change to “Welcome, Ada”. Review the missing name and intended behavior. A replay alone cannot establish intent or provide independent coverage.

### Mutation completeness

The `completion` object in local `behavior` and `gaps` reports lists distinct eligible candidates, selected trials, omitted candidates, attempted trials, conclusive trials and pending candidates. Pending means eligible minus attempted. An attempted timeout is inconclusive. A failed control leaves the mutation pending. Reasons include a fault limit, a single requested fault, unavailable controls, incomplete scope and timeouts. The 2,000-candidate safety cap per module makes the eligible count a lower bound when `candidate-cap` appears.

`--execute --time-budget-ms 30000` gives a run 30 seconds to start new mutation trials. Controls and a trial already underway can finish after that point. A combined review shares the budget across both analyses. Zero allows controls only. The per-process timeout remains separate. A plan never claims execution, and completion only applies to the analyzed scope and operators. Imported Stryker reports have separate measurements.

### Reproduce one fault

The default budget is six faults for `behavior` and four for `gaps`. Specify `--limit 0` to run only controls, or choose up to 32. Candidate operators include boundary, Boolean, fallback, record selection, ordering, property and string changes. The selection favors subjects and literals in changed tests and direct production imports. To test a particular risk, save a JSON array of exact replacements.

~~~json
[
  { "path": "src/policy.ts", "from": "age >= 18", "to": "age > 18", "line": 1 }
]
~~~

~~~sh
node dist/src/cli.js behavior --repo /work/app --base BASE_SHA --head HEAD_SHA --file src/policy.test.ts --target src/policy.ts --faults faults.json --limit 1 --execute --out one.json
~~~

`line` is optional and one-based. Each replacement must match once in a reachable production target. Explicit edits come first and count against the budget. To isolate a previous trial, repeat the command with the same revisions, dependencies, selection and fault file, plus `--fault-id` and the full ID printed in the result. The ID binds the source hash, exact offset, original text and replacement. A working-tree ID describes the observed state. Commit or preserve the inputs before relying on later replay.

`--file` and `--target` are repeatable, repository-relative paths with forward slashes. Without a file list, Unslop selects changed test files and searches both revisions for additional tests importing the same targets. An explicit file list restricts execution to that list. Read `selection.unselected` and `selection.unscanned` before concluding a replacement check is absent. The automatic selection is capped at 12 files. A larger primary change requires an explicit selection.

The adapter follows literal relative imports, literal TypeScript or JavaScript path mappings and the default `@/` under `src/`, including common JS-to-TS extension mappings. It recognizes test/spec names, test directories and companion snapshots. It resolves each mapped import against the importing revision. Ambiguous mappings leave the run unverified. Browser environments, custom setup files, dynamically computed paths, generated assets, inherited mappings and custom loaders may require a separate project-native run. Missing imports and dynamic loading appear in the scope when recognized. Only selected source graphs are copied. Expect conservative unknowns for unsupported suites. File and graph limits are in [project.ts](../src/review/project.ts).

Changed literal tables and assertion helpers can live outside test directories. When both revisions have verified test callers and the surrounding code is unchanged, the module travels with its tests. If the selected implementation also imports the changed data, or the module contains other edits, `mixedSupport` names the files and the two crossed observations stay inconclusive. Mutation analysis also reports incomplete scope when a selected suite has no known import path to a requested target.

## Find missing coverage

~~~sh
node dist/src/cli.js gaps --repo /work/app --target src/policy.ts --head HEAD
node dist/src/cli.js gaps --repo /work/app --base HEAD~1 --head HEAD --contracts examples/review/boundary.json --execute --out gaps.json
node dist/src/cli.js gaps --repo /work/app --head HEAD --contracts examples/review/boundary.json --case adults.2 --limit 0 --execute
node dist/src/cli.js review --behavior behavior.json --gaps gaps.json
~~~

Use **matching base and head** when combining receipts. The last command requires both reports to use the same comparison. Use `--base HEAD~1 --head HEAD` for both when reviewing a commit.

Without a contract, `gaps` suggests questions at recognizable source locations. Execution can expose a surviving mutant. A survivor alone has no independent oracle. Use an approved requirement to express what should happen. The [age boundary](../examples/review/boundary.json) and [multi-case example](../examples/review/coverage.json) illustrate the complete rule shapes.

Every rule has a unique `id`, a `requirement` and a `subject` with a module `path`, callable `export` and optional property or array-index `select` path. Arguments and expected values are JSON data. An expectation uses `{"returns": value}` or `{"throws": "exact message"}`. Calls may be asynchronous.

| Kind | How cases are produced |
| --- | --- |
| `boundary` | Replace argument `index` with `at - step`, `at` and `at + step`. Supply three expectations. Default step is 1. |
| `null-empty` | Replace that argument with null, then the given empty string, array or object. Supply two expectations. |
| `state` | Execute two or more `steps` in order against the same module instance. Assert after each call. |
| `accounts`, `records`, `order` | Supply `rows` and an array argument `index`. Enumerate distinct permutations up to four records. Larger inputs use original, reversed and rotated orders. Use these rules only if the specified answer should be order invariant. |
| `partial-failure`, `examples` | Supply explicit `rows` with arguments and results, including partial successes or errors. |
| `agreement` | Compare two independently named exports using the same inputs and optional projections. A disagreement leaves the choice of correct module to a reviewer. |

Use `--write-tests NEW_DIR` to inspect the generated Vitest file. Its imports are relative to the project root. To adopt it, review the data and copy the file to the root or adjust its import paths. Use `--case ID` to replay a generated example by ID. The generator caps a run at 256 probes.

`introduced`, `existing`, `resolved` and `met` describe observed checks across versions. `current` is a present failure without a comparable baseline. `inconclusive` means no trustworthy determination. Existing project tests run separately. Only generated checks that first pass on the unmodified implementation can demonstrate a `gap` by killing a fault the existing suite missed. A failing input can expose an existing defect even when all selected project tests pass.

## Keep the review short

~~~sh
node dist/src/cli.js review --repo /work/app
node dist/src/cli.js audit --repo /work/app --since 30d --json > history.json
node dist/src/cli.js review --input history.json --repo /work/app --top 5 --out priorities.json
~~~

Use a full saved audit or evidence report. Supplying the corresponding local repository enriches a saved history with syntax and deletion context. The default shows up to five items. Set `--top` between 3 and 5. The queue never pads with weak evidence.

For eligible historical test changes, `plan` contains the CLI arguments for planning an isolated replay in the reviewed repository. The text view shows a command for simple paths. Inspect the plan and any coverage outside the selection before using `--execute`. A combined review without discoverable tests or supplied requirements falls back to static evidence with a warning. A reproduced loss includes the original assertion location and text.

Reproduced effects come first. The queue groups duplicate checks, attaches matching fault and generated test IDs, and takes one static lead per historical commit. It lowers the priority of recognized local mocks, React setup, ordinary callbacks, environment fixtures and retained object fields. A test that only adds object input fields and keeps the original assertions gets an `expanded-input` annotation. Check that the old scenario still matters and the new inputs preserve it. Environment restoration and extra object fields still matter. A possible retirement requires a retirement subject and deletion of the corresponding source and test files. Other files in the same commit keep their usual priority. These are review heuristics. The original severities, declarations and audit exit codes remain intact.

The JSON includes all review groups, counts, contextual categories and a fingerprint of the raw report. Keep the saved inputs alongside the output. Live review includes its raw report. Fingerprints detect changes to data and do not authenticate a reviewer or a machine. All five commands are advisory. Exit 0 indicates a completed command, including a report with losses or inconclusive observations. Invalid inputs or command errors exit 2. `--out` creates a new private file and refuses to replace an existing path.
