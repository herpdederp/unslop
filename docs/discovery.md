# Discover issues locally

Use `discover` to look for reproducible counterexamples and exceptions to conventions in a committed JavaScript or TypeScript tree. It works without a model, an API key, a hand-written contract or a failing test. Its findings are advisory. A reproducible difference can be intentional.

From a built Unslop checkout, use `node dist/src/cli.js` in place of `node cli.mjs` in the examples. The commands below use the extracted standalone package. Use fresh output names and an existing output directory.

## Run a scan

~~~sh
node cli.mjs discover --repo /work/project --scope src
node cli.mjs discover --repo /work/project --scope src --execute --llm off --out scan.json --html scan.html
node cli.mjs discover --repo /work/project --scope src --cross-scope --full-modules --execute --mutations 12 --llm off --out expanded.json --html expanded.html
node cli.mjs discover --input scan.json --top 10
node cli.mjs discover --repo /work/project --input scan.json --replay --execute
~~~

The first command analyzes source and plans dynamic checks. The second also executes generated examples. The third follows local dependencies beyond the scope and tries full local modules for eligible extraction failures. The fourth reads saved evidence without running the project. Replay resolves the saved commit, repeats the original settings and checks the entire fingerprint. Include `--execute` again for an executed report. Check the saved settings first, since replay honors the original module and scope flags. A change in Node, TypeScript, OS, architecture, scanner code, omissions, timeouts or results can prevent an exact match.

- `--head REV` defaults to HEAD. Working files, staged edits and untracked files stay out of the scan. Use `evidence` to inspect those.
- Repeat `--scope` for repository-relative files or directories. Omit it to scan all eligible source. A narrow scope can exclude a helper, consumer or test.
- Repeat `--engine` to select engines. All six are enabled by default. The last four require `--execute` to produce findings.
- `--cases 40` sets the initial input budget per target or pair, from 4 to 256. A comparison can involve more than one call. `--seed 42` controls later combinations after the fixed boundary cases.
- `--mutations 12` adds up to 12 coverage-guided inputs per property target. Set it to 0 for an unguided control or choose a budget up to 128. Retained inputs must hit a new line or branch outcome. The engine can still report a counterexample from an input that added no coverage.
- `--cross-scope` follows local imports into other source directories. Supplemental files provide types and implementation code. Scan roots and the named-function denominator stay within the original scope.
- `--full-modules` tries complete local modules when extracting a public function fails. With `--execute`, this explicitly allows running their initialization code. It is separate from Vitest verification.
- `--max-functions 5000` limits the generated example targets, from 1 to 10,000. Discovery counts candidates and exclusions before the limit.
- `--timeout-ms 500` limits each batch of scenarios for a single implementation in a realm, from 50 to 5,000 ms. A second run starts in another realm. A timeout or inconsistent result leaves the job incomplete.
- `--no-examples` skips mining test inputs. Test imports can still help classify files. With examples enabled, an imported named function can contribute literal arguments, simple local constants and object spreads. Discovery never runs the test files. It keeps usable arguments even when it cannot carry the expected value into an isolated call.
- Only direct assertions in a self-contained prefix of a test can supply expectations. Module setup, explicit Jest and Vitest environment directives, suite hooks, recognized mocks, control flow and preceding setup calls can disqualify them. A call into a slice with mutable state ends the prefix for later assertions. This conservative check can miss independent assertions and cannot detect all setup outside the file.
- `--top 5` limits terminal detail and the selection for LLM assist. `--json` prints the full machine report. `--html FILE` writes a self-contained report with engine filters, assumptions, input values and outcomes. Open it locally.
- Exit 0 indicates successful reporting. Findings do not block a merge. Exit 2 indicates invalid inputs, an execution setup error or a replay mismatch. Inspect the coverage fields even on success.

## Measure execution

Use `runtime.coverage` in the JSON or expand **Execution coverage** in the HTML. A static plan counts sites and selects targets without claiming a call. A function can be selected but have no applicable scenario for the requested engines.

| Count | What qualifies |
| --- | --- |
| Named | A top-level function declaration with a body or a named top-level constant holding an arrow or function expression. Methods, anonymous defaults and nested functions are outside this denominator. |
| Attempted | At least one execution job for this target. |
| Executed | At least one job with matching observations from two fresh runs. This includes throws and unsupported results. |
| Supported | At least one observation that can be inspected, including an exception or a non-finite number. |
| Completed | At least one ordinary supported return, including `undefined`. |
| Lines | Distinct statement and selected expression lines in each named function body. The same source line in two functions counts separately. |
| Branches | Outcomes of conditions, short-circuit expressions and nonempty switch clauses. A fall-through counts as entering a clause. |

