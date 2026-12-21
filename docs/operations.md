# Operating the anti-slop line

The [hosted measurement profile](hosting.md) initially accepts signed `threshold`, `observe` and `report` commands. Use `--kind measurement` with the generated public profile for that stage. The full policy and independent enrollment are required for the later workflow. Neither a preflight receipt nor an incoming webhook starts the pilot clock.

Start with [installation](installation.md). Use an isolated product for rehearsal. Keep the two observers, the broker and their secrets away from the builder. The local acceptance report exercises fixtures. It grants no authority over a repository.

[Phase evidence](#phase-evidence) · [One change](#one-change) · [Review](#review) · [Recovery](#recovery) · [Inspection and graduation](inspection.md)

## Sign an operation

The operator runs the CLI on a trusted machine. Set `LINE_POLICY` to the approved policy file, `LINE_ACTOR` to your decimal GitHub user ID, `LINE_OPERATOR_KEY_FILE` to your Ed25519 private PEM and `LINE_URL` to the HTTPS service origin. The session and worker environments get none of these operator keys. Use a protected directory for requests, answers, evidence and logs.

Each request below is the content of a YAML or JSON file. Use distinct files when preserving evidence. The CLI accepts a single operation at a time. Scalar IDs are strings. Times are UTC epoch milliseconds. Git object IDs use 40 lowercase hex characters. SHA-256 values use 64.

```sh
npm run --silent line -- schema > commands.schema.json
npm run --silent line -- schema --kind phase > phase.schema.json
npm run --silent line -- validate --kind command --input request.yaml
npm run --silent line -- send --input request.yaml
```

`sign` emits the signed envelope for offline transport instead of posting it. Send that exact JSON to `POST /v1/commands` within five minutes. The signature binds the operation, actor, current policy, time and nonce. The service consumes each accepted nonce once. If a response is lost, inspect status or the operator journal before retrying a write. Generating a second signature creates a distinct request.

Use `policy --policy FILE` and `spec --spec FILE` for their canonical digests. Defaults and normalization matter. `validate --kind KIND --input FILE` applies the same parser as the corresponding step. `digest --input FILE` gives both a canonical JSON digest of untyped YAML or JSON and the SHA-256 of the physical bytes. The CLI’s `help` lists the available kinds. Cross-field and authority checks run in addition to the generated schema.

## Phase evidence

### Phase 0 · Measure current work

1. Have an enrolled peer independently inspect the implementation, owner roster and digest file. The peer signs `{action: enroll, digest: "<parsed-policy-digest>"}`. The maintainer cannot do this alone.
2. The maintainer submits a [threshold](../examples/threshold.yaml) before recording measurements. Decide whether human minutes per shipped spec, rework rate or net surface growth would justify operating the line at L0. Register the budget, tasks and modules. Use the same budget as policy. Keep this first decision.
3. Keep current review and CI in place for at least two weeks. Record each stable change with [observe](../examples/observation.yaml). Include **every attempt**, including bounced and abandoned work. Keep the same ID when updating the outcome. Use `null` for unknown 30-day rework history and an empty list for confirmed absence. Import historical releases for mature rework exposure if available. Record signed net additions as `surfaceGrowth` on each shipped change if measuring surface. Missing measurements stay missing.
4. Register the fixed tasks and run [the paired probes](inspection.md#weekly-work) before cleanup. Run the inventory and seeded shortcut checks. Measure fresh mutation cost, plugin coverage, the observed test inventory and any attribution failures on the actual product. Rehearse recovery, the private network profile, protection checks and title-only squashing on disposable fixtures.
5. Request `{action: report}` as maintainer. `pilot.observed` holds the inputs for the current phase. Inspect `baseline`, `probes`, `drift` and the gaps. A filtered report changes the displayed reporting period. The phase comparison always uses its registered window.

Submit `advance` with the current policy digest, a `cases` mapping and the evidence section for this phase. The generated `phase` schema describes the **evidence** field. For example, the outer shape for Phase 0 is

```yaml
action: advance
evidence:
  policy: "<parsed policy hash>"
  cases: {}
  baseline:
    policy: "<same hash>"
    inventory: "<inventory digest from policy>"
    ciIdentities: "<ciIdentities digest from policy>"
    observations: "<pilot.observed.observations>"
    benchmarks: "<pilot.observed.benchmarks>"
    humanMinutesPerSpec: 25
    reworkRate: null
    surfaceGrowth: 0
    dataGaps: ["First 30-day rework cohort is still open"]
    build: true
    privateProduct: true
    network: none
    recovery: disabled
    enrollment: "<rehearsal report digest>"
    builderAccess: "<access evidence digest>"
    checks:
      frameworks: "<digest>"
      plugins: "<digest>"
      runner: "<digest>"
      attribution: "<digest>"
      mutations: "<digest>"
      dependencies: "<digest>"
      disposableCheckout: "<digest>"
      strictProtection: "<digest>"
      appSource: "<digest>"
      squashTitle: "<digest>"
```

Replace every placeholder and illustrative value with measured data. Record the actual evidence at an access-controlled location and retain it with its digest. The service verifies the ledger totals, the first two weekly probe sets, the budget and the registered threshold. A positive build decision requires measured work. A negative decision stops this pilot in measurement. An immature threshold metric cannot authorize a move forward.

### Phases 1–4 · Qualify each step

Run T11 with the actual builder account, image, launch options, credential arrangement and hosting plan, using equivalent disposable permissions and non-sensitive canaries. Run `builder-probe --image DIGEST --repo SESSION` from the trusted launcher. Check the denials with and without disposable credentials and compare the protected state before and after. Check the fresh-session, rejected-history, channel and verify-agent cases in [§7.2](../anti_slop_line_design_note_v0_4_9.md) separately. The built-in offline probe checks the guest’s isolation. It cannot establish permissions on a different host or protect against an operator who shares their shell.

An independent peer signs `{action: access, profile: "<LINE_PROFILE>", environment: "<rehearsal-digest>", probe: ...}` with the complete probe object. Keep the returned report hash. A policy or environment change invalidates that qualification. Repeat it before enabling enforcement. Start in `check` mode on disposable repositories. An affirmative rehearsal ends at `checked` and closes the external check as failed with the local reason `rehearsal-only`. Reserve fresh work for `land` mode.

The signed access record must match the current policy and builder profile for broker PRs, phase exits after the baseline, graduation and enforcement. The built-in probe hashes session refs, index, assignment and symbol data. Separately retain the before and after state of the protected disposable services. A network denial alone cannot certify permissions there.

| Current phase | Required cases | What to show before advancing |
| --- | --- | --- |
| 1 · Gate | T1, T2, T7, T8, T9, T11 | At least two weeks from the later of baseline exit and access approval. Use `pilot.observed` for `gateStart`, `liveAccess`, `reviewed`, `corrected`, `seeded` and `missed`. Add `fixtureArtifact`. All seeded cases and clean controls must pass. Corrections must be under 5% of reviewed changes. |
| 2 · Verification | T1, T3, T4, T12 | Register the catch rule before any control. Rehearse suspension and restoration. Submit `verification` with a real holdout receipt from `holdouts`, the measured `p95` within budget, and evidence for High-risk calibration, coverage, uncertainty, misses and restoration. Inadequate samples leave findings advisory. |
| 3 · Deletion | T5, T6, T7, T10 | Approve the standing spec first. Provide the measured `controls` and `drift` hashes under `cleanup` and attest `allPassed`. The controller also checks current D1 decoys, unresolved controls, holds and 20 distinct approved D1 releases with 14 clean days each. |
| 4 · Inspection | No automatic promotion | Keep the inspection schedule. Switch to `snapshot` through independent gate review before starting an eligible attempt. [Register and close each attempt](inspection.md#graduation) separately. |

Map each required case ID to the SHA-256 of its retained result for the tested release, environment and policy. The evidence includes human attestations for facts outside the service. The service can check shape and signature but cannot establish the truth of an external report from a digest alone. The checks, actual product results and the people responsible for them belong in the pilot record. All work stays at L0 through Phase 3. Phase exits never grant promotion credit.

## One change

1. The maintainer validates an [intent](../examples/invoice.yaml). Include the goal, criteria with stable IDs and named checks, hard surface allowances, internal-file budget, expected evidence outputs and major choices. The declared class is checked against the actual diff. The stricter result applies. A bug also needs the base symptom and protected fixture. See [behavior evidence](inspection.md#behavior-evidence).
2. Sign `new` with `spec` equal to the parsed object, `agent: true`, an author ID for the agent, and the human sponsor’s ID. Retain the returned `change`. Use `revise` with that same change and the approved replacement spec for a changed requirement or budget. Do not open a second ID to reset costs or a hold.
3. For an agent, request `{action: session, change: "C-…", targets: []}`. Transfer only the indicated directory to the qualified isolated launcher. A trusted operator may supply the approved trim targets. Give the builder no PR links, transcripts, private cases or previous plans. Start a disposable guest with `builder --image DIGEST --repo SESSION -- COMMAND ARGS...`. It reads `.git/line/assignment.json` and the approved symbol index. Edits get local feedback. Return the stopped working directory to the broker.
4. Sign `relay` with the change, session ID and an explicit `files` list including removals. The broker reads those paths and verifies the resulting tree, single parent, title and current base before creating a fresh branch. It opens a PR with its own title and a blank body. It ignores builder commits and PR text. For a human PR, use `agent: false` and the same current user ID for author and sponsor. Skip the builder and relay. A takeover requires the maintainer’s signed `takeover` and a fresh PR from that human.
5. Sign `{action: reserve, change: "C-…", pr: 17}`. Include `evidence` for declared edits, `policy` for a proposed gate configuration and `trim` for a standing deletion. The service resolves the live PR, exact pair, protected rules and observer plan. Save the execution ID. Webhooks trigger re-reads. They never approve a head or create a change ID.
6. Use `{action: status, execution: "…"}` to inspect progress, currentness, expiry, requested approvals and limiting rules. The observer workflows receive the opaque execution ID only. A lost dispatch response, outage or absent result withholds success until reconciliation or expiry. Retrying requires a fresh reservation. An unregistered rerun has no authority.
7. Complete the required [review](#review). For `land`, the App rechecks state and approvals on the serialized path and publishes success. It checks time limits and authority again after obtaining the merge token. If authority expires, the controller withholds the squash, requests a failing check and logs an alert if the update fails. On a successful squash it verifies the actual parent, tree and title. A lost reply is reconciled against the PR before any further write. A mismatch pauses the line.
8. Save a signed `cost` entry for each model invocation and human review, with the actual prompt version, token count, minutes and bounce status. The service computes observer CI time from check timestamps. Keep incremental human and rework minutes separate to avoid double counting. Use `bundle` with the execution ID for the protected audit record and `report` for cross-change metrics.

## Review

**Evidence review precedes the frozen decision.** A reviewer uses `packet` with the execution ID. `status.edits` lists the edit IDs. Exact spec outputs can be pre-approved. Protected edits always take the gate route. Undeclared weakening blocks the run. A declared edit needs its own reason and independent approval. Supply the whole updated `evidence` object before the decision freezes. The reviewer may explicitly `reject` a declared edit by ID. The narrow solo route is described below. It cannot authorize a gate change.

When available, `status.edits[].review` and `packet.analysis.reviews[editId]` explain the detected change, including coverage limits, workflow commands and property-test budgets. These diagnostics have no effect on edit IDs or the gate route.

For each declaration, match `status.approvals[].edit` to the ID and read the exact reason in `packet.evidence.declared`. Use the packet hash returned by `status`. Each approval binds the edit **and its justification**. If a reason changes, renew that approval even when the head stays the same. Other unchanged declarations retain their own packets. An older approval covering only an edit ID cannot authorize the new packet.

For a gate request, inspect the existing and proposed policies, sponsor, author list and open objections in `packet.gateReview`. Use an eligible peer from the **current** roster. Submit an approving GitHub review on the exact head with one line per requested packet. For example

```text
anti-slop/gate <gate packet hash>
anti-slop/approve <evidence packet hash>
```

Use actual hashes without angle brackets. The service reads the latest effective review per person. Keep any still-required lines when replacing a review. The sponsor cannot approve the change to the gate. A new head, spec, policy or packet requires renewed review. Use `gate-close` to withdraw or reject. After a revised diff, resolve outstanding objections individually with `resolve`. Missing independent approval freezes promotions and escalates after 24 hours. Ordinary work continues under the last approved policy.

**Routine review follows a would-merge decision.** Check `{action: inbox}`. Open each item with `review` and the change ID. Review the supplied diff against the spec before consulting the PR. Return `respond` with the change, displayed tree, `choice` of `approve`, `fix` or `reject`, and a concrete reason. Use `fix` for a material defect. Style comments stay separate. Keep processing the inbox if another review appears for the same host. The [control owner](inspection.md#blind-controls) handles scoring privately.

A signed response records feedback. For a required merge approval the assigned human also submits an approving GitHub review with `anti-slop/approve <status.merge>` on a separate line, retaining any other required lines. An active request for changes holds the merge. Never send packet hashes to a builder. A changed candidate gets a new reservation and approval.

### Verify rewritten tests

When source and tests change together, the protected build worker replays ambiguous assertion rewrites after the ordinary suite passes. It prefers the same file and full title. For a rename or move it can pair one missing registration with one new registration if the actions, checked expressions, positions and test options match. A pair adds a replay without clearing static loss findings. The result names the candidate test and, for a move or rename, its `original` identity.

The worker also replays eligible retained tests when setup or inputs change around existing checks. For example, a test might switch from 175 to 50 while the implementation removes a price cap of 100. Running the old input against the candidate exposes the lost check. A single setup notice can cover multiple tests. Each replay has its own scope and approval identity. Dynamic, repeated, disabled and parameterized registrations cannot establish a unique setup replay.

For a setup-only replay that demonstrates changed intent, use the edit ID in the target's `edits` array for a declaration and independent review. An exact spec entry can name `test-setup-changed`, the file path and the full test scope. A routine setup change with four passing cells requires no additional approval.

When a directly imported assertion helper changes, the worker runs the consuming test even if its file has no edits. The corresponding helper travels with the tests. Changes mixed with unrelated implementation edits in an external helper can leave the comparison unverified. A failure in the helper needs an assertion frame and a matching caller inside the test. A hook failure cannot establish a lost check.

The worker runs both test versions against both implementations, twice in fresh guests with pinned tools and the base TypeScript configuration. Tests in the same file share runs on each revision. Conventional test directories travel with the tests. Local scans and history audits never execute replay.

Inspect `rewrites` in the decision status or review packet. Each row includes the four outcomes when a matching observation is available.

| Outcome | What to review |
| --- | --- |
| `lost-check` | The original test catches the change. Its replacement passes on both implementations. Preserve the warning and supply separate evidence for any criterion relying on this check. |
| `changed-intent` | The new test fails an assertion on the base and passes on the candidate. For a mapped criterion, confirm the change through an exact spec entry or independent approval of each affected declaration. |
| `both-pass` | Both tests accept both implementations. The replay establishes no distinction between them. |
| `unverified` | The observation was missing, stale, unstable, incomplete or ambiguous. Compilation, setup failures and missing, skipped or duplicate tests cannot establish a behavior change. |

Replay cannot grant independence or replace mutation, holdout, regression or declaration requirements. A green candidate suite can still have an unmeasured criterion. Look for `rewrite-intent/` and `separate-evidence/` in the decision when reviewing what remains.

### Solo maintainer

[GitHub does not accept approval by a PR’s own author](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/approving-a-pull-request-with-required-reviews). The controller has a separate, signed L0 path for ordinary evidence edits in maintainer-authored work when no second reviewer is available.

1. Obtain a verify-side `summary` through `project`, `advisor` and `advice`. A separately authorized verification operator submits it. The author cannot attest to their own summary. Keep its returned `ref`.
2. In `evidence`, include each edit and reason in `declared`. Add a `solo` entry with the edit ID, reason and `summary` set to the recorded reference. For each edit send `solo-evidence` with the execution, edit ID, corresponding packet from `status.solo` and the reason a second human is unavailable in `unavailability`. A change to the reason invalidates the packet.
3. After a fresh would-merge decision, review the exact work and sign `approve-solo` with the execution and `status.merge` packet. This route cannot clear a gate, a repair, an outstanding control, independent criterion evidence or a hard failure. It earns no graduation credit. Existing GitHub protections remain in force.

### Release

**Release at merge** uses the verified merge time. For **separate release**, keep deployment blocked. Sign `approve-release` when required using the execution ID and `status.release`. The maintainer submits `release` with the exact merge SHA and execution ID from the release process. Require `release: true` for that SHA and tree. A deployment system must enforce the answer and synchronize this event with actual exposure. This service does not deploy the product. An expired result requires `renew-release` on the original execution and merged SHA. Re-run both required observers, review the renewed packet and use the new execution. The original draw, review history and costs remain.

## Recovery

- **Failed or rejected change.** Review the limiting rule. Use a fresh `session` under the same change. Flagged files are restored to the approved base. The broker keeps disjoint safe work and supplies a description of the finding. Use `return-advice` for one optional improvement request. After two fix rounds use `takeover`. A corrected execution can be linked with `correction` by an independent reviewer. A failing suite cannot be cleared by an identical rerun. Investigate both root cause and flakiness. Use `abandon` to record a withdrawal once outstanding controls have been handled.
- **Gate or policy drift.** The maintainer may `pause` immediately. Keep the last approved rule set available. Install the independently approved replacement and update the protected digest after its gate change lands. Restore any missing branch restrictions. An enrolled independent reviewer signs `unpause` with the cause and reconciliation evidence. In active check or landing mode the service reads protection again before clearing policy drift or a landing mismatch. Requalify access. Reapprove stale intent with `revise` and reserve fresh work. Do not resubmit a landed candidate.
- **Lost reviewer access.** Prefer an existing backup. Exceptional recovery requires the previously designated authority and evidence for every unavailable reviewer. Check `schema --kind recovery` for the ticket. Set only the independent signer’s `LINE_RECOVERY_KEY_FILE` and use `sign-recovery --input ticket.yaml`. An operator submits the resulting `recovery` command with their own signature. The action changes the roster only. Reconcile the new digest, re-enroll access and resubmit pending gate changes for independent approval. Counters, objections, failed attempts and holds persist. Refusal, silence and conflicts never count as unavailability.
- **An escape or shortcut.** Use the [incident procedure](inspection.md#incident-response). A merged shortcut requires repair and a queue sweep even if the product has not been released.
- **Service or GitHub outage.** Preserve the database, keys and execution IDs. Restore access and inspect `status`, `notices` and the retained bundle. Jobs reaching expiry fail. Inspect the actual base, parent, tree and check before reconciling a landing mismatch. Never restart an uncertain write by hand.
