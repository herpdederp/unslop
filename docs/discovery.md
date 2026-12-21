# Discover issues locally

Use `discover` to look for reproducible counterexamples and exceptions to conventions in a committed JavaScript or TypeScript tree. It works without a model, an API key, a hand-written contract or a failing test. Its findings are advisory. A reproducible difference can be intentional.

From a built Unslop checkout, use `node dist/src/cli.js` in place of `node cli.mjs` in the examples. The commands below use the extracted standalone package. Use fresh output names and an existing output directory.

## Run a scan

~~~sh
node cli.mjs discover --repo /work/project --scope src
node cli.mjs discover --repo /work/project --scope src --execute --llm off --out scan.json --html scan.html
node cli.mjs discover --input scan.json --top 10
node cli.mjs discover --repo /work/project --input scan.json --replay --execute
~~~

The first command analyzes source and plans dynamic checks. The second also executes generated examples. The third reads the saved evidence without running the project. Replay resolves the saved commit, repeats the original settings and checks the entire fingerprint. Include `--execute` again for an executed report. A change in Node, TypeScript, OS, architecture, scanner code, omissions, timeouts or results can prevent an exact match.

- `--head REV` defaults to HEAD. Working files, staged edits and untracked files stay out of the scan. Use `evidence` to inspect those.
- Repeat `--scope` for repository-relative files or directories. Omit it to scan all eligible source. A narrow scope can exclude a helper, consumer or test.
- Repeat `--engine` to select engines. All six are enabled by default. The last four require `--execute` to produce findings.
- `--cases 40` sets the input budget per target or pair, from 4 to 256. A comparison can involve more than one call. `--seed 42` controls later combinations after the fixed boundary cases.
- `--max-functions 5000` limits the generated example targets, from 1 to 10,000. Discovery counts candidates and exclusions before the limit.
- `--timeout-ms 500` limits each batch of scenarios for a single implementation in a realm, from 50 to 5,000 ms. A second run starts in another realm. A timeout or inconsistent result leaves the job incomplete.
- `--no-examples` skips the optional reading of test inputs. With examples enabled, an imported named function can contribute literal arguments from a test. It also reads simple local constants and object spreads. A direct literal expectation can strengthen a comparison if its own implementation reproduces the expected value. Tests with recognizable mocks lose that extra weight. Discovery never runs the test files.
- `--top 5` limits terminal detail and the selection for LLM assist. `--json` prints the full machine report. `--html FILE` writes a self-contained report with engine filters, assumptions, input values and outcomes. Open it locally.
- Exit 0 indicates successful reporting. Findings do not block a merge. Exit 2 indicates invalid inputs, an execution setup error or a replay mismatch. Inspect the coverage fields even on success.

## How to read a lead

The terminal gives an ID prefix, the rule, a path and a line. The report contains the complete ID, related locations, what happened, the assumption to verify and the evidence. `pattern` identifies static evidence. `repeated` identifies an example with identical observations in two fresh executions. A score of 80 or higher puts a lead in the prioritized view. Scores are heuristic ordering values. They have no interpretation as probabilities, severity or confirmed impact. The All view retains exploratory disagreements, including invalid inputs, private helpers, intentionally different formatting and domain-specific preconditions.

| Engine | What it does | Check before acting |
| --- | --- | --- |
| `invariant` | Learns repeated field copies, link conventions and nearly complete handling of a closed union. Looks for a duplicated source, a bare link or one missing variant. | A fallback or alias may be deliberate. |
| `flow` | Resolves local bindings, aliases, optional parameters and consumers. Relates a query-building helper and sibling links to a destination that reads the same key. | Verify the fallback and whether the argument is required for this path. |
| `differential` | Compares similarly named functions with matching parameter shapes on shared inputs, including examples found for either implementation. | Verify that both functions should implement the same contract. The two outputs and the number of agreements are recorded. |
| `property` | Generates typed values including comparison boundaries, unions, arrays, objects, dates, nulls and omitted options. Checks exceptions, non-finite output, explicit return annotations and simple test expectations. | A type may permit inputs that application callers never send. Invalid-date errors and NaN sentinels are common. |
| `metamorphic` | Reapplies likely normalizers, reverses records in aggregate inputs, swaps symmetric inputs and checks comparator sign reversal. | Check ordering, ties, rounding, composition and output domains. |
| `state` | Feeds results back into transitions, tries duplicate and reordered events, compares shared calls with fresh calls, retries after failures, and compares overlapping local async calls with both serial orders. | Establish which sequences are legal and whether state should persist. This tests bounded in-memory operations. It cannot simulate a real database transaction or distributed scheduler. |