Line and branch totals include sites in unselected named functions. They measure the target bodies directly, excluding setup, dependencies and nested functions. Each job uses a third instrumented copy. A trace contributes hits only when it agrees with both ordinary runs. Missing traces stay visible, and their observations still count. Per-target `hitLines` contains source line numbers. `hitBranches` indexes the zero-based `branchLines` array. For paired outcomes, false precedes true and non-nullish precedes nullish. `gained` counts sites reached exclusively by guided cases, after unioning all plans for the same function.

Check `runtime.exclusions` for the primary reason a function was dropped. `coverage.blockers` counts overlapping diagnostics, including each affected parameter and constraints successfully relaxed. `coverage.overlaps` shows whether a signature needing literal examples could also be extracted. Use `diagnostics` for representative locations. Avoid adding overlapping counts together.

## Where the inputs come from

Unslop mines inputs before it drops functions with unsupported parameter types. It reads literal test calls, simple imported test fixtures, production calls linked by the compiler, all-literal defaults, attached JSDoc `@example` calls and examples or defaults in local literal object schemas matching a parameter type. The report records origins for initial rows. Only independent direct test assertions can provide expected results. A fixture, caller, schema or comment supplies data alone. JSON gives two copies of the same object different identities. When the extractor recognizes a shared object or array across or within arguments, it skips the test input. Separate literals with equal contents and repeated primitive values are still usable. Arguments retain their object key order in example matching, deduplication and execution. `--no-examples` disables reading test examples and fixtures while leaving production sources available.

Generators can sample generic constraints and concrete call-site instantiations, records with string or numeric keys, a supported subset of a union, bounded nested objects, optional fields, JSON values for `unknown` and array rest arguments. For overloaded functions the generator samples up to 12 declared overloads independently. A mutation must fit a generatable overload. The implementation signature alone cannot justify arbitrary argument combinations. Partial shapes never narrow a declared output or prove two signatures equivalent. An otherwise unsupported function with admissible examples can be exercised on those examples alone. Nullary functions with a result can run once per scenario. Check application preconditions for all generated inputs.

Guided runs start from property cases that reached new sites. They try comparison boundaries, strings, numbers, collection edits and combinations of previous arguments in small deterministic batches. The seed, type checks, input-size limit and additional case budget bound the search. An unavailable trace or exhausted search can end the loop early. A failed follow-up leaves earlier observations intact.

## How to read a lead

The terminal gives an ID prefix, the rule, a path and a line. The report contains the complete ID, related locations, what happened, the assumption to verify and the evidence. `pattern` identifies static evidence. `repeated` identifies an example with identical observations in two fresh executions. A score of 80 or higher puts a lead in the prioritized view. Scores are heuristic ordering values. They have no interpretation as probabilities, severity or confirmed impact. The All view retains exploratory disagreements, including invalid inputs, private helpers, intentionally different formatting and domain-specific preconditions.

New reports also record the `basis` for the ranking. Older reports retain their original scores and IDs.

- `contract` compares an observation with a declared type or a direct test expectation. Generated inputs can still violate application preconditions.
- `corroborated` adds evidence such as a reproduced reference result, an independent consumer of a missing route key, or a controlled comparison of call sequences. Only this group and contract contradictions can reach 80. Both can also score lower.
- `conflicting-contracts` marks disagreements between expectations, including a test that explicitly endorses behavior outside the declared type. Check which contract should change.
- `exploratory` covers hypotheses such as normalization in one pass, matching field names and optional arguments being forwarded. Repeating an observation alone cannot promote it.

| Engine | What it does | Check before acting |
| --- | --- | --- |
| `invariant` | Learns repeated field copies, link conventions and nearly complete handling of a closed union. Looks for a duplicated source, a bare link or one missing variant. | A fallback or alias may be deliberate. |
| `flow` | Resolves local bindings, aliases, optional parameters and consumers. Relates a query-building helper and sibling links to a destination that reads the same key. | Verify the fallback and whether the argument is required for this path. |
| `differential` | Compares similarly named functions with matching parameter shapes on shared inputs, including examples found for either implementation. | Verify that both functions should implement the same contract. The two outputs and the number of agreements are recorded. |
| `property` | Generates typed values including comparison boundaries, unions, arrays, objects, dates, nulls and omitted options. Checks exceptions, non-finite output, explicit return annotations and simple test expectations. | A type may permit inputs that application callers never send. Invalid-date errors and NaN sentinels are common. |
| `metamorphic` | Reapplies likely normalizers, reverses records in aggregate inputs, swaps symmetric inputs and checks comparator sign reversal. | Check ordering, ties, rounding, composition and output domains. |
| `state` | Feeds results back into transitions, tries duplicate and reordered events, compares shared calls with fresh calls, retries after failures, and compares overlapping local async calls with both serial orders. | Establish which sequences are legal and whether state should persist. This tests bounded in-memory operations. It cannot simulate a real database transaction or distributed scheduler. |

An engine can run with zero applicable checks. Subjects are patterns, functions, relations or pairs depending on the engine. Checks count evaluated relations or steps. One scenario can be used by more than one check. Skips can be unsupported comparisons, skipped groups or unfinished work. Neither the totals nor an empty prioritized list measure bug recall.

