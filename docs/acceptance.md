# Acceptance evidence · v0.4.9

The [retained run](../acceptance/v0.4.9.json) covers the [design’s §7 cases](../anti_slop_line_design_note_v0_4_9.md). All 110 local executions passed on 12 December 2026. The run used an isolated TypeScript product, simulated GitHub responses and controlled dates. It granted no live approval. See [installation](installation.md) and [phase evidence](operations.md#phase-evidence) for the checks required on the actual pilot.

| Group | Passed | Exercised |
| --- | ---: | --- |
| Core | 97 | TypeScript policy and controller tests, fixture Git repositories, signed HTTP requests and embedded PostgreSQL |
| Worker | 9 | Disposable Linux processes, real tool runs, holdouts, mutation and trim controls |
| Builder | 1 | Isolated guest, editable session, automatic feedback and 30 denied access probes |
| PostgreSQL | 2 | Restricted database logins, immutable record functions and the HTTP workflow with real worker output |
| Hosted | 1 | Two isolated controller containers on one private network, signed HTTP requests, two TLS logins, cross-instance deduplication and replay refusal |

The two PostgreSQL tests also run in the core suite with an embedded database. This gives 108 distinct test IDs. Several tests exercise more than one case. In the report, `cases.T9.fixtures`, for example, lists each relevant group and test ID. Match the pair to `tests` for the exercised behavior. The `observations` section retains engine output, artifact hashes and builder probe details.

## What each case demonstrates

The [hosted rehearsal](../test/hosted.integration.ts) uses a private Docker network with disposable PostgreSQL and a local certificate. It never connects to the hosted Supabase database or Vercel. The [measurement tests](../test/cloud.test.ts) exercise the initial profile and preflight identities. [Transfer tests](../test/transfers.test.ts) use payloads larger than the provider's default request limit. The [Sandbox lifecycle tests](../test/sandbox.test.ts) use a simulated SDK. They cannot certify a live VM, GitHub installation, human reviewer or landing path.

| Case | Local evidence | What to repeat or measure in the pilot |
| --- | --- | --- |
| T1 · Origin | [Record checks](../test/records.test.ts) reject a changed producer, missing suite, missing step or wrong bytes. [The HTTP workflow](../test/service.test.ts) reaches review with complete evidence. | Run both protected workflows with the actual App installation and match their artifact hashes. |
| T2 · Mixed classes | [Classification](../test/diff.test.ts) and [decision tests](../test/verdict.test.ts) combine all classes, emitted public declarations and budgets. D1 limits a mixed fix. D3 remains High/L0. | Inspect path mappings, public entry points and compiler results for the product. |
| T3 · Behavior | [Private cases](../test/worker.integration.ts) detect the missing boundary invoice and one-cent error. An absent base API cannot prove the old symptom. [Evidence tests](../test/verdict.test.ts) require the applicable approvals. | Use undisclosed examples, real bug reproductions and independent authors. |
| T4 · Mutation | [Selection and attribution](../test/mutation.test.ts) reject stale evidence and expose unmeasured tests. [Stryker](../test/worker.integration.ts) ran 11 mutants on the small fixture and all 99 mandatory mutants on the overrun fixture. | Compare actual mutation cost and missing attribution against the CI budget. Pilot scores remain advisory. |
| T5 · Deletion | [Selector tests](../test/trim.test.ts) preserve registration, live calls, side effects and release dependencies. [The worker](../test/trim.integration.ts) compares compiler output on both trees. | Verify product-specific discovery, dependency graphs, runtime registrations and flag providers. |
| T6 · Decoys | [Shadow tests](../test/trim.test.ts) reject incomplete controls, missed dead code and live proposals. [Knip](../test/trim.integration.ts) runs in default and production modes. | Insert fresh private decoys in the actual inventory. Repeat after changes and before controls expire. |
| T7 · Decisions | [Retry tests](../test/retry.test.ts) preserve draws, costs and holds. [Incident tests](../test/incidents.test.ts) exercise quarantine, repair, the sweep and queued copies. | Connect release receipts, incident reporting, repair approval and late defect attribution. |
| T8 · Independent review | [Governance](../test/verdict.test.ts), [signed operations](../test/operations.test.ts) and [solo consent](../test/solo.test.ts) check sponsor exclusions, escalation, drift, objections and recovery. | Enroll distinct humans. Protect the independent digest and rehearse an unavailable reviewer. |
| T9 · Identity and replay | [OIDC and pagination](../test/records.test.ts), [SQL](../test/sql.test.ts) and [the controller](../test/service.test.ts) cover attempt binding, duplicate and conflicting reports, moved bases, expiry during publication and recovery after a lost read. | Confirm observed GitHub IDs and permissions, exclusive writes, required source, strict checks and title-only squash. |
| T10 · Statistical decisions | [Independent arithmetic](../test/numerical.test.ts) and [graduation](../test/graduation.test.ts) reproduce the cutoffs and charge unsuccessful attempts. [Phase tests](../test/pilot.test.ts) exercise the 20-trim requirement with simulated dates. | Preregister the actual cohort. Collect independent reviews and elapsed clean release days. Synthetic observations earn no credit. |
| T11 · Builder access | [Broker tests](../test/broker.test.ts) inspect reachability and sanitization. [The relay](../test/relay.test.ts) verifies a branch, blank PR body and exact candidate using local Git objects. [The builder](../test/builder.integration.ts) reads its canary and fails each of 15 routes with and without a disposable credential. | Repeat on the actual account and launcher with equivalent disposable services. Independently check protected state and any external model connection. |
| T12 · Ongoing oversight | [Control tests](../test/controls.test.ts) cover reserved hosts, conflicting assignments, scoring, absence, overdue work, multiple holds and restoration. [A private proof](../test/worker.integration.ts) distinguishes a seeded variant from its real host. | Rehearse the first review with real people. Check whether timing or access to the PR gives the variant away. |

## Repeat the checks

Use the [local setup](../README.md#try-it-locally). The first command below checks the retained manifest and report. The second builds disposable images and runs the suite. The last checks the new local result.

```sh
npm run verify:report
npm run verify
npm run verify:report -- reports/latest.json
```

The input digest covers the design, source, tests, deployment files, SQL, examples and build configuration. It normalizes text line endings. The generated report and narrative guides are outside the digest. Run IDs, nonces, durations and image-specific policy digests can change between runs. Inspect the expected decisions, complete groups, probe results and agreement of artifact hashes within each run. An independent release reviewer still needs to verify the provenance of any submitted report.