An engine can run with zero applicable checks. Subjects are patterns, functions, relations or pairs depending on the engine. Checks count evaluated relations or steps. One scenario can be used by more than one check. Skips can be unsupported comparisons, skipped groups or unfinished work. Neither the totals nor an empty prioritized list measure bug recall.

## Recheck complete modules

~~~sh
node cli.mjs discover --input scan.json --repo /work/project --execute --check-modules modules.json
~~~

This optional step uses an existing Vitest 4 installation under the project or `--deps DIR`. Use `--scratch DIR` to select an existing parent for disposable copies. The runner normally uses the OS temporary directory. When the temporary path contains a hash or question mark, discovery uses the current working directory to avoid import URL problems. You can also combine `--check-modules modules.json` with a fresh `--execute --out scan.json` scan. Keep LLM mode off.

The command selects up to ten prioritized peer or route checks. For routes it uses test arguments that can be read as data, including local constants and shallow object spreads. It calls an exported builder with two distinct IDs, requires a sibling link to follow both, then checks whether the destination appears with the key missing for both. Example numbers refer to the zero-based source list in the check file. This confirms a missing key on an observed route. It does not prove each distinct source line was exercised, that the receiving page picked the wrong record, or that the omission violates a requirement.

For eligible disagreements, Unslop creates a test against both complete modules from the saved commit. It requires an example with a reproduced expectation on exactly one side and ordinary JSON results on both sides. It checks the original expectation, the other function's observed value and a proposed shared expectation. The disagreement is reproduced only when both controls pass and only the last assertion fails at its expected line, twice. The separate file includes the generated test, module graph digest, runtime and observation. All other outcomes are inconclusive. The comparison establishes the difference. A maintainer still decides whether the contract should be shared.

## LLM assist and follow-up

`--llm off` is the default. No adapter runs on that path. Assist selects the top 1 to 20 findings. Follow-up takes one or more specific saved IDs. Use a unique prefix of at least eight hexadecimal characters. Both modes require an explicit trusted adapter, a model label and a new notes file. Assist skips the adapter and sidecar if there are no findings. Discovery writes its own report first. An adapter error leaves that report available.

~~~sh
node cli.mjs discover --input scan.json --llm assist --top 3 --adapter examples/discovery/local-model.mjs --model MODEL_NAME --notes assist.json --html annotated.html
node cli.mjs discover --input scan.json --llm follow-up --id FINDING_ID --adapter examples/discovery/local-model.mjs --model MODEL_NAME --notes follow-up.json
node cli.mjs discover --input scan.json --read-notes follow-up.json --html follow-up.html
~~~

The bundled example expects a separately operated, trusted chat-completions endpoint at `http://127.0.0.1:11434/v1/chat/completions` accepting JSON object responses. It does not start a server, download a model or follow redirects. Use a model already served there or supply your own Node adapter. No model is needed to read saved notes.

The adapter receives one JSON object on stdin with `kind`, `mode`, `model`, `report`, `instruction` and `findings`. It gets a temporary working directory and a small environment. It must return one JSON object on stdout with `model` and `notes`. Each note must have a full `id`, `assessment` (`investigate`, `likely-intended` or `uncertain`), `explanation` and `nextCheck`. Unslop rejects missing, extra, duplicate or unknown IDs. It records the adapter hash and binds the sidecar to the discovery fingerprint. The HTML view can hide the notes. The discovery JSON always contains only the scanner evidence.

## Execution and coverage boundaries

The analysis uses Git blobs, a TypeScript compiler host with the standard library, relative imports and a conventional `@/` alias for `src/`. It skips dependency directories, test assets as production inputs, declarations, some generated files, symlinks, binary blobs and files larger than 2 MB. It limits a snapshot to 15,000 files and 128 MiB. It does not load a target configuration or install packages.

The local runner extracts supported functions and their referenced top-level declarations. It skips unknown domains, unresolved imports, many clocks, JSX, generators and dependencies that appear to require separate top-level setup. It runs bounded examples in a separate Node process with permissions restricted and a cleared environment. Extraction can differ from application initialization. Generated inputs are synthetic or literal examples. Unsupported values, failed jobs, unstable output and parse errors limit coverage. The report records these gaps separately.

Run `--execute` only on trusted code. Node's VM and process limits do not isolate hostile code. Module checks execute complete imports with the installed dependencies. Use an appropriate disposable environment. Treat reports as private source-derived artifacts. Examples, values, messages, file names and paths may be sensitive. An adapter is trusted executable code that can access files or a network. Review it and its destination before enabling either model mode. Fingerprints detect changes when compared with a trusted copy. They are not signatures.
