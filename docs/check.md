# Check a change before merge

Run `check` from a trusted Unslop installation with Node 24 and Git. Use `node dist/src/cli.js` from a built checkout or `node cli.mjs` from the standalone archive. The default scan reads source, manifests, literal compiler settings and Git history. It does not run the target's build, install packages, call a model or infer authorship. Use a repository with trusted Git metadata.

~~~sh
node cli.mjs check --repo /work/project
node cli.mjs check --repo /work/project --typed --out /private/change.json
node cli.mjs review --input /private/change.json
~~~

With no revisions, Unslop compares `HEAD` with the final files on disk, including non-ignored untracked files and deletions. Pass `--base REV` to include earlier commits. Pass `--head REV` to compare two commits and ignore all uncommitted changes. A working-tree report has a `worktree-` content ID.

## Use as a required CI job

The [pull request workflow](../examples/check-pr.yml) checks Unslop itself once the base branch contains this command. To use it, put a reviewed copy in `.github/workflows`. For another repository, set `repository` and `ref` on the **checker** checkout to an accessible Unslop repository and a trusted full commit SHA. Keep the candidate checkout pointed at the proposed change. Protect the workflow from unreviewed edits.

Keep the CLI, policy, entry points, declarations and approved examples under the control of the reviewer. Use a trusted installation outside the branch being checked. Make both commits and their common history available locally. In the following shell example, `TARGET` points to the Git checkout, `UNSLOP_CLI` to the trusted launcher, `BASE_SHA` to the destination commit and `HEAD_SHA` to the exact proposed commit. Choose a fresh private output path for each run.

~~~sh
set -eu
base=$(git -C "$TARGET" merge-base "$BASE_SHA" "$HEAD_SHA")
node "$UNSLOP_CLI" check --repo "$TARGET" \
  --base "$base" --head "$HEAD_SHA" --typed --out "$REPORT"
~~~

Make the job required in your merge settings. Propagate the exit status even when publishing the report. Run `review --input "$REPORT"` separately to prioritize findings. It is a display command. A local scan never merges, edits a branch or changes repository settings.

| Exit | Meaning | Next step |
| --- | --- | --- |
| 0 | No open blockers | Read any advisories and warnings. |
| 1 | One or more open blockers | Fix or justify each change and rerun with the same base and policy. |
| 2 | Invalid input, an unavailable requested scanner or an incomplete check | Fix the input or environment and rerun. A report may be unavailable. |

All open blockers are shown. The default text adds up to ten review items. `--all` includes the rest and declarations. `--json` writes the complete report to stdout. `--out FILE` creates a new JSON file without overwriting an existing one. Errors without a report go to stderr. Keep reports private because they include paths, identifiers, code fragments and reasons.

## Policy

The existing `evidence` checks retain their normal severity, including weakened tests, suppressed checks and protected files. `--advisory` makes the additional rules informational for a pilot. Otherwise, repeat `--fail-on RULE` to block on selected additional rules, including contextual matches and imported findings. Unknown rules and conflicting flags fail the command.

