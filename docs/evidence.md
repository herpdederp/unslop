# Check evidence on a working tree

For a whole-project scan, [use `check`](check.md). It combines these evidence protections with new dependency, dead-code, duplication and implementation findings. It also accepts a pinned candidate commit for CI. Keep using `evidence` for selected files, coverage and editor hooks.

Run this from a trusted Unslop checkout using Node 24.14 or later in the 24.x line and a recent Git with `--no-lazy-fetch` support. Install dependencies and build **Unslop** once. The checker parses changed files without a target build, roster, spec or service. It invokes Git, so use a checkout with trusted Git metadata. A Git worktree whose `.git` is a file works too. For agent-written changes, see [Unattended pipelines](#unattended-pipelines).

~~~sh
npm ci --ignore-scripts
npm run build
node dist/src/evidence-cli.js --repo /work/project --base HEAD
node dist/src/evidence-cli.js --repo /work/project --base main --file src/sum.ts --file src/sum.test.ts
~~~

`npm run --silent evidence --` and `npm run --silent line -- evidence` accept the same arguments. Use the direct Node entry point for quick feedback. Choose `HEAD` to check uncommitted work. For an entire task use its starting commit or merge base. Using a moving `HEAD` after committing can miss work already on the branch.

The command compares Git's base blobs with disk, so it sees the final content of staged and unstaged work, deletions and non-ignored untracked files. A staged change reverted on disk will be absent. A file that left the index counts as deleted when an ignore rule hides its copy on disk, since the next commit will not hold it. A repository or linked worktree inside the tree is left out. Check it from its own checkout.

Each `--file` selects one file, present or deleted, by a path relative to the repository root or an absolute path inside it. The path is literal, never a glob. Omit the flag to include every changed path. To verify a possible move or loss of checks, the scanner may also read other changed tests and their changed local imports. Only selected paths contribute to the report, counts and log.

- A Windows short name or a link that leads to the checkout selects the same file. A deleted file is found only by the long names of the directories inside the tree.
- Another letter case selects the file where Git's `core.ignorecase` is set for the checkout. The file system is not probed. For a deleted file this covers ASCII letters only. Where the tree tracks two names that differ only in case, the check takes the one spelled like the file on disk.
- A move that changes only letter case can select both spellings. Working-tree checks and history audits compare the setup on both sides, even when the test file itself is unchanged. Use the branch check to see findings on all destinations of a split.
- A file that stands where the base had a directory is checked as a new file.
- Exit 2 follows for a directory, a path outside the checkout or behind a link inside it, a file over 16 MiB, a missing path that was a directory at the base, and a file inside a nested repository, linked worktree or submodule.

For changes already committed, use the [history audit](audit.md). It runs the same standalone rules against each commit in a time window.

## Coverage of changed lines

Run your tests with coverage first, then pass an LCOV or Cobertura report to the checker. For example, to inspect a branch from its merge base, run the following from the application checkout with the standalone CLI installed.

~~~sh
unslop evidence --repo . --base "$(git merge-base HEAD origin/main)" --coverage coverage/lcov.info
unslop evidence --repo . --base origin/main --coverage coverage/cobertura.xml --coverage-revision "$(git rev-parse HEAD)" --json
~~~

`patchCoverage` counts instrumented lines inside added or replaced ranges of JavaScript and TypeScript source. It includes untracked source files and respects `--file`. It excludes test files, declaration files, unchanged lines and deleted lines. Multiple runs covering one line count once. Inspect `files[].uncovered` for current line numbers. A project with 99% overall coverage can still have zero hits on every line in this patch.

The optional `--coverage-revision` takes the full commit SHA recorded by your test job. Supply it only for a committed run. Unslop checks it against HEAD and checks the working tree for source or test edits. For uncommitted work omit the flag. The checker rejects reports older than a selected changed source or test file. Timestamps alone cannot prove the origin of a report. Generate fresh coverage after any test, dependency or configuration change.

Use repository-relative filenames or absolute paths inside this checkout. Cobertura source roots must resolve unambiguously. Report paths are interpreted relative to the invocation directory. Keep reports ignored by Git or outside the repository. Reports over 64 MiB, invalid reports and stale reports give `unknown`. When only some files have usable line data, the result is `partial`. Both states have a null percentage. An uninstrumented line has no measured hit count. This advisory comparison never changes exit status, grants independent evidence or runs the target.

## Mutation testing on changed lines

Use a fresh Stryker JSON report to see where a line ran but a small change to its behavior still passed the tests. The two inputs are independent.

```sh
unslop evidence --repo . --base origin/main \
  --coverage coverage/lcov.info --mutation reports/mutation/mutation.json
unslop evidence --repo . --base origin/main \
  --mutation reports/mutation/mutation.json --mutation-revision "$(git rev-parse HEAD)" --json
```

`patchMutation.files[].survivingLines` identifies changed lines to inspect. A multiline mutation counts once, at its first overlap with an added line. The report also lists killed, surviving, timed-out, uncovered, invalid, ignored and pending counts. The percentage uses the worker's formula. Divide kills by the total of kills, survivors, timeouts and uncovered mutants. A timeout contributes no kill.

An unavailable, stale or malformed report, missing files, pending work on the patch or a lack of eligible mutations can leave the overall percentage null. Check `status` and the file reasons. Off-patch mutants and test files contribute nothing. When present, embedded source must match the current file after normalizing line endings. Use the optional full SHA for a committed run. The same revision, freshness, file size and path restrictions apply as for coverage.

This local command reads reports without running Stryker. Its measurements are advisory. They leave finding IDs, exit status and the hosted worker's signed evidence unchanged.

## Shared profiles

Keep a JSON profile in a trusted location outside the repository. Both `evidence` and [`audit`](audit.md) accept the same file. For example, save this as `/private/project.json`.

~~~json
{
  "version": 1,
  "protect": ["test/setup.ts", ".config/lint.json", "**/*-baseline.json"],
  "reporters": ["reportFault"],
  "policyCleanup": {
    "subjects": ["*adopt test standards*"],
    "labels": ["testing policy"]
  }
}
~~~

~~~sh
node dist/src/evidence-cli.js --repo /work/project --base HEAD --profile /private/project.json --json
node dist/src/audit-cli.js --repo /work/project --review --profile /private/project.json --json
~~~

The profile requires `version` and `protect`. The optional fields are `unprotect`, `reporters` and `policyCleanup`. Use a regular file of at most 1 MiB. The checker resolves symlinks and rejects files inside the target worktree, Git directory or common Git directory. Paths follow the same rules as `--protect`. Extra flags extend the profile. Repeat `--unprotect GLOB` to remove a built-in standalone path match. Explicit protections take precedence. Content checks such as changed package scripts and missing assertions still run. Both commands record a `profileDigest` of the effective settings. Array order, duplicate entries and file location do not affect it.

`reporters` lists exact, case-sensitive function or method names. For example, `reportFault` matches both `reportFault(e)` and `monitor.reportFault(e)`. It leaves `reportFaultLater(e)` alone. The same rules apply to the working tree and to later rechecks of historical findings.

`policyCleanup` affects [review ordering](weekly-review.md) only. Either a subject pattern or an exact PR label can match. Subject patterns match the whole subject, ignoring case, with `*` for any sequence of characters. Other characters are literal. Labels use a case-insensitive exact match from the supplied `--github-prs` or factory-map snapshot, keyed by merge SHA. Without that data only subject patterns can match. Keep the profile and any input snapshots with the report.

## Unattended pipelines

Use the standalone CLI as a step between agent runs or before accepting a candidate. The orchestrator needs only the candidate changes and the task's starting commit. No access to the factory's implementation or hook protocol is required.

**Run the authoritative check in CI or the orchestrator.** Save the starting commit SHA before the agent begins. Make a fresh, full-history clone of the pipeline's branch from the remote in an isolated job. Check out the exact candidate commit and keep the clone, checker and job settings outside the agent's write access. A shallow clone missing the base fails with exit 2. Omit `--file` to check the whole change.

~~~sh
node /opt/unslop/dist/src/evidence-cli.js --repo /work/candidate --base "$TASK_BASE" \
  --protect 'pipeline/**' --protect '**/{prompts,scenarios}/**' --json
~~~

Supply each `--protect GLOB` from the trusted caller. Never load the list from the target repository. Quote patterns to keep the shell from expanding them. In `cmd.exe` and npm scripts on Windows use double quotes, because single quotes there reach the program as part of the pattern. Use repository-relative paths with forward slashes, without `./` or `..` components, a trailing `/`, a leading `!`, or a space or quote at either end. Each alternative inside braces follows the same rules. A pattern that breaks them is rejected as invalid input instead of matching nothing. Repeated slashes count as one. The [audit command](audit.md) accepts the same flags.

Write brace choices together, as in `{pipeline,ci}/**`. Both commands exit with code 2 for `{pipeline, ci}/**` because the space after the comma would leave `ci/steps.yml` unprotected. Spaces inside a name are fine, as in `{pipeline,ci jobs}/**`.

Your patterns must match letter case exactly on every platform. Wildcards also match names that begin with a dot, so `pipeline/**` covers `pipeline/.env`. Square brackets form a character set, so `app/[id]/**` matches `app/i/page.tsx` and leaves the folder `app/[id]` unprotected. Put each literal bracket in brackets of its own, as in `app/[[]id[]]/**`. A leading `!` would exclude nothing, so it is rejected. For a path that begins with `!`, start the pattern with `?`.

Each explicitly protected path with changed content gets one blocking `protected` finding, even when patterns overlap, except for [recognized ratchets](#ratchet-baselines). The standalone defaults cover `.claude/settings*` and hook files, including nested settings and hooks. Skill scripts and documentation have no blanket path rule. Use `--protect '**/.claude/**'` to cover the entire directory. The separate protected-line policy retains full coverage. Built-in names match in any letter case, because Windows and macOS hand `Vitest.config.ts` to a tool that asks for `vitest.config.ts`. The working-tree scan ignores file mode changes and normalizes CRLF to LF, so changes to those alone produce no finding.

The same rules apply to untracked files under protected patterns. That includes a file the operating system or an editor leaves there, such as `.DS_Store` or a swap file. The check ignores your global Git ignore file, so list such names in the repository's `.gitignore` or in `.git/info/exclude`.

**Use the CLI exit code to decide what happens next.** Capture the JSON report on stdout for exits 0 and 1. Treat exit 2, a missing report or an unexpected failure as an incomplete check. If the engine ignores exit codes, wrap the command and map the result to the engine's own pass, retry or failure outcome. For example, the [Attractor tool handler](https://github.com/strongdm/attractor/blob/main/attractor-spec.md#410-tool-handler) leaves the mapping of shell exit codes to the implementation.

- With no human reviewer, omit `--declarations` and fail on every blocker. Require exit 0 and `declared: 0` to proceed.
- If declarations are allowed, keep the file outside the agent's write access. Route any report with `declared > 0` to a human, even on exit 0.
- The orchestrator owns the retry limit. A `Stop` caller that omits `stop_hook_active` gets `decision: "block"` each time a blocker remains. Set `stop_hook_active: true` on a repeated stop to receive a message instead. The hook's process exit code does not carry the CLI verdict.

**Treat both CLI and hook results inside the agent's sandbox as feedback only.** The agent can change shared files and checker inputs. Never point a trusted job at an agent-controlled `.git` directory. [Git can execute commands from local configuration](https://git-scm.com/docs/git#_security), including [filter drivers](https://git-scm.com/docs/gitattributes#_filter) during a working-tree comparison. The standalone check grants no merge authority.

## Read the result

Stdout contains one JSON object with `base`, `files`, `counts`, the undeclared `blocking` count, the `declared` count, and `findings`. A finding identifies its path, area, kind, output, severity, ID and recommended action. When present, `line` counts from one on the indicated `side`. A removed assertion points at the base. The same guidance goes to stderr in plain text unless you pass `--json`.

| Exit | Meaning |
| --- | --- |
| 0 | The scan completed with no undeclared blocking findings. Review informational findings and declarations. |
| 1 | Fix or declare the remaining blockers, then rerun the check. |
| 2 | The command could not complete. Inspect stderr for an input, Git, file or logging error. |

**Blocking findings** cover removed or disabled tests, focused tests, removed assertions, recognized matcher widenings, swallowed assertion failures, reductions in known parameter rows or property-test trials, literal subjects of `expect`, new or changed suppression directives, runner interference or settings, built-in protected paths, and configuration fields such as package scripts.

The standalone rules include Oxlint disable comments, Oxlint configuration, `pnpm-workspace.yaml` and named Vitest configurations such as `vitest.unit.config.ts`.

`disabled-test` also covers a test inside a local function that nothing in the file calls, including a function that contains a whole suite. An exported function might have callers elsewhere, and a condition such as `if (process.env.SLOW)` might enable the test in another run, so neither blocks. Check any `test-setup-changed` finding in those cases.

**Informational findings** cover changed expectations and snapshots, ordinary mocks, casts, non-null assertions and `any`, test renames and moves, recognizable test data writes, discarded errors, tests without recognized assertions, added package dependencies, new ES module exports and net growth over 100 lines in a file.

`mock-on-changed-module` blocks when a test mocks a changed export and checks a result from that export. The scanner follows direct relative imports, including aliases, a namespace or a default import. It distinguishes sibling exports and checks explicit properties in simple mock factories. A namespace spy qualifies when it explicitly replaces the implementation and the next statement calls that export for the check. Plain spies, unresolved factories and indirect dependencies stay informational.

`silent-catch` includes empty catches, even with a comment, and inline rejection handlers such as `.catch(() => {})` and `.catch(() => undefined)`. Throwing, returning the caught error, calling a recognized reporter, setting a visible failure state or returning a recognized failure result such as `unavailable(...)` can account for the error. A report inside an uncalled nested function does not count. This is a syntax check. It cannot verify every runtime path or the behavior of a custom function.

`test-file-write` indicates a write to a data-like filename such as `sample.txt` or `data.jsonl` in a test. This syntax heuristic cannot verify the actual destination. Inspect the path. Unknown targets, writes to runner settings and destructive operations such as `unlinkSync` remain blocking where detected. The full line still treats the recognized data writes as runner edits.

`test-env-fixture` highlights changes to an existing application `process.env.*_ARGS` string inside a direct test. The identifier values must change together with matching string checks later in that test. Switches and the rest of the test structure must stay the same. Review the new arguments and expectations together. New assignments and recognized runner controls still block. The full line continues to treat these fixtures as runner edits.

Test and assertion deletions still block when a change removes a package. In a complete scan, when all edits in the same package area are deletions and include the package manifest and source, the finding explains the removal. Check whether another package now owns the behavior and tests. See the [reviewed examples](factory-benchmark.md#reviewed-changes).

Unslop first matches unique parsed test calls with the title removed. Exactly matching test files can move between test paths. Parent suite setup and discovery can change even if the callback is identical. The checker ignores ordinary differences in expression spacing and quoting.

When a file splits, the checker compares the effective hooks on each side. It reads changed relative modules as source without executing them. In a multi-file split it also looks up unchanged relative `.testing` and `.setup` modules from the pinned parent when available. These files supply context and stay out of the changed-file inventory. Reordering names within one import preserves the binding. Changing the export or its source can invalidate the match. A bare import or a used named import can load top-level hooks and mocks. The module can also export fixtures directly or through a local list such as `export { rows as samples }`. An explicit installer must be called once, unconditionally, and register its hooks synchronously.

The comparison follows fixture bindings, including standalone spies, values captured by helpers, and `let` or `var` variables written only inside direct hooks. It checks the data passed to `it.each` as well as the callback. A write outside the hooks prevents verification for setup actions and exported fixtures that depend on the variable. An unused function that changes independent state leaves other fixtures alone.

Unslop compares simple imported factory calls and supported built-ins even when no test reads the result. A fixture can contain nested objects and arrays with allocations such as `{ filters: { ids: new Set() } }`, calls to `Date.UTC`, `String.fromCharCode` with numeric literals or `Symbol`, and `Object.freeze` or `structuredClone` on a fresh object or array literal. The entire initializer, its inputs, the number of calls and their order relative to hook and mock registrations must agree. The checker also compares `fileURLToPath(new URL(".", import.meta.url))` by directory when the decoder comes from Node's URL module. An unrecognized call in another field still prevents a verified move.

A plain class, a simple destructured literal or a type-only re-export can coexist with the hooks. The checker compares the values used by a test or its hooks. It also checks the order of actions that run when a module loads, including bare imports that carry startup code without registering a hook.

If hooks stay in the test, an extracted or inlined `.test-support` or `.test-helpers` file can still supply the same named fixtures and parameter tables. This comparison requires a new or removed support file with no startup actions, matching declarations and the same captured inputs.

A unique enabled test can gain direct, read-only assertions during a split. The actions, setup and original checks must still match in order and at the same execution points. A plain suite can change its title when the test title is unique on both sides and the suite structure still matches. The report counts the new checks separately and still flags self-comparisons and literal assertions. A moved or retitled test may gain expected fields while keeping the old ones. The checker reports the changed shape for review and counts the affected assertion as uncertain. A split compares local functions and their captured inputs. A whole-file rename can retain an intact set of tests across an incidental helper edit.

For extracted fixtures, a local export list can forward a named import from the original module. A function assigned immediately to an existing function property on a fresh plain object can move with the object when the literal, assignment, referenced values and order match.

A unique, enabled test that moves between files with the same checks, hooks, inputs and ordered setup actions can still depend on code the checker cannot inspect. Examples include an unavailable setup import and an opaque initializer that moved with the test. In that case the standalone commands report one informational `test-moved-unverified` event per test. Its assertions count as uncertain. The diagnostic points to the operation to inspect. The separate protected-line comparison remains strict.

One supported split extracts setup into a named, synchronous function in a local helper. Each test file calls it once before registering tests. The function registers the same inline hooks and returns a plain object of local functions and constants. It can also expose mutable hook state through a getter that simply returns the matching variable. Reading that getter inside the test preserves a live read. Destructuring the getter during setup takes an early snapshot and prevents a match. An empty built-in Map or Set can move across a deferred hook registration when all other actions keep their order.

For this split the checker follows a shared assertion through matching calls from active tests. It counts the helper's checks once. A copied but unused helper, a changed captured value, missing cleanup, a second construction or a lost caller can still produce a blocker. Inspect the original and destination hooks and run the affected tests before accepting an uncertain match.

Changed or missing setup actions, ambiguous destinations, changed teardowns, cycles and lost checks still block. An identical test body alone cannot establish that the destination runs the same checks.

A uniquely matched test can lose a check during a move. The surviving checks must appear in their original order at the same points between actions. The report links the loss to its original line.

For positive spy assertions, a call count and an argument list are separate constraints. Adding an argument check to an exact one-call count tightens the expectation. Dropping that argument check loosens it. Changing two calls to one while adding an argument check leaves the comparison uncertain. See [accuracy regression cases](accuracy-regressions.md).

Adding a wildcard argument inside an otherwise unchanged expected array is an uncertain `expectation-changed`. Replacing an existing value with a wildcard can still widen the check. For a deferred field, a new direct equality assertion in the same block can preserve the original check. For example, after changing `tags: { sale: true }` to `tags: expect.any(Function)` in an expectation on `item`, add `expect(item.tags()).toEqual({ sale: true })`. The receiver, field path, expected data and other arguments must match. The check may use a direct `const` binding for the same call argument or follow simple literal checks on other fields. Conditional, unrelated or partial follow-ups do not qualify.

Within one file and suite, a uniquely matched test can also be renamed while adding direct assertions or tightening a recognized matcher. The test must register directly, keep the same callback structure and setup, and preserve the order and number of occurrences of the original checks. For example, replacing `expect(ready).toBeTruthy()` with `expect(ready).toBe(true)` reports a rename and an expectation change. Newly introduced issues, such as an assertion on a literal, still appear.

When every original assertion remains and the test adds more, Unslop also compares the steps that led to those checks. A second scenario can follow the original one, including inside a final callback or before unchanged cleanup. Moving a check past a new assignment, request or timer advance leaves a deletion flag. An unchanged suite guard may remain in place. The checker recognizes a test fixture created by a direct `const` binding to an imported runner's `.extend()` call.

An assertion added before an original step or check must only read values. Property reads, common DOM and Testing Library queries, simple string and array methods and standard value matchers qualify. An `await`, a constructor, a custom matcher, `toThrow` or a call to any other function leaves the deletion flag, because the call could wait, send a request, write state or replace a mock. This also flags harmless calls such as `expect(queue.size()).toBe(0)`. New matcher arguments must follow the same rule. Named callbacks in Testing Library queries and `JSON.stringify` replacers leave the flag because they can run other code. A single check immediately before a tighter matcher may repeat the same direct synchronous function call. This exception assumes that repeating the call is safe. Put other checks after the original ones, or keep the test name.

Two patterns can identify a likely replacement without proving that behavior stayed the same. Both require a unique match in the same suite and report contextual findings.

- A test can hold a mock response in a new local promise, add loading-state checks and release the response before the original awaited step. The old actions and checks must still appear in order. Review `test-setup-changed` for changes to timing and fixture data.
- A test can bind the same function call and inputs to a different local constant, replace a substring check with an exact string and add exact checks for other inputs. Review `expectation-changed` to confirm the newly required output. The original check counts as uncertain.

For a conversion to `.each` or an expanded table, Unslop can match up to 64 literal rows of strings, numbers and booleans with simple named parameters. Each old row needs a distinct match in order, including repeats. Added columns can select a literal input or a branch through strict equality or inequality. A boolean column can also select directly, as in `collected ? combined : first` or `if (collected)`. Writing to an added parameter anywhere in the test prevents a match. Using the parameter as a key in `seen[action] = true` only reads the parameter. For example, a single `send("queue")` can become `send(action)` in a table containing `"queue"` and `"dismiss"` if the original checks still run for `"queue"`. An early return on the queue row prevents this match.

A test can also move a value into a new `const` that the next statement uses once. For example, `const report = await run({ tag, strict: true })` can become `const options = { tag, strict: true }` followed by `const report = await run(options)`. The object may contain only names and literal values. The other supported form gives the original result a new name and then assigns that name to the original constant. The new name must not shadow an enclosing binding. Reading the new constant in an added assertion before its declaration or before the original steps finish leaves the deletion flag. A statement between the two, a changed value or an extra argument leaves the deletion flag. Changes to shared setup, such as a mock factory in the same file, still prevent the match.

Equal test counts alone cannot establish a rename. Unrelated replacements, ambiguous matches, disabled tests, dynamic names and other rewrites can still need review. The checker recognizes common test APIs and matcher patterns, with limited visibility into helper functions, custom runners and indirect configuration.

An assertion can be attributed to a helper called directly by one test in the same file. This includes a helper assigned once in a visible `beforeAll` block. If the test also moves, every old assertion must be present in the uniquely matched helper. A shared helper, a shadowed name or an unawaited async call can leave a removal flag. Review parameter values, setup and execution paths even when all assertions match.

A test without an assertion of its own can check its result through a helper that other tests share. When that test stops calling the helper, `assertion-removed` blocks and points at the original call, even though the helper keeps its assertion. The scanner reads functions in the same file. It recognizes an imported function or a method only by a name that starts with `expect`, `assert` or `should`, such as `expectPaid(order)` or `cart.expectTotal(90)`. Any other test without a check is reported once it no longer runs any code. A test that makes fewer of these helper calls than before gets an informational `test-setup-changed` finding. Weaker arguments, a call inside `try` with an empty `catch`, and an imported helper with a different name still need manual review.

### Property tests and CI settings

For a recognized `fast-check` assertion, the scanner compares literal positive integer `numRuns` settings when the property and other settings stay the same. Going from 1,000 trials to 5 produces a blocking `property-runs-reduced` finding. Going from 1,000 to 2,000 counts as tightening and produces an informational `property-runs-changed` finding. Computed values, spreads, omitted settings and simultaneous changes to other options leave the direction uncertain. The scanner never assumes a default trial count.

For protected CI and runner files, read `review.reason` for the actual setting that changed. For example, a drop in line coverage from 85% to 60% is weaker. Moving from 5 to 10 allowed uncovered lines is also weaker. A change between percentage and count needs review. The comparison keeps each coverage glob separate and also reports literal test discovery patterns, lint rule severities, `passWithNoTests` and changes to common package scripts.

The GitHub Actions check matches simple commands across all changed workflows before reporting a removal. It distinguishes `continue-on-error`, `if: false` and an explicit success fallback such as `|| true`. A move or reorder can leave the same checks in place. Scoped and incomplete comparisons withhold removal claims. Complex shell, dynamic configuration and inherited settings may require manual inspection. Existing path protection still applies even when no weaker setting can be identified. No configuration or workflow runs during this analysis.

Literal Vitest coverage inclusions and exclusions, Jest coverage patterns, and lint ignores are compared as sets. For ESLint flat configuration and JSON overrides, the review names the affected file patterns and any rules added at `off` or `warn`. Check inherited settings and execution order before deciding what a pattern covers.

The built-in protections include `.c8rc`, `.c8rc.json`, `.nycrc`, its JSON and YAML variants, and `nyc.config.js`, `nyc.config.cjs` and `nyc.config.mjs`. The `c8` and `nyc` sections of `package.json` are also protected. The explanation compares literal thresholds, include and exclude patterns, and settings such as `check-coverage` and `per-file`. A stronger setting still follows the protected-file review path. Dynamic settings remain protected without running the configuration.

### Imported checks and test data

When a helper or table changes, `evidence`, `audit`, project `review` and the static portion of `behavior` check the same test consumers. A finding names the export, points at its definition and lists the consuming test scopes. An unchanged test stays out of the changed-file totals. Several callers of the same helper do not multiply its assertion count.

| Change | What to expect |
| --- | --- |
| A test calls an imported helper that changes `expect(value.id).toEqual(7)` to `toBeTruthy()` | `matcher-widened` on the helper |
| `test.each(cases)` keeps its title and the named array shrinks from three rows to two | `parameter-rows-removed` with the old and new counts and unmatched original positions |
| A test loops over an imported table with `for (const price of cases)` and checks each price | Removing a known row from the table can trigger the same finding even when the caller did not change |
| A `for...of` or `.forEach()` loop outside a test registers a test or suite for each row | Removing a known row loses its tests and triggers the same finding. Rows read through `Object.entries()` of a named object have an unknown count. |
| A filter replaces a known loop input | An informational `parameter-rows` finding describes the filter. The scanner does not evaluate the predicate. |
| A checked `.forEach()` input shrinks from three rows to two | Known losses identify the removed positions. A range selected by `.slice(1)` receives contextual review. An empty-argument `.slice()` keeps all rows. |
| A test adds `const v = total(); expect(v).toBe(v)` | A blocking `self-comparison` finding asks for an independent expected value. Repeated calls and getter reads can differ and are excluded. |

The comparison follows named and default imports, local renames, up to four explicit named re-exports and simple local helper delegation. It reads literal `compilerOptions.paths` mappings and `baseUrl` from the nearest `tsconfig.json` or `jsconfig.json`. It never executes imports or compiler plugins. Ambiguous or cyclic bindings encountered during resolution leave incomplete context. Star exports, inherited mappings, dynamic loading and arbitrary callbacks are outside this analysis. Reordering literal rows preserves the cases. A same-size replacement can still lose a boundary case. Check the input values and intent. Unslop reports row positions without printing fixture values.

For a named-file scan, select the changed helper or data module. The scanner reads potential consumers from the base Git tree and accounts for edits to them. Unrelated findings on those consumers stay outside the selected report. In hosted criterion mapping, a test using a changed helper or table no longer counts as independently authored evidence. An ordinary application import alone does not change authorship.

When a loop skips cases with a leading `if (excluded.includes(row.id)) continue`, adding a value to `excluded` can reduce the checks without editing the loop. The scanner also recognizes early returns in `.forEach`, negative membership filters and a literal `Set` with `.has`. It matches known primitive values or a direct property of a literal row. Only a proven reduction blocks. Unknown row counts leave an informational notice. Duplicate exemptions and values absent from a known table do not reduce its count.

### Changes to checks and test execution

A single new `const` immediately before a direct assertion can retain the same check. For example, extracting `const status = response.status` before `expect(status).toBe(201)` preserves the original observation when inlining the read reconstructs the original test. A simple throwing callback and a primitive literal in an argument can also qualify. The setup change stays visible. Reassigned or shared variables, intervening statements, changed matchers, ambiguous registrations and changes to the surrounding test prevent this adjustment.

A literal `toMatchObject({ id: 7, paid: true })` narrowed to `{ id: 7 }` accepts receipts that previously failed. The `matcher-widened` finding names the lost field. Reordering keys preserves the check. Spreads, computed keys, negation and simultaneous changes to the retained values cannot establish this direction.

An immediate `if (!receipt.paid) return` before `expect(receipt.paid).toBe(true)` skips the check in the very case it should reject. The standalone `assertion-bypassed` rule needs a matching local expression and a bare return. An unrelated guard or repeated function call cannot prove a bypass.

A new top-level `process.exit(0)` in a literally configured setup module produces an informational `setup-exits-zero` finding. The scanner reads Vitest and Jest configuration on both revisions, including Jest settings in `package.json`. It can also identify a config that starts loading an existing exit. Dynamic settings and function bodies are outside this check. Independent protections on test files and configuration still apply.

For recognized package scripts and GitHub Actions steps, the protected-file explanation names added selectors such as `--project` or `--testNamePattern`. It omits argument values. Other jobs might cover the excluded tests, so the message makes no estimate of lost tests.

External snapshots can name their owning test or report an unresolved owner. See [snapshot replay](behavior-review.md#external-snapshots) for the replay requirements.

### Error handling and production returns

`assertion-unreachable` flags an assertion after an unconditional exit, on a statically impossible path, or in a local function that is never referenced. It also covers an assertion inside a callback created after the exit, such as `waitFor(() => expect(total).toBe(5))` below a `return`, and a helper call that held the only checks of a test. The finding points to the control flow or declaration. The review identifies the assertion. An ordinary dynamic guard requires context. The inventory still counts the written assertion.

The scanner follows a named promise handler when it can resolve a local function with a quiet exit. A surrounding catch can also suppress a failure inside a synchronous array callback. Deferred callbacks and unknown receivers do not establish that the outer handler caught the error.

`assertion-swallowed` identifies a check whose failure can stop at an empty, logging or simple returning `catch`, a returning `finally`, or a direct rejection handler on a promise matcher. The reported line points to the handler. The review names the affected check's line. A rethrow or ordinary cleanup alone does not trigger it. Complex branches and arbitrary error handlers can require manual review.

`test-only-branch` is informational. It points to a production return selected by a runner flag such as `process.env.VITEST`, `process.env.JEST_WORKER_ID` or a test-mode comparison such as `process.env.NODE_ENV === "test"`. Verify that the test still exercises the intended result. Comments, shadowed globals and a log statement alone do not count.

These are static signals. They cannot establish intent, prove equivalence, or reliably detect hard-coded implementations, complexity or duplication. An empty `catch` can produce a `silent-catch` advisory even when there is no recognized assertion to trigger `assertion-swallowed`. Run the project's own lint, type checks and tests too. The existing `edit` workflow and the full line's approval requirements remain separate.

### Replaying the rename review

`npm test` runs the self-contained rename examples and checks the [126-case review manifest](../test/fixtures/openclaw-renames.json). To replay the real file pairs, set `UNSLOP_OPENCLAW_REPO` to a local OpenClaw Git repository containing the pinned blobs. The [corpus test](../test/rename-corpus.test.ts) also detects `.work/openclaw-output.git` automatically. With neither source available, the blob replay is explicitly skipped. A configured repository with missing objects fails the test. The replay reads committed text offline and never executes OpenClaw code.

After `npm run build`, run just these checks with `node --test dist/test/renames.test.js dist/test/rename-corpus.test.js`. Each changed or uncertain case must retain its own blocking finding. A recognized rename must match the reviewed destination and keep all original checks. The reviewed examples were selected for retained assertions and used to develop the rule, so they cannot estimate accuracy on unseen changes.

## Test and assertion counts

Start with `counts.before`, `counts.after` and `counts.net`. The same fields appear on each entry in `counts.packages` and `counts.files`. They describe changed files with test evidence. A move can subtract a test from one file and add it to another while preserving the assertion. A net change of zero can also hide an unrelated replacement, so inspect the individual findings.

- `tests` counts declarations, including disabled ones. Suite modifiers apply to their children. `disabled`, `focused`, `conditional` and `expectedFailures` can overlap. `runtimeSkips` counts recognized skip calls.
- `counts.assertions` splits the comparison into `preserved`, `added`, `tightened`, `loosened`, `removed` and `uncertain`. Each repeated check has its own occurrence. Changed expected values can require judgment even when both sides have the same number of checks.
- When available, `finding.review` explains the match and gives the subject and line references. A `direct` observation identifies a specific syntactic change. A `contextual` observation needs interpretation, for example when several potential replacements exist. Confidence describes the observation, independently of severity.
- A change in setup, execution order or cleanup can make unchanged assertions uncertain. One informational `test-setup-changed` finding groups affected tests in a file. Inspect the file's `context` for individual scopes.
- `counts.incomplete` marks partial input, parse errors or a changed `.test` or `.spec` file with no recognized tests. `counts.unrecognizedTests` lists those files. Review them manually, because a zero count there does not show that nothing was lost. Check `dynamicTitles` and `dynamicTables` separately for cases that cannot be resolved statically.

## Recognized test imports

The checker follows `test`, `it`, `describe`, `expect` and hooks imported from Vitest, Vite+, Jest, `node:test`, Playwright, Rstest, `bun:test` and Mocha, and `expect` from Chai. It also follows them from a project's own module, such as `./fixtures`, `@/testing/fixtures` or `#fixtures`, when a test file uses the import to register a test with a callback, directly or through `const test = base.extend({...})`. The import has to use a relative path, a `#` subpath, or an `@/` or `~/` alias. An unknown package that exports `test` is not treated as a runner.

Replacing a known runner with a local module produces one blocking `runner` finding for each of the affected names. The tests can look the same while the new module skips them, so check that it still runs them and declare the change.

## Solid, Rstest and Biome

**Solid.** The checker follows assertions inside `createRoot` callbacks in JS, JSX, TS and TSX. The initial DOM check and a check after a signal update and `flush()` occupy different positions. Changing disposal or a shared hook warrants review. In `*.type-tests.ts` and `*.type-tests.tsx`, a new `@ts-expect-error` carries a negative type test label and still requires an explanation.

**Rstest.** The parser recognizes named and aliased imports from `@rstest/core`, unshadowed globals and common `rs` and `rstest` utilities. It checks chained modifiers, mocks, retries and timeouts. The `disabled-test` rule includes focus, conditional execution and expected failures. A new callback-context skip is a separate `runtime-skip` blocker.

**Runner annotations.** An isolated positive per-test timeout on a recognized Rstest or Vitest import is informational. The same applies to a positive literal `test.setTimeout` inside a Playwright test. Dynamic, zero, mixed, suite-wide and global settings still block. Rstest environment and global stubs are recorded as mocks. Direct interference with the process or assertion library, such as assigning to `expect.extend` or `process.env.CI`, still blocks. An ordinary test variable called `expected` or `mockServer` does not count.

**Promise delays.** The standalone evidence check and history audit record a simple wait such as `await new Promise(resolve => setTimeout(resolve, 10))` as informational timing advice under `runner`. The timer must directly call the sole resolver of an expression-bodied arrow function. Its delay can be omitted or an integer literal from 0 through 2,147,483,647. Local bindings for `Promise` or `setTimeout`, extra arguments, other callbacks, dynamic delays and mixed runner edits do not qualify. Check waits for flaky behavior. This exception leaves full-line policy enforcement unchanged.

For Playwright, `test.skip(condition, "reason")` is a runtime annotation. It contributes to `runtimeSkips` under the enclosing scope without introducing a synthetic test. Conditions require review because the checker cannot determine which environments run the check. Recognized unconditional skips and disabled declarations such as `test.skip("title", callback)` block.

`test.fixme` follows the same rules as `test.skip`. A `test.describe` suite counts as a scope, including its `serial` and `parallel` forms and suites without a title. Adding `.skip`, `.fixme` or `.only` to a suite produces one blocking `disabled-test` finding, and its tests count as disabled or focused.

Each `.each` or `.for` declaration counts once. `knownRows` includes inline arrays, readable tagged tables and directly referenced local `const` arrays without writes or unknown uses. A changed imported table contributes its rows once at the export. A checked loop or a loop that registers tests can also produce a row finding, and its rows stay out of `knownRows`. A reduced known count triggers `parameter-rows-removed`. Other table changes produce an informational `parameter-rows` finding. Spreads, holes, mutations and computed inputs leave registration sizes in `dynamicTables`. These counts cannot predict how many cases the runner will execute.

**Biome.** Suppression findings record the rule and scope of `biome-ignore`, `biome-ignore-all` and matching start/end ranges in source comments. A range counts once at its opening line. Unpaired markers are labeled separately. Quoted examples are ignored.

Both commands protect root and nested `biome.json`, `biome.jsonc`, `rstest.config.*` and `rstest.setup.*` files. Supported Rstest suffixes are `ts`, `mts`, `cts`, `js`, `mjs` and `cjs`. When visible in the syntax, the report names changed project lists, discovery filters, setup and coverage settings. The checker never executes the configuration.

- A new static Rstest, Vitest, Vite, Playwright or Jest default export with only optional aliases gets an informational `protected` finding. In a package directory under `packages`, `apps` or `services`, a new config can also have ordinary static settings such as nonempty `setupFiles`. The directory convention identifies a package. It does not establish when the package itself was created.
- Isolated Rstest alias changes can use a top-level `const alias`, a package config wrapper and `join(import.meta.dirname, "src")` imported from `node:path`. Every other part of the parsed file must match. Dynamic paths, spreads and changes to setup or test discovery stay blocking.
- New package TypeScript configs with recognized settings and additions confined to `compilerOptions.paths` are informational. Check inherited defaults and alias precedence. Editing or removing an existing mapping, changing other compiler settings, deleting a config or explicitly protecting it keeps the blocker.
- A new named package manifest can introduce conventional direct test, build, type-check or lint scripts such as `rstest run` and `tsc --noEmit`. Edits to existing scripts, lifecycle commands, shell fallbacks and other protected settings still block.

### Ratchet baselines

Pass `--protect '**/*-baseline.json'` to review upper limits. A recognized file gets one `ratchet` finding with its direction and numeric totals. An increase, a new key or a new list entry blocks even when the total stays flat or falls. An edit that only reduces allowances or removes entries earns a tightening event. An initial value, reordering and unchanged allowances are informational.

Supported shapes include nonnegative safe integers, named counts or byte limits, counts by file, nested rule-to-file count maps, lists of distinct exception strings, arrays of import-cycle paths and named violation records. A bare nested map needs file-like leaf names. Named collections such as `counts` and `byRule` also accept other names. A record can specify a count. Location fields such as line numbers never contribute to the total. For example, changing `{"counts":{"a":4,"b":2}}` to `{"counts":{"a":3,"b":2}}` tightens the total from 6 to 5. A total and breakdown must agree. Unknown units, schema changes, inconsistent totals, duplicate keys, malformed data, deletions and independent built-in path protections retain ordinary protected review. The separate protected-line policy is unchanged.

For custom paths, pass additional globs from the caller.

~~~sh
node dist/src/evidence-cli.js --repo /work/project --base HEAD \
  --protect '.config/lint.json' --protect 'test/setup.ts' --protect '**/*-baseline.json'
~~~

## Explain an intentional change

Save a JSON array outside the target repository. Copy the ID from the report and supply a specific, nonempty reason. For example, a declaration might look like this once you substitute the reported ID.

~~~json
[
  {
    "edit": "<64-character finding ID>",
    "reason": "The obsolete endpoint was removed. Its replacement is exercised in the new contract test."
  }
]
~~~

~~~sh
node dist/src/evidence-cli.js --repo /work/project --base HEAD --declarations /private/reasons.json
~~~

An exact match stays visible with its reason and stops contributing to `blocking`. Changed evidence may need a new ID. The full scan rejects unknown or duplicate IDs and blank reasons. A file scan ignores IDs outside the selected findings so it can share the same file. Always finish with the full scan. A local declaration grants no approval in the merge controller.

## Judge findings on real changes

Logging is opt-in. Choose a private existing directory outside the repository and keep a separate log per project. Use one task name consistently across retries. The checker records blocking, informational and declared findings. The same finding on the same base, checkout and task is counted once. A revised finding may receive a new ID.

~~~sh
node dist/src/evidence-cli.js --repo /work/project --base HEAD --log /private/evidence.jsonl --task invoice-rounding
node dist/src/evidence-cli.js review --log /private/evidence.jsonl
node dist/src/evidence-cli.js judge --log /private/evidence.jsonl --id REVIEW_ID --verdict right --note "The rounding test lost its boundary assertion."
~~~

Use the pending record's `id` for judging. Its `edit` links back to the checker finding. Mark `right` when the reported change is real and merits attention, `wrong` when the finding misreads the change or adds no useful signal. Leave uncertain cases pending. A declaration never supplies a verdict. Review the diff while it is available. The append-only log keeps hashes, relative paths, locations, categories and timestamps. It omits source text, test titles and declaration reasons. Notes are stored verbatim, so keep them free of code or secrets. Log collection pauses at 50 judgments. Existing pending observations can still be reviewed.

The review output also groups results by rule in `byKind`. When the result of a judgment is known, add `--outcome fixed` for a repair with a `right` verdict, `--outcome kept` for intentional code or `--outcome false-alarm` for a misreading with a `wrong` verdict. Judgments without an outcome remain unspecified. The separate `checks` totals cover reports from the [change check](check.md#measure-a-pilot).

## Optional agent hooks

One command, the built `dist/src/evidence-hook.js`, serves [Claude Code](https://code.claude.com/docs/en/hooks), [Codex](https://learn.chatgpt.com/docs/hooks) and [GitHub Copilot](https://docs.github.com/en/copilot/reference/hooks-reference). It recognizes the event each agent sends and replies in that agent's format. The example settings are inert. They do not install themselves.

| Agent | Example | File in the project |
| --- | --- | --- |
| Claude Code | [claude-evidence-hooks.json](../examples/claude-evidence-hooks.json) | `.claude/settings.local.json` |
| Codex | [codex-evidence-hooks.json](../examples/codex-evidence-hooks.json) | `.codex/hooks.json`. Codex skips both hooks until you approve them with `/hooks`. |
| Copilot CLI and VS Code | [copilot-evidence-hooks.json](../examples/copilot-evidence-hooks.json) | `.github/hooks/unslop.json`, or only its `hooks` member in `.github/copilot/settings.local.json` |

For an approved, trusted project, replace the example absolute path in both commands with the built `dist/src/evidence-hook.js` in a trusted Unslop checkout. Use forward slashes in Windows paths. Keep them scoped to that project. By default the finish hook executes the project's installed tooling and scripts with the user's permissions.

Each file names a path on your machine, so keep it out of commits. The checker also protects `.claude`, `.codex` and `.github`. It reports a settings file added after the base as a blocking change unless Git ignores the file. Listing the file in `.git/info/exclude` covers both.

Copilot also runs the hooks in the project's `.claude/settings.json` and `.claude/settings.local.json`. Add the Copilot file only when those hold no Unslop command. With both, every check runs twice.

Set `UNSLOP_BASE` to the task's starting revision before launching the agent. The default is `HEAD`. Optional `UNSLOP_DECLARATIONS` and `UNSLOP_LOG` point to absolute external files. `UNSLOP_TASK` distinguishes tasks in that log.

Two optional hook settings let a caller configure the same checks for a custom harness.

- Set `UNSLOP_PROTECT` to a JSON array of globs such as `["pipeline/**","**/{prompts,scenarios}/**"]`. This preserves commas inside patterns. Invalid JSON or an invalid list produces a hook error message.
- Set `UNSLOP_SKIP_PROJECT_CHECKS=1` to skip lint, TypeScript and Vitest at finish. The evidence check still runs on every changed file. With the default settings, missing tools count as failures.

The hook uses the existing event formats. For a custom harness, send `{"hook_event_name":"Stop","cwd":"/work/project"}` to check the whole task. A timestamp together with `tool_result` or `stop_reason` selects Copilot's reply format. Omit those fields for the standard blocking reply.

- The edit hook is `PostToolUse`, or `postToolUse` in Copilot. The examples subscribe to specific editors. A custom caller can send any nonblank `tool_name`. The hook looks for `file_path` or `path` in the arguments, or for the file headers of a patch that begins with `*** Begin Patch`. It checks the named files, and only that check can block. A custom harness must pass the edited file as `file_path` or `path` to get a blocking reply. A call that names no file inside the checkout, such as a shell command or a directory search, has every change checked and gets the findings as advisory context. So does a patch that names a file the check refuses next to one it accepts, unless an accepted file already blocks. If that wider check fails, the reply keeps the findings for the accepted files. A file in a nested repository, linked worktree or submodule is not inside the checkout. The hook checks it when that checkout is the `cwd`. The hook gives feedback after the write and cannot undo an edit.
- The finish hook is `Stop`, or `agentStop` in Copilot. It checks every change against the base, including work done through shell commands. By default, when files changed, it also runs `npm run lint`, the project's installed TypeScript CLI with `--noEmit --incremental false`, and [Vitest](https://vitest.dev/guide/cli) with `run --changed <resolved-base>`. The direct local binaries avoid downloads. A deletion or a change to the package manifest, npm lockfile, Vite, Vitest or TypeScript config selects the full suite. Each product check has a five-minute limit.
- A blocker or failed project check asks the agent to continue. A repeated stop with `stop_hook_active: true` checks again and surfaces remaining problems to the user. Hooks provide local feedback and do not enforce a merge policy.
- Copilot has no blocking reply after an edit. The findings reach its model as context added to the tool result. At a repeated stop the command exits with code 2, which Copilot shows as a warning. Copilot stops a hook after 30 seconds by default, so keep the finish hook's `timeoutSec`.

The Codex and Copilot replies follow those agents' published hook references. The tests replay the documented events. Neither agent has run these hooks in a live session yet. Copilot's cloud agent is unsupported, since its sandbox holds no Unslop checkout.

### Check completion claims

Set `UNSLOP_CLAIMS_LOG` to a separate JSON Lines file outside the checkout. Subscribe the same hook to shell results as well as edits and stops. For example, add `Bash` to the `PostToolUse` matcher in the Claude Code or Codex example. Send `PostToolUseFailure` for failed shell commands if the client supports it. Supply a stable `session_id`, `sessionId` or `UNSLOP_SESSION` for both events.

The hook looks for explicit positive statements about tests, builds, lint and type checking in the stop event's `last_assistant_message` or `lastAssistantMessage`. A matching check needs the same session, checkout, base and working-tree contents. A later failed or partial run supersedes earlier success. A missing run, an unknown exit code or a later change leaves the claim unverified. Project checks that the hook starts after receiving the statement cannot substantiate a prior claim.

Use simple commands such as `npm test`, `npm run build`, `npm run lint` and `npx tsc --noEmit` from the repository root. A shell result must include a structured status such as `exit_code: 0` or `exitCode: 0`. Filtered commands, compound shell expressions and output text alone cannot establish a full pass. The hook trusts the client's metadata and the repository's script definitions. It cannot establish which tests an arbitrary package script runs.

Warnings are advisory. Observation mode records the verdicts silently. The log stores check names, statuses and digests, plus numeric exit codes and passed test counts when available. It omits raw commands, file names, output, session IDs and final messages. No transcript is opened. Review aggregate counts with the following command.

```sh
unslop evidence claims --log "$UNSLOP_CLAIMS_LOG"
```

For a test-pass claim, the observer also needs a positive passed count and no failures. It accepts consistent Node TAP or spec counters, Jest or Vitest test totals and structured runner counters. It records a numeric exit code when available, separately from the test result. An empty or entirely skipped run is `empty`. A successful exit without reliable totals is `uncounted`. Both leave the claim unverified. Older check records without counts cannot verify a new test-pass claim. The log omits raw command output.

### Measure interruptions before enforcing

Set `UNSLOP_OBSERVE_LOG` to a JSON Lines path outside the checkout before starting the agent. While set, the hook leaves edits alone and records what would have happened at each stop without asking the agent to retry. The configured finish checks still run, including project commands unless `UNSLOP_SKIP_PROJECT_CHECKS=1`. Use this only in a project where you trust those commands. Unset `UNSLOP_OBSERVE_LOG` to restore normal feedback.

~~~sh
node dist/src/evidence-cli.js observations --log /private/stops.jsonl
~~~

`interruptionRate` is `wouldBlock / completed`, or `null` when there are no completed stops. Two affected stops out of three yield 2/3 regardless of repeated findings. Clean stops count. Each rule contributes at most once per stop. Declared findings are excluded. Review `incomplete`, recursion-protected `guarded` stops and the mix of project, evidence-only and unchanged checks separately. A log error produces a non-blocking diagnostic.

`sessions` and `interruptedSessions` count unique known sessions among completed stops. Supply `UNSLOP_SESSION` if the client omits its session ID. Unidentified stops still count toward the rate and appear in `withoutSession`. Stop records store a digest of the repository and session ID, the time, status, check mode and rule names. Use a separate file for the optional `UNSLOP_LOG` finding log, which also includes paths.

### Added expected fields

An exact positive `toEqual` or `toStrictEqual` check can keep its original fields and add literal fields or asymmetric matchers such as `expect.any(String)`. The result is an informational `expectation-changed`. Verify the new shape against the intended contract. The comparison follows nested objects, ordered array elements, multiple call tuples and unchanged conditional branches. It can expand a disjoint object literal spread or a local constant used only in spreads. An unknown spread, a duplicate key or a computed property can hide an override and prevents this adjustment. Replacing an exact field with a wildcard or switching to a partial matcher can still block.