For history checks, discovery compares `A, B, A` with `A, A, A` and `B, B` at the same call positions. It ignores changes explained by repeating a single input. Priority requires a stable control and either a reproduced test expectation for the fresh call or a changed retry after a failed call. Even then, confirm whether the API promises isolation.

For inferred numeric relations and unanchored differential comparisons, values up to four representable floating-point steps apart can agree. This applies recursively to arrays and records. Integer pairs, zero boundaries, signs, comparator signs, literal expectations and state comparisons retain exact checks. A tiny but meaningful fractional difference can fall inside this allowance.

## Recheck complete modules

~~~sh
node cli.mjs discover --input scan.json --repo /work/project --execute --check-modules modules.json
~~~

This optional step uses an existing Vitest 4 installation under the project or `--deps DIR`. Use `--scratch DIR` to select an existing parent for disposable copies. The runner normally uses the OS temporary directory. When the temporary path contains a hash or question mark, discovery uses the current working directory to avoid import URL problems. You can also combine `--check-modules modules.json` with a fresh `--execute --out scan.json` scan. Keep LLM mode off.

The command selects up to ten prioritized peer, direct expectation or route checks. For a direct expectation with a plain JSON result, the generated check must reproduce the observed value and fail only the original literal expectation at the designated line, twice. For routes it uses test arguments that can be read as data, including local constants and shallow object spreads. It calls an exported builder with two distinct IDs, requires a sibling link to follow both, then checks whether the destination appears with the key missing for both. Example numbers refer to the zero-based source list in the check file. This confirms a missing key on an observed route. It does not prove each distinct source line was exercised, that the receiving page picked the wrong record, or that the omission violates a requirement.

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

The analysis uses Git blobs and the TypeScript standard library. It reads bounded, committed JSON metadata for relative imports, nearby tsconfig and jsconfig files, relative extends, baseUrl and paths aliases, workspace package names and export mappings, and imported declarations. A conventional `@/` alias can resolve under `src/`. It neither runs configuration plugins nor installs packages. Ambiguous names and unsupported mappings can remain unresolved. `scope.workspace` records the additional input digest, resolution counts, errors and whether a limit was hit.

Scan roots exclude dependency directories, test assets, declarations, some generated files, symlinks, binary blobs and files larger than 2 MB. A primary snapshot is limited to 15,000 files and 128 MiB. Supplemental inputs have a separate 24 MiB limit including metadata and fixtures. Local dependencies are bounded to 2,000 files and 12 levels. A batch can still miss a dependency or an example available to a broader scope.

Discovery excludes conventionally named helper modules only when a test reaches them through literal imports and no other in-scope production module reaches them. Unreferenced candidates stay in the scan. Computed imports, unknown aliases and out-of-scope consumers can change the answer. When applicable, `scope.classification` records the inputs and excluded paths. If test imports would exceed the limits with examples disabled, classification is skipped and helpers stay in scope.

The runner records object properties whose value is `undefined` as separate `undefinedPaths` alongside JSON values. Type checks reconstruct those own properties, distinguishing a missing key from a present one. Literal JSON checks and generated pair tests skip comparisons that would lose this distinction. Sparse arrays, undefined array elements and accessors are unsupported.

The local runner extracts supported functions and their referenced top-level declarations. Extraction skips domains with no usable inputs, unresolved imports, many clocks, JSX, generators and dependencies that appear to require separate top-level setup. It runs bounded examples in a separate Node process with permissions restricted and a cleared environment. Extraction can differ from application initialization. Generated inputs are synthetic or literal examples. Unsupported values, failed jobs, unstable output and parse errors limit coverage. The report records these gaps separately.

With `--full-modules`, eligible public exports can use the complete committed local graph, transpiled to CommonJS with a fresh module cache for each scenario. Module plans allow up to 32 files and 256,000 emitted characters per graph. The selected module budget is 33,554,432 source characters. Cycles use the partial CommonJS exports available at load time. Initialization, dynamic imports, browser and Node globals, missing dependencies and ESM-specific behavior can limit fidelity. The runner supplies no host package loader, installed dependencies or fabricated stubs. A separate measured copy watches statically recognized references to missing globals. If it observes a read, including one hidden by a fallback or a caught exception, the job is inconclusive. Unused names in other functions stay harmless. Dynamic property names and host behavior that depends on more than presence can still escape this check. Use the separate Vitest step for eligible checks with installed dependencies.

Run `--execute` only on trusted code. Node's VM and process limits do not isolate hostile code. Module checks execute complete imports with the installed dependencies. Use an appropriate disposable environment. Treat reports as private source-derived artifacts. Examples, values, messages, file names and paths may be sensitive. An adapter is trusted executable code that can access files or a network. Review it and its destination before enabling either model mode. Fingerprints detect changes when compared with a trusted copy. They are not signatures.