| Additional rule | Default | What to review |
| --- | --- | --- |
| `undeclared-import` | Block direct runtime imports | A literal package import has no declaration in its nearest manifest. Making an optional load mandatory also counts as new. Guarded loads, workspace packages and uncertain resolution are advisory. |
| `implementation-stub` | Block | An entire function throws a not-implemented error. |
| `omitted-code` | Block | A comment explicitly substitutes for omitted code. Strings and JSX text are excluded. |
| `requirement-failed` | Block with `--gaps` | An independent example passed on the base and failed on the candidate. |
| `unrecognized-tests` | Block | Unslop [recognizes no tests](evidence.md#recognized-test-imports) in a changed `.test` or `.spec` file, so it cannot tell whether any were lost. Review the file and declare the finding. A later edit to the file needs a new declaration. |
| `unused-file`, `unused-export`, `unused-dependency` | Review | Check script entry points, plugins, dynamic loading and external consumers. |
| `duplicate-function` | Review | A new copy of a production body with three or more statements. Parameter and local names can differ. Inspect both locations. |
| `todo-stub` | Review | A TODO or FIXME in a function with an empty body or placeholder return, or an explicit implementation TODO just above it. |
| `promise-fallback` | Review | An inline rejection handler discards the error and returns a literal fallback. Synchronous swallowing still uses the existing `silent-catch` rule. |
| `unused-local`, `unused-parameter` | Review | TypeScript reports unused bindings in edited production files. Parameters starting with an underscore are exempt. |
| `redundant-condition` | Review with `--typed` | A null, undefined or `typeof` comparison has a constant result under local strict TypeScript types. Check runtime boundaries. |
| `thin-wrapper`, `narrative-comment` | Review only with `--aislop` | Confirm whether a forwarding function adds a useful boundary or a comment adds context. These suggestions cannot block. |

You can also promote the existing `silent-catch` and `any` advisories. For example, use `--fail-on silent-catch --fail-on promise-fallback` to require review of both forms of silent recovery. Selecting `redundant-condition` enables `--typed` automatically. Selecting `requirement-failed` requires a `--gaps` report.

Use `--entry 'src/plugins/**/*.ts'` to mark additional entry points. Repeat it for other globs. The built-in scan uses package exports, scripts, conventional entry names and supporting files such as tests. It follows static imports, re-exports, literal dynamic imports and common local path aliases. It recognizes Node built-ins, self-references and dependency declarations including development, optional, peer and bundled dependencies. Type-only imports count toward usage and do not trigger the runtime import blocker. A TypeScript import whose names appear only in types also passes when its `@types` package is declared, unless the governing config sets `verbatimModuleSyntax`. `vscode` passes when the package sets `engines.vscode`.

A `tsconfig.json` can reference sibling configs, such as `tsconfig.app.json`. Their path aliases, `baseUrl` and compiler settings apply to sources selected by their `files`, `include` and `exclude` entries. Aliases that such a config inherits through a relative `extends` apply too. The checker uses isolated TypeScript output to confirm that an import with a declared types package disappears. Classic JSX factories and decorator metadata can keep an import at runtime. A nested `package.json` with no name and no dependency fields leaves dependency ownership with the nearest parent manifest.

The scan compares occurrences by kind, path and stable identity, allowing line shifts and exact file moves. Copies are compared across the entire project. Removing a last importer can introduce a finding in an untouched file. The report records the old import site where available. An unused module is reported once instead of listing every export in it. Heuristics can miss calls through a framework or a computed import. Verify candidates before deleting code.

## Integrate with review

`--profile FILE` loads the same external version-1 profile as `evidence`. `--protect GLOB` and `--unprotect GLOB` are repeatable. `--declarations FILE` reads an array of objects containing `edit` (an exact finding ID) and `reason` (nonempty text). Duplicate or unknown IDs are rejected. A declared item stays visible and no longer counts as open. Supply only reviewer-approved declarations to a required job.

Use `--log /private/findings.jsonl --task CHANGE_ID` to record findings outside the target for later judgments. A report has kind `unslop-check-v1`, revisions, status, profile digest, counts and findings. The `quality` section gives the added rules' policy, engines, policy digest, scope and per-rule counts of introduced, inherited and resolved occurrences. Use `--all` to inspect inherited issues, including pre-existing unused dependencies. In `--json --all` these items appear under `quality.inherited`. The `findings` array and exit policy still cover the change. Package scripts that invoke `tsc` or `tsserver` count as evidence of TypeScript use. The `counts` section remains the evidence summary. A new finding identifies the contributing engines and, where applicable, the owning manifest or related source location.

### Measure a pilot

Use a separate log per project and policy. Keep the same task name across retries. For example, run the additional checks in advisory mode, then inspect the pending items.

~~~sh
node cli.mjs check --repo "$TARGET" --advisory --log "$LOG" --task "$CHANGE_ID"
node cli.mjs evidence review --log "$LOG"
node cli.mjs evidence judge --log "$LOG" --id "$REVIEW_ID" --verdict right --outcome fixed
~~~

Use the pending record's `id` for a judgment. The `edit` field links it to the original finding. Record a confirmed repair with `right` and `fixed`. Use `kept` for intentional code and `wrong` with `false-alarm` for an incorrect report. Leave unresolved judgments pending. Omitting the outcome records it as `unspecified`. A declaration supplies no judgment.

`evidence review` groups judgments and outcomes by rule in `byKind`. It counts the same finding once for the same checkout, base and task. The separate `checks` totals count each report, including retries. Incomplete reports add no findings to the log. Input errors before a report exists are only visible in the job exit and stderr. Collection pauses after 50 judgments. Use these counts to decide which findings merit action in your project.

### Optional scanners

~~~sh
node cli.mjs check --repo /work/project --base "$base" --head "$HEAD_SHA" \
  --knip-base /private/before.json --knip-head /private/after.json \
  --fallow /private/audit.json
~~~

- Supply Knip's JSON reporter output for **both** snapshots, from identical tool versions, configuration and entry points. These reports lack commit IDs. Verify the pairing externally. Knip's `unlisted` dependencies are kept separate from unresolved paths.
- Use `--eslint-base FILE --eslint-head FILE` for ESLint JSON produced with `@typescript-eslint/no-unnecessary-condition` enabled, for example with `strictTypeChecked`. Run the same trusted configuration and file selection on both revisions, including unchanged callers. Save the complete JSON formatter output (`eslint src --format json --output-file FILE`). Unslop checks file coverage across both reports and verifies source text for each imported condition. It does not read files named by a report. This can catch an imported type changing underneath an unchanged condition. Other ESLint rules remain in the original report. Pair it with `--typed` to include local comparisons.
- With the full Unslop installation, `--knip` instead runs the installed Knip twice in temporary source trees. Use it only on trusted projects. Plugins can execute code. A filtered snapshot can lack resources needed by a framework. Prefer saved results when exact installed dependencies or framework configuration matter.
- `--fallow` accepts a Fallow `audit --format json` report with `new-only` attribution. Generate it on the clean proposed revision against the same base. Unslop verifies the base ref and head commit, and reads newly introduced unused files, exports, dependencies and unlisted imports. A commit ID cannot verify uncommitted content. Use `--head` in CI.
- `--aislop FILE` reads changed-line wrapper and comment suggestions from a saved version-1 JSON scan. For example, run `AISLOP_NO_TELEMETRY=1 aislop scan --changes --base "$base" --json > /private/aislop.json` in a trusted checkout. Unslop never launches aislop. It ignores existing-file context, lines already present in the base file, exact file moves, generic TODOs and the overall score. Verify the source revision separately.
- Findings added only by external static scanners start as advisory. Overlap with the built-in check adds engine names to one finding. A missing report or invalid path is an input error. Run any extra tools separately under your own trust policy.

### Independent examples

Static checks cannot establish a business rule. For example, subtracting 10 happens to give 90 for a 10% discount on 100. An independently chosen expectation of 180 for 200 distinguishes that implementation from a percentage calculation. The [sample contract](../examples/review/discount.json) targets the named export `discount` in `src/price.ts`.

Run `gaps` only in an appropriate trusted execution environment. Use a reviewed contract, the same two revisions and the intended Vitest installation. Pass the resulting executed report to `check`.

~~~sh
node cli.mjs gaps --repo "$TARGET" --base "$base" --head "$HEAD_SHA" \
  --contracts "$CONTRACTS" --execute --limit 0 --deps "$DEPS" --out "$GAPS"
node cli.mjs check --repo "$TARGET" --base "$base" --head "$HEAD_SHA" \
  --gaps "$GAPS" --typed
~~~

The check reads the saved report without running tests. Existing failures do not block again. Unexecuted, edited, mismatched, empty and inconclusive requirement reports cannot establish a pass. The report fingerprint detects edits. Use a trusted producer to establish provenance.

## Scope and limits

The project comparison reads regular JavaScript and TypeScript files, `package.json`, `tsconfig.json` and `jsconfig.json`. It skips generated and dependency directories such as `dist`, `build`, `coverage`, `vendor` and `node_modules`. Tests, mocks, examples and scripts can establish usage. They are excluded from production copy and placeholder checks. Changed files still go through evidence checks.

The checker reads each Git snapshot in batches of up to 16 MiB or 1,024 paths. It keeps the import graph, export and copy information, configuration and file identities across batches. A change can therefore expose an unchanged file that has lost its last importer. Unchanged files reuse the base analysis. Memory still grows with the size of the index and selected diagnostics.

The reader limits each file to 4 MiB and a change to 2,000 paths. The 64 MiB limit still applies to the combined changed Git inputs read for review. The full project can be larger. An unsafe set of paths stops analysis. A project file that cannot be read or parsed, such as a symlink, a source outside UTF-8 or a malformed fixture, is listed as skipped. The report is incomplete if the change touches that file and leaves it unreadable, or if production sources depend on a `package.json` or compiler config that cannot be read. An unreadable `tsconfig.base.json` that no `tsconfig.json` references is only listed as skipped. Repairing or deleting a source that did not parse can complete. Problems already in a repaired source count as new because the old version cannot be compared. Replacing or deleting a symlink or a source outside UTF-8 is still incomplete. Check `warnings`, `omitted` and `quality.scope` for limits on unchanged sources and dynamic imports. Local type checks use isolated TypeScript files without loading project plugins or installed declarations. Continue running the project's compiler and test suite.
