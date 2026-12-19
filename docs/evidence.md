# Check evidence on a working tree

Run this from a trusted Unslop checkout using Node 24.14 or later in the 24.x line and a recent Git with `--no-lazy-fetch` support. Install dependencies and build **Unslop** once. The checker parses changed files without a target build, roster, spec or service. It invokes Git, so use a checkout with trusted Git metadata. A Git worktree whose `.git` is a file works too. For agent-written changes, see [Unattended pipelines](#unattended-pipelines).

~~~sh
npm ci --ignore-scripts
npm run build
node dist/src/evidence-cli.js --repo /work/project --base HEAD
node dist/src/evidence-cli.js --repo /work/project --base main --file src/sum.ts --file src/sum.test.ts
~~~

`npm run --silent evidence --` and `npm run --silent line -- evidence` accept the same arguments. Use the direct Node entry point for quick feedback. Choose `HEAD` to check uncommitted work. For an entire task use its starting commit or merge base. Using a moving `HEAD` after committing can miss work already on the branch.

The command compares Git's base blobs with disk, so it sees the final content of staged and unstaged work, deletions and non-ignored untracked files. A staged change reverted on disk will be absent. Each `--file` selects a literal file relative to the repository root, or an absolute path inside it. Omit the flag to include every changed path. Only the selected paths' base blobs are loaded. Use the branch check to see both ends of a move. A deleted path in isolation still looks like a deletion.

For changes already committed, use the [history audit](audit.md). It runs the same standalone rules against each commit in a time window.

## Unattended pipelines

Use the standalone CLI as a step between agent runs or before accepting a candidate. The orchestrator needs only the candidate changes and the task's starting commit. No access to the factory's implementation or hook protocol is required.

**Run the authoritative check in CI or the orchestrator.** Save the starting commit SHA before the agent begins. Make a fresh, full-history clone of the pipeline's branch from the remote in an isolated job. Check out the exact candidate commit and keep the clone, checker and job settings outside the agent's write access. A shallow clone missing the base fails with exit 2. Omit `--file` to check the whole change.

~~~sh
node /opt/unslop/dist/src/evidence-cli.js --repo /work/candidate --base "$TASK_BASE" \
  --protect 'pipeline/**' --protect '**/{prompts,scenarios}/**' --json
~~~

Supply each `--protect GLOB` from the trusted caller. Never load the list from the target repository. Quote patterns to keep the shell from expanding them. Use repository-relative paths with forward slashes, without `./` or `..` components. Globs match case-sensitively. Name hidden directories explicitly, for example `.factory/**`. The [audit command](audit.md) accepts the same flags.

Each matching path with changed content gets one blocking `protected` finding, even when patterns overlap. Built-in protections still apply. The working-tree scan ignores file mode changes and normalizes CRLF to LF, so changes to those alone produce no finding.

**Use the CLI exit code to decide what happens next.** Capture the JSON report on stdout for exits 0 and 1. Treat exit 2, a missing report or an unexpected failure as an incomplete check. If the engine ignores exit codes, wrap the command and map the result to the engine's own pass, retry or failure outcome. For example, the [Attractor tool handler](https://github.com/strongdm/attractor/blob/main/attractor-spec.md#410-tool-handler) leaves the mapping of shell exit codes to the implementation.

- With no human reviewer, omit `--declarations` and fail on every blocker. Require exit 0 and `declared: 0` to proceed.
- If declarations are allowed, keep the file outside the agent's write access. Route any report with `declared > 0` to a human, even on exit 0.
- The orchestrator owns the retry limit. A `Stop` caller that omits `stop_hook_active` gets `decision: "block"` each time a blocker remains. Set `stop_hook_active: true` on a repeated stop to receive a message instead. The hook's process exit code does not carry the CLI verdict.

**Treat both CLI and hook results inside the agent's sandbox as feedback only.** The agent can change shared files and checker inputs. Never point a trusted job at an agent-controlled `.git` directory. [Git can execute commands from local configuration](https://git-scm.com/docs/git#_security), including [filter drivers](https://git-scm.com/docs/gitattributes#_filter) during a working-tree comparison. The standalone check grants no merge authority.

## Read the result

Stdout contains one JSON object with `base`, `files`, the undeclared `blocking` count, the `declared` count, and `findings`. A finding identifies its path, kind, output, severity, ID and recommended action. When present, `line` counts from one on the indicated `side`. A removed assertion points at the base. The same guidance goes to stderr in plain text unless you pass `--json`.

| Exit | Meaning |
| --- | --- |
| 0 | The scan completed with no undeclared blocking findings. Review informational findings and declarations. |
| 1 | Fix or declare the remaining blockers, then rerun the check. |
| 2 | The command could not complete. Inspect stderr for an input, Git, file or logging error. |

**Blocking findings** cover removed or disabled tests, focused tests, removed assertions, recognized matcher widenings, literal subjects of `expect`, new or changed suppression directives, runner interference or settings, built-in protected paths, and configuration fields such as package scripts.

The standalone rules include Oxlint disable comments, Oxlint configuration, `pnpm-workspace.yaml` and named Vitest configurations such as `vitest.unit.config.ts`.

**Informational findings** cover changed expectations and snapshots, new mocks, casts, non-null assertions and `any`, test renames and moves, recognizable test data writes, discarded errors, tests without recognized assertions, added package dependencies, new ES module exports and net growth over 100 lines in a file.

`test-file-write` indicates a write to a data-like filename such as `sample.txt` or `data.jsonl` in a test. This syntax heuristic cannot verify the actual destination. Inspect the path. Unknown targets, writes to runner settings and destructive operations such as `unlinkSync` remain blocking where detected. The full line still treats the recognized data writes as runner edits.

A test rename or move needs a unique matching parsed call with the title removed. A changed check, ambiguous match, disabled test or dynamic name can still need review. Exactly matching test files can move between test paths. Parent suite setup and discovery can change even if the callback is identical. The checker ignores ordinary differences in expression spacing and quoting. It recognizes common test APIs and matcher patterns, with limited visibility into helper functions, custom runners and indirect configuration.

An assertion can be attributed to a helper called directly by one test in the same file. This includes a helper assigned once in a visible `beforeAll` block. If the test also moves, every old assertion must be present in the uniquely matched helper. A shared helper, a shadowed name or an unawaited async call can leave a removal flag. Review parameter values, setup and execution paths even when all assertions match.

These are static signals. They cannot establish intent, prove equivalence, or reliably detect hard-coded implementations, complexity or duplication. An empty `catch` alone is outside this check. Run the project's own lint, type checks and tests too. The existing `edit` workflow and the full line's approval requirements remain separate.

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

- The edit hook is `PostToolUse`, or `postToolUse` in Copilot. The examples subscribe to specific editors. A custom caller can send any nonblank `tool_name`. The hook looks for `file_path`, `path` or patch headers in the arguments. It checks the named files, or every change if it finds no paths. It gives feedback after the write and cannot undo an edit.
- The finish hook is `Stop`, or `agentStop` in Copilot. It checks every change against the base, including work done through shell commands. By default, when files changed, it also runs `npm run lint`, the project's installed TypeScript CLI with `--noEmit --incremental false`, and [Vitest](https://vitest.dev/guide/cli) with `run --changed <resolved-base>`. The direct local binaries avoid downloads. A deletion or a change to the package manifest, npm lockfile, Vite, Vitest or TypeScript config selects the full suite. Each product check has a five-minute limit.
- A blocker or failed project check asks the agent to continue. A repeated stop with `stop_hook_active: true` checks again and surfaces remaining problems to the user. Hooks provide local feedback and do not enforce a merge policy.
- Copilot has no blocking reply after an edit. The findings reach its model as context added to the tool result. At a repeated stop the command exits with code 2, which Copilot shows as a warning. Copilot stops a hook after 30 seconds by default, so keep the finish hook's `timeoutSec`.

The Codex and Copilot replies follow those agents' published hook references. The tests replay the documented events. Neither agent has run these hooks in a live session yet. Copilot's cloud agent is unsupported, since its sandbox holds no Unslop checkout.
