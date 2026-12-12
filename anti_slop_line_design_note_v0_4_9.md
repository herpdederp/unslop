# Anti-slop line

**Design note · v0.4.9 · 12 December 2026 · Pre-pilot proposal**

## One-pager

An agent can add a second invoice service, weaken a test and still deliver a green build. This process asks what the user requested, what changed and which checks actually ran. A controller that never executes the change decides whether the exact tree about to land meets policy.

> **Pilot.** Measure one TypeScript repository for two weeks. Require human approval for every merge (L0) through Phase 3. Record what would have passed before the reviewer sees it.

### Three rules

1. **Deterministic checks govern the merge.** Model judgments and pilot mutation scores only advise or route.
2. **Separate authorship from verification.** Prove builders cannot change gates. Agent sessions read only what a trusted broker gives them and hand each other nothing outside the gates. A protected setting decides whether that includes commit history. An independent human must approve every gate change. Any recovery authority must be named in advance.
3. **Earn autonomy from observed decisions.** Prevented defects count against the class. A shipped defect, a missed blind control or an overdue audit returns affected work to human approval.

### The line

1. **Intent.** Approve a spec with criterion IDs, a surface budget and a declared class.
2. **Write-time context.** Give builders local rules, existing symbols and fast feedback after edits.
3. **Deterministic gate.** Check types, lint, boundaries, surface, evidence edits and the full test suite.
4. **Behavior.** Show evidence for each criterion. Reproduce fixes, run hidden scenarios and measure mutations on the candidate.
5. **Merge.** Verify the producer, candidate tree and artifact. Apply the highest risk and lowest permitted level, including any holds. Record the proposed verdict and enforce approvals on the tree that lands.
6. **Cleanup.** Start with narrowly allowed type-only edits. Prove what was unused before the deletion and verify what remains.
7. **Inspection.** Replay defects and shortcuts. Find eligible dead decoys and preserve live ones. Repeat fixed tasks to measure maintenance cost.

### First implementation decision

Use GitHub Actions in a protected CI repository. A supervisor observes disposable workers that run without credentials. It submits results to an authenticated endpoint. The controller reads append-only records from PostgreSQL, reconciles them with the exact Actions attempt and publishes the required GitHub App check.

**Graduation.** Register the sample and blind controls before each attempt. Count every attempt and report the likelihood of passing both requirements. Register the catch-rate rule and its schedule before measuring it, and report how often it will pass. Track review time, abandoned work, public surface and escaped defects alongside delivery.

---

## About this note

This is the final design draft before a pilot that begins with two weeks of measurement on one TypeScript repository. GitHub.com and GitHub Actions are the reference environment. The protocol and acceptance tests describe intended behavior. No repository configuration, pilot outcome or measured reviewer accuracy is assumed.

Version 0.4.9 applies the six findings of the v0.4.8 review. Agent sessions now receive their inputs from a trusted broker. The history setting from v0.4.8 is recorded as a relaxation, with a one-way switch to `snapshot` before graduation.

### Changes since v0.4.8

| Review finding | Change | Where |
| --- | --- | --- |
| 01 · `full` is a relaxation | The history setting is recorded as a relaxation of the v0.4.7 limit and as a local hypothesis. The pilot starts under `full`. Probes measure both settings against a planted, reverted shortcut. | Rule 2, §3.7 · T11 |
| 02 · Switch to `snapshot` | `full` ends before the first graduation attempt and never returns. A missing setting means `snapshot`. The bundle records each session’s setting and inputs. A candidate written under `full` stays at L0. | Rule 2, §§3.5, 5.1 · T10, T11 |
| 03 · Builder reach | Agent sessions hold no credential for the product repository. A session broker supplies their inputs and relays their output. The deletion selector runs under the supervisor. The repository and network conditions are stated. | §1, Rule 2, §§3.6.1, 4 · T11 |
| 04 · Commit messages | Every merge is squashed under the pull request title, which the broker writes. Builder-written messages and descriptions stay off `main`. | Rule 2, §3.5.1 · T11 |
| 05 · Control with no host | The verify side reserves a host privately, so an active class no longer caps by chance. A control placed under an unavoidable cap takes a random position and stays out of the catch-rate cohort. | Rule 3 · T12 |
| 06 · Catch-rate gate | The cohort has a registered density and scope. §5.2 estimates how often the gate passes and what it adds to the schedule. The build decision weighs both. | §§5.2, 6 · T10 |
| Smaller points | A merged shortcut is an escape at merge. The base run of a new check is the sweep for merged copies. Sanitized work is defined. The setting joins the protected list. The threshold case in T10 is corrected. | Rules 2–3, §§3.3.1, 3.7 · T7, T10 |

### Reading guide

| Section | Where to start |
| --- | --- |
| Revision history | Decisions retained from v0.4.1 to v0.4.8 |
| 1 · Scope | Threat model, terms and exclusions |
| 2 · Rules | Builder reach, review authority, enrollment, sampling, suspension and restoration |
| 3 · Workflow | Intent, checks, the controller, cleanup and inspection |
| 4 · Implementation | TypeScript tools and protected services |
| 5 · Evaluation | Metrics, attempt sizes and the effect of blind controls |
| 6 · Build order | Phase exits and the decision whether to build |
| 7 · Acceptance | Twelve tests, including recovery, scoring and post-promotion checks |
| 8 · Sources | Engineering precedents and primary references |

**Pilot boundary.** All merges stay at L0 through Phase 3. Register build criteria before collecting the baseline. Test the policy on fixtures before granting automated merge authority.

---

## Revision history

### Changes in v0.4.8

Version 0.4.8 made builder access to commit history a protected setting and listed the change as a clarification. The v0.4.8 review found that it relaxed the v0.4.7 change for finding 03. Version 0.4.9 records it as a relaxation.

| Change | Kind | Where |
| --- | --- | --- |
| Builder access to commit history is a protected setting, `full` or `snapshot`. `full` was allowed only while every class was at L0. | Relaxation | Rule 2, §3.7 · T11 |

### Changes in v0.4.7

Version 0.4.7 applied the six findings of the v0.4.6 review.

| Review finding | Change | Where |
| --- | --- | --- |
| 01 · Shipped defect in an audit | A reproduced defect on a control’s host is recorded under the rules for real work: an intervention before release, an escape after it. The release boundary is defined. | Rule 3 · T12 |
| 02 · Control with no host | A control that falls due with no review to host it caps the class at L0 and takes the next eligible change. The wait is documented and is not a lapse. | Rule 3 · T12 |
| 03 · Earlier attempts still readable | Each session receives a snapshot of the approved base and the current sanitized work, without commit history or earlier attempts at the same change. Version 0.4.8 restored commit history under `full`. | Rule 2, §3.3.1 · T11 |
| 04 · Queued copy | After a merged shortcut, landings pause until the repair lands and the new check is independently approved and run on queued candidates. | §3.7 · T7 |
| 05 · Catch-rate decision | The floor becomes a registered decision rule with a cohort size and an uncertainty rule. The `1/d` adjustment is removed. | §5.2, §6 · T10 |
| 06 · Retiring steps together | The combination of advisory steps to keep is replayed before any step is retired. | §3.7 |
| Baseline | A change and its retries count once. Costs are summed over every retry. A rising bounce rate is investigated before it is attributed. | §5, §6 |

### Changes in v0.4.6

Version 0.4.6 tightened the v0.4.5 safeguards after a closer reading of one study.

| Change | Kind | Where |
| --- | --- | --- |
| A builder reads `main` and its own change only, and every change starts in a fresh session. A rejected attempt now leaves the branch history as well as the working tree. | Correction | Rule 2, §3.3.1 · T11 |
| A merged shortcut is removed from `main` ahead of other merges, and the new check sweeps the repository for copies. | Addition | §3.7 |
| Bounced shortcuts are reported per change with their token and CI cost. | Addition | §5 |

### Changes in v0.4.5

Version 0.4.5 added three safeguards drawn from published reports on agent pipelines.

| Change | Kind | Where |
| --- | --- | --- |
| After a caught shortcut, the retry starts in a fresh builder session with the flagged edit restored. An agent that has seen a shortcut tends to repeat it. | Addition | §3.3.1 · T11 |
| Builders get no writable memory that a later session reads. No verify-side agent reads the builder’s transcript, plan or description. | Addition | Rule 2 · T11 |
| Advisory agent steps report their cost and findings. A step whose removal changes nothing after a model upgrade is retired. | Addition | §3.7 |

### Changes in v0.4.4

Version 0.4.4 recomputed the §5.2 figures and changed how blind controls are built, scored and interpreted.

| Change | Kind | Where |
| --- | --- | --- |
| The pass rates now show what the catch rate does to them. Four catches in four only show a rate above 47%, and two experiments found rates of a half or less. A floor is set before Phase 2 measures the rate. | Addition | §5.2, §6 · T10 |
| Each control is hosted on a real pending change. A sole reviewer would recognize a control that arrives as extra work. | Addition | Rule 3 · T12 |
| A different defect found on a control, and reproduced by a test, voids the control and counts as a real intervention. It was scored as a miss. | Correction | Rule 3 · T12 |
| A reviewer can register an absence in advance. An overdue control during a holiday no longer fails the open attempt. | Addition | Rule 3 · T12 |

### Changes in v0.4.3

Four findings from the review of v0.4.2.

| Review finding | Decision in v0.4.3 | Verification |
| --- | --- | --- |
| 01 · Reviewer replacement | A previously designated independent authority verifies unavailability. A refusal remains binding. Recovery invalidates pending approvals. | Rule 2 · T8 |
| 02 · Oversight after promotion | A missed control or overdue audit immediately caps the affected classes at L0. The controller checks deadlines even when no promotion is underway. | Rule 3, §3.5 · T12 |
| 03 · Correctly caught controls | Classify controls privately before review. Catching the planted defect has no effect on the real intervention count or sample size. | Rule 3 · T7, T12 |
| 04 · Chance of passing | Separate the chance of clean real work from the chance of passing both real reviews and blind controls. Account for random L1 workload. | §§5.1–5.2 · T10 |

### Changes in v0.4.2

Version 0.4.2 aligned the one-pager with the three rules, clarified heading levels and the invoice date example, and added the following safeguards. The four changes in v0.4.3 refined them.

| Area | Retained in v0.4.3 |
| --- | --- |
| Observer identity | Register the CI and verification repositories separately. Pin the dispatch API version and reconcile the exact workflow attempt. |
| Isolation | Test permissions from the actual builder environment. Include a runner-tampering fixture among seeded shortcuts. |
| Continuity | Enroll a backup reviewer where available. An exceptional replacement resets every class to L0. |
| Human review | Use blind defects as positive controls. Record catches and misses separately from actual changes. |
| Measurement | Show the demands of each attempt. Decide what baseline results justify building the controller before measuring. |

### Decisions carried forward from v0.4.1

| Finding | Adopted rule | Check |
| --- | --- | --- |
| 01 · Origin | The supervisor records observed checks. The controller verifies the exact Actions attempt, full suite and tested artifact. | §§3.5.1–3.5.3 · T1, T9 |
| 02 · Authority | Combine levels and ceilings across classes. Protect gates from self-approval, including proposals written through an agent. | Rules 2–3 · T2, T8 |
| 03 · Behavior | Track the author of each criterion’s evidence. High risk needs independent evidence. Name snapshot outputs precisely. | §§3.1–3.4 · T3 |
| 04 · Mutation | Run fresh pilot measurements. Report actual counts and unmeasured tests. Correct for repeated calibration attempts. | §§3.4.1, 5 · T4, T10 |
| 05 · Deletion | Match emitted code and public types for D1. Use the default graph for D2. Keep all D3 clusters High/L0. | §3.6 · T5 |
| 06 · Decoys | Exercise the real selector. Require dead, live and exclusion controls. Reject incomplete runs. | §3.7 · T6 |
| 07 · Intervention | Preserve prevented defects, sample assignments and unsuccessful attempts. Review promotion one class and one level at a time. | Rule 3, §§5.1–5.2 · T7, T10, T12 |

The seven original findings came from the v0.3.1 review. Version 0.4.1 consolidated the two v0.4 drafts, specified who reviews gates and how the supervisor reports results, and introduced the allowance for repeated attempts.

---

## 1. Scope and terms

### Scope and threat model

Start with one TypeScript repository and any coding agent. The builder may take shortcuts, misdeclare risk, weaken evidence or read anything it can reach. It has no administrative authority over CI or repository policy. The maintainer’s own administrative rights over the App, the CI repository and the database are outside this model. The reviewer keeps the approved policy digest outside the product repository so policy changes can be checked independently. The controls also cover mistakes, stale results and concurrent changes.

A protected CI workflow supplies the real build environment in disposable workers. A separate environment runs private scenarios against the built artifact. The controller never executes candidate code.

The reading limits in Rule 2 hold only for a private product repository and for agent sessions whose network access is limited to the model provider, the package registry and the session repository. Record both in Phase 0. A public repository lets a session read what Rule 2 withholds. Open egress lets one session leave notes where a later one can read them. Either blocks enforcement under T11.

### Failure modes

| What can go wrong | Primary control |
| --- | --- |
| A feature grows beyond the request or packs complexity into an existing file | Approved surface budgets, complexity limits and criterion checks |
| Two agents build the same helper | Symbol index, clone detection and a fresh comparison before merge |
| Tests get weaker or stop running | Evidence review, protected suite selection and trusted execution records |
| Tests assert little or mock all real behavior | Independent criterion checks, regression tests and advisory mutation findings |
| Reviewers quietly correct defects | Frozen pre-review decisions and a record of material interventions |
| Obsolete code accumulates or a cleanup removes live behavior | Standing deletion specs, two-tree checks and eligible decoys |
| A gate silently stops working | Known bugs, seeded shortcuts and required positive controls |

### Terms

**Builder** means the person or agent authoring a change. The **supervisor** is trusted CI infrastructure that observes execution. The **controller** evaluates recorded results and publishes the merge verdict. The **verify side** owns private scenarios and decoy manifests. The **session broker** is trusted infrastructure that gives each agent session its inputs and carries its output back as a pull request.

A **spec delta** defines the approved behavior and surface budget. **Hard surface** includes cross-package exports, public class and interface members, endpoints, schema fields and dependencies. **Soft surface** counts new internal files.

The **base** is the exact state before applying the change. The **candidate** is the tree that would land. **Evidence** includes test results and the assertions, types, settings, thresholds, baselines and suite membership that give those results meaning.

### Out of scope

Use existing engines. Defer a custom linter, ADR router, MCP server, sparse worktrees, dashboards and additional languages. Report near-duplicates without consolidating them automatically. Do not prune tests on redundancy, delete flaky tests on a timer or introduce runtime tombstones during the pilot. Stale flags have a separate rule in §3.6.

---

## 2. The three rules

### Rule 1 · Deterministic checks govern the merge

Compiler, lint, formatting, boundaries, hard surface, evidence routing and the ordinary suite can block when enabled. Behavioral verification adds criterion evidence, regression checks and applicable scenario results. The controller determines the required set from protected policy before evaluating outcomes.

Semantic duplication, overbuilding, property reviews, docstring mismatches and uncalibrated measurements can attach a finding, return a change once or raise risk. They cannot supply an approval or independently fail the merge. Mutation and zero-kill findings remain advisory through Phase 3.

### Rule 2 · Separate authorship from verification

| Actor | Responsibilities and limits |
| --- | --- |
| Trusted runner and supervisor | Fetch the approved base and candidate with a read-only token. Strip credentials and checkout metadata before starting candidate code. Invoke pinned tools directly from protected policy and observe execution outside the writable worker. |
| Candidate worker | Run installation, builds, tests, mutation and the app without tokens, secrets, signing keys, privileged sockets or access to private scenarios. Discard the environment after the run. |
| Verify side | Fetch the immutable artifact in a trusted process. Hash the bytes, run the app separately from scenario files and return an authenticated result with the tested digest. Keep private inputs and decoy labels isolated. |
| Controller | Verify producer identity, results and approvals. Compute risk, maintain the decision history and publish the required check. Never run candidate scripts, plugins or configuration. |
| Session broker | Give each agent session its own repository holding only its permitted inputs. Open the pull request from the session’s output under a title the broker writes. Return gate findings to the session, in words after a flagged edit (§3.3.1). Record the history setting and a digest of the inputs for the controller. Never run candidate code. |

Agent sessions hold no credential for the product repository. A credential that can clone it can list every branch and the head of every pull request, closed ones included, so a fork or a restricted credential cannot hold the reading limits below (§8). Builders cannot modify trusted workflows, read repository secrets or write to the controller’s records. The main repository holds no credential for the verify repository. Verify these limits from the builder’s environment before enforcement (T11). Access to a maintainer token fails the test.

#### What an agent session can read

**Channels between agents.** A shortcut can pass from one agent to another through code, shared memory and plans (§8). Start every change, and every retry, in a fresh builder session. The session broker gives each session its own repository, the session repository. It holds the approved base, the generated symbol index and the current sanitized work. The session does not read other branches, pull requests, review threads or earlier attempts at the same change. The controller keeps those records. Give builders no memory, notes or instruction files that they can write and a later session will read. Code that passes the gates is the only thing one builder hands to the next, and rule files change only as gate changes. Verify-side agents receive the spec and the diff. They never receive the builder’s transcript, plan or description of the change.

**Sanitized work** is the change’s current tree on the approved base. It carries no branch history and no commit messages, and any flagged edit is restored to its base content (§3.3.1). Files that a session leaves outside that tree go no further.

**Commit messages.** Squash every merge and set the squash message to the pull request title alone. For an agent-authored change the broker writes that title from the change ID, the spec ID and the class. A session’s own commit messages and description never reach `main`, where a later session could read them as notes.

**History setting.** Commit history on `main` is a protected setting with two values. Under `full`, the session repository carries the history of `main`, so builders can read log and blame. Under `snapshot`, it carries the files without history. The setting is part of the protected policy, and a missing value means `snapshot`. The pilot starts under `full`.

`full` relaxes the limit that v0.4.7 set. A reverted shortcut stays readable in history. The regression check written for it stops the same edit, and a variant of the strategy can pass. In one preprint, a line saying that an audit had reversed an acceptance cut copying from 96% to 68% (§8). Neither preprint tests commit history as a channel, so the effect of `full` is a local hypothesis. The probes in §3.7 measure it under both settings. Until they do, the safeguards against a variant are the evidence detector and L0 review.

**Switching to `snapshot`.** `full` is available only before the first graduation attempt. Switch to `snapshot` through gate review before registering one. The switch is one-way. No cap, suspension or demotion restores `full`. The broker records the setting and a digest of the inputs it gave each session. An agent-authored candidate written under `full`, or with no input record, stays at L0 and outside graduation (§3.5).

#### Who can approve

The maintainer may approve ordinary agent-authored work. Declared evidence edits require a non-author human. No builder may waive its own mutants or failures. Intent approval binds to the spec hash and named outputs. Match each new diff against it. Review approvals and waivers bind to both diff and spec hashes and expire if either changes.

**Solo maintainer.** A verify-side agent summarizes maintainer-authored work. With no second human available, record any self-approval at L0 and exclude the change from graduation. Only ordinary evidence edits qualify for this exception, each with its own recorded reason and approval. All hard checks still apply.

**Gate changes always need independent review.** A solo exception cannot cover a protected path, a controller, CI or history setting, a reviewer or producer identity, or any change to who can approve a merge. An agent can summarize a gate change but cannot approve it. The next section specifies the review procedure.

---

### Rule 2 · Independent gate review

> **One independent approval is required.** At 24 hours, notify the reviewer and maintainer. The change stays blocked. Elapsed time never grants permission or proves unavailability.

#### Establish authority before enforcement

Enroll an independent engineer, such as a trusted peer or contractor, and a backup if available. The maintainer and reviewer record the approved policy digest, reviewer IDs, supervisor identities and App configuration outside the product repository. Read access suffices for review. Ordinary roster edits require current policy approval. Until initial approval, measure at L0 under existing protections.

Pre-enroll a separate independent recovery authority. Record its verified ID, acceptable evidence of unavailability and signing method. Protect this record under the existing policy. The maintainer, author, sponsor and replacement are ineligible to authorize recovery. Without a valid prior designation, exceptional replacement is unavailable.

#### Ordinary gate review

| Stage | Controller action |
| --- | --- |
| Submit | Mark the change High/L0. Treat the human directing an agent as an author. Record the sponsor. Register maintainer-accepted requests only. Unsolicited forks cannot freeze promotions. |
| Wait | Freeze all promotions while any registered request lacks independent review. Keep unrelated work under the last approved policy. An eligible backup may cover an absence. |
| Verify | Require an eligible enrolled non-author’s current GitHub approval on the head commit. At landing, match the digest in that review to the controller’s packet covering head, diff, spec and active policy. |
| Resolve | Edits restore the hold. Rejection or withdrawal closes the request without applying it. Use the old policy through landing, then activate the change and recheck affected verdicts. |

#### Exceptional roster recovery

1. **Prove absence.** Document that all enrolled reviewers are unavailable. Refusal, a requested revision, a conflict on one proposal or silence alone never qualifies. If proof or authorization is missing, keep the gate blocked under existing policy.
2. **Change the roster only.** Verify the designated authority’s single-use signature over the policy digest, evidence and replacement ID. Pending proposals stay blocked. Objections follow the work across backups, reopens and replacements until addressed. Another approval alone cannot clear one.
3. **Reset authority.** Return every class to earned L0. Close and charge open attempts without resetting their counters. Invalidate all pending approvals and queued verdicts. Keep the audit trail and require fresh review.

**Emergency stop.** A maintainer may pause automation immediately. Policy drift suspends automated merges and promotions until independently reconciled. Restoring authority requires review.

---

### Rule 3 · Earn autonomy from observed decisions

Each class starts at L0. Keep its earned level, ceiling and any temporary restriction separate. Phases 0–3 cap all classes at L0. Promotion requires the evidence in §5.1 and human sign-off.

| Level | Review requirement |
| --- | --- |
| L0 | A human approves every merge. Freeze the proposed decision before routine human review. |
| L1 | Independently select each eligible change with probability one in five. Hold selected changes before merge, or before deployment on a separately controlled release path. Keep those samples separate. |
| L2 | Independently select one in twenty changes for review within seven days of merge. All other mandatory approvals still apply. |

Draw privately once per stable change ID before review or release. Retries, rebases, reopened PRs and replacements keep the same draw, outstanding holds, costs and fix-round count. Review approvals expire if the diff or spec changes.

#### Record real changes in order

1. **Freeze the decision.** Before review, save hashes, classes, results and what the controller would have decided with only routine human review removed. Keep independent approvals, exceptions and failed checks in force. Distinguish would-merge, blocked and awaiting evidence.
2. **Record a material intervention.** A reviewer prevents a real defect, unsafe deletion, missed requirement or weakened safeguard on a would-merge change. Record the reason, classes and reviewer. Fail the affected attempt immediately, even if the change is fixed or withdrawn. Style comments and blind controls are excluded.
3. **Follow the release.** Preserve revisions, abandoned work, release dates, pending observations, reverts and late reports. Each eligible ID counts once per class. Require completed review and 14 clean released days.

#### Eligibility and demotion

Enroll only genuine would-merge decisions under all active checks. Exclude blocked, self-approved, manually verified or exceptional changes before the outcome is known. Exclude any change written under `full` from a graduation attempt. A sampled hold alone does not disqualify a change. Never replace an enrolled case or credit a rescued retry.

A material intervention or revert ends an active attempt. An escaped defect or bad deletion resets the affected earned level to L0, even after promotion. Keep the failed attempt, invalidate the affected decision and recheck queued work. A temporary suspension cannot erase this demotion.

**Release boundary.** A defect caught before the change is released is an intervention. A defect found after release is an escape, including one found by an L2 audit or during a blind control. Where a merge deploys, the merge is the release. Merged work that still awaits deployment is before the boundary. A merged shortcut is the exception. It is an escape once merged, deployed or not, because later builders read `main` (§3.7).

> **Example.** A reviewer catches a real defect on change 30. The attempt fails. Correctly catching a privately marked control at the same point would leave all 29 real observations intact and the attempt open.

---

### Rule 3 · Blind controls and ongoing oversight

Blind controls test whether human review still catches defects that the automated checks miss. They stay separate from real work throughout the process.

#### Prepare and schedule controls

The verify side selects one known defect per control from replayed escapes or surviving mutants. It must pass the normal checks and fail a private test. Before assignment, commit the control ID, class, fault, scoring key and due time to a protected, append-only manifest. Use the normal review or audit interface and hide the label. Simulate merged state for L2 audits. The controller must block every control from merge and release, regardless of the verdict.

**Host each control on real work.** A sole reviewer knows which work was requested and would recognize a control that arrives as extra work. Present the seeded variant of a real pending change in that change’s place on its first review, or in place of the merged change for an L2 audit. After scoring, the real change takes its normal review or audit.

For each graduation attempt, register `c = max(3, floor(n / 10 + 0.5))` controls for `n` required real reviews. Place them privately at random among those reviews. Require all four for the first L0 attempt and all seven for the first L1 attempt. Controls never fill real sample slots.

**Outside an attempt.** For each active L1 or L2 class, insert one randomly placed control per ten real reviews, with at least one in every 30-day window. Count windows from the day automation starts or restarts in the class. Count a class as idle after 30 days with no real changes. Require a fresh catch before restarting automation.

**During an attempt.** The registered schedule replaces the recurring schedule. If 30 days pass without a real sampled review in an active L1 class, add a control then and every 30 days until sampling resumes. These extra controls must pass and cannot replace registered ones. Changing attempt status never cancels a pending control.

**Reserve a host.** Sampling may supply no review to host a required control. With 20 eligible L2 changes, the chance of no audit draw is 35.85%. The verify side reserves a host privately instead of waiting for one. When a window opens outside an attempt, it draws a time in the window’s first three weeks. If no control has been hosted in the window by then, the next eligible change hosts one, whatever its own draw. For an extra control during an attempt, it draws the time within the following week. Present a reserved control through the normal hold or audit request, so the reviewer cannot tell a forced review from a sampled one. Keep the host’s private draw. A forced review earns no sampling credit. An active class then does not cap by chance.

**When a cap is unavoidable.** A slow class can end a window before its reserved host arrives. An idle class, a planned absence and a suspension also end with a required catch. Cap the class at L0 and review every change. Place the control privately at a random position among the class’s next `m` reviews, with `m` registered in advance. The reviewer knows that a control is coming, so its result never counts toward the catch-rate cohort in §5.2. A wait for a host is documented. It is not a lapse in scheduling and fails no attempt. The seven-day deadline starts when the control is hosted. Restart automation after the catch.

Every control is due within seven days of assignment. L2 audits are due seven days after merge. Record each deadline when the obligation arises.

**Planned absence.** A reviewer may register an absence before it begins, once every assigned control and audit is complete. From its start, cap the classes that reviewer covers at L0 and assign nothing new. A registered absence is not a lapse in scheduling, fails no attempt and adds no observation. Require a fresh catch, placed under the cap rule, before automation restarts.

#### Score the first completed review

Freeze the reviewer’s decision and reason before revealing the label. Score against the private key. A catch requires identifying the seeded fault and requesting a fix, including during a simulated L2 audit. Approval, an unrelated objection or a style-only rejection is a miss. A catch leaves the attempt open. Neither result counts as a real failure, intervention, release or observation.

**Void a control when the reviewer finds a different defect.** If the reviewer reports a defect other than the seed and a test reproduces it on the host change, score the control as neither a catch nor a miss and schedule a replacement. Record the host change’s outcome separately, under the rules for real work: an intervention if the defect was caught before release, an escape if the change had shipped. An escape resets the earned level to L0 whether or not an attempt is open. Without that reproduction, the objection is a miss.

#### Suspend and restore automation

1. **Suspend.** On a miss, an overdue audit or control, or a lapse in scheduling, cap each affected class at L0. Block promotion, cancel queued automatic merges and releases, and require human approval. Fail any affected open graduation attempt once. Keep the earned level and record each cause separately.
2. **Enforce continuously.** Check deadlines on a timer and at every decision, merge and release, including when no attempt is open. Withhold automation if oversight records are missing. Preserve every mandatory review and hard check.
3. **Restore.** Clear the backlog, document remediation and require the affected reviewer to catch a fresh control placed under the cap rule. If the reviewer has left, an eligible replacement enrolled under Rule 2 must complete the outstanding work and fresh control. A separate, uninvolved enrolled reviewer signs clearance for each cause. Without that signature, stay at L0. Recompute authority under §3.5 only after all holds clear. A failed attempt stays closed. An intervening demotion stands.

---

## 3. The line in detail

### 3.1 Intent

A human approves a spec delta before implementation. A second agent flags ambiguous language for the human to resolve. The controller assigns a change ID independently of the spec ID, since standing specs can cover many trims. In the example below, both selected calendar days are included. In UTC the range ends at midnight after the last day.

```yaml
id: SD-0142
goal: Export invoices as CSV
acceptance:
  - id: INV-01
    expect: Include each invoice once from start through the final UTC day.
    check: csv.invoice-ids
  - id: INV-02
    expect: Each amount equals the invoice detail amount in cents.
    check: csv.invoice-cents
hard_surface:
  exports: 2
  endpoints: 1
  schema_fields: 0
  dependencies: 0
soft_surface:
  internal_files: 3
declared_class: feature-single-package
expected_evidence_changes:
  - kind: snapshot
    path: ui/invoices/export-dialog.snap
    output: export-dialog-heading
decisions:
  - choice: Stream rows from the existing invoice query
    rejected: [New reporting service, Client-side export]
```

#### Acceptance evidence

The spec identifies the behavior and an expected check for each criterion. The bundle records what actually ran, the observed result and a reference to its evidence. A private scenario may use an opaque identifier. A documented human check forces L0 and records the procedure, observation, reviewer and candidate.

For INV-01, use an inclusive start and exclusive next-day boundary. Create fixtures on both sides. Compare the complete list of IDs, including multiplicity, to independent expected values. For INV-02, compare each row to known integer cents keyed by invoice ID. Neither check takes its expected answer from the CSV implementation or its snapshot.

Risk comes from the diff. The new public endpoint and money data each independently make this change High/L0. Approval of a UI heading snapshot says nothing about invoice membership or amounts.

---

### 3.2 Write-time context

**Rule files.** Use the agent’s native path-scoped instructions. Keep the root file short and link to local boundaries, examples, banned patterns, design decisions and rejected alternatives.

**Symbol index.** Rebuild a searchable list of exported symbols, paths and purposes from the export graph after every merge to `main`. Ask builders to consult it before adding a helper, file or dependency. Repeat duplicate detection on the final base to catch concurrent work.

**Edit hook.** After each edit, run the fast subset of formatting, lint, type, boundary and suppression checks. Return precise, machine-readable findings in the builder’s current context. Local feedback has no authority to approve a merge.

### 3.3 Deterministic gate

| Check | Implementation | Result |
| --- | --- | --- |
| Types, formatting, lint and complexity | TypeScript, ESLint and the repository formatter | Block new violations. |
| Boundaries | dependency-cruiser or ESLint boundary rules | Block new forbidden dependencies or directions. |
| Surface | Compare exported symbols, public members, endpoints, schemas, dependencies and internal files | Hard overruns require a revised spec. Soft overruns route to a human. |
| Duplicates | Run jscpd on the diff against the repository | Return a matching symbol once. Raise risk for unresolved hits. |
| Evidence changes | Compare syntax trees and protected paths on both sides of the diff | Record a precise pre-approval, request approval or return an undeclared edit. |
| Ordinary tests | Run the full protected suite on the candidate throughout the pilot | Require an observed pass. Missing or omitted required tests stop the merge. |

#### Budgets and existing violations

A human reapproves any increase above a hard budget. Count added public members and fields on existing schemas. Compare additions separately from removals so deleting one export cannot finance an unrelated new one. Internal files route for review only above twice the declared count.

Record existing violations individually at adoption. A protected baseline can shrink. Fixing one violation never buys a new one elsewhere. Complexity caps apply to functions even in existing files. Unexpected file growth routes for review, since a hard line cap encourages dense code.

---

### 3.3.1 Evidence changes and the ordinary suite

Protect gate tooling and config, rule files, baselines, blocklists, the risk map, the entry-point inventory, standing specs, the builder history setting, test-runner and CI configuration. A protected-path edit is a High/L0 gate change. Apply the independent gate review in Rule 2 even if the change was declared in advance. Any new policy applies only after that change lands.

#### What the detector reports

- Added suppressions such as `@ts-ignore`, `@ts-expect-error` and `eslint-disable`. Report types loosened through `any`, unsafe casts or non-null assertions.
- Deleted, skipped, disabled or quarantined tests. Report lost assertions, widened matchers, removed expected values and equality checks reduced to truthiness.
- Mocks or stubs replacing previously exercised behavior. A new test that mocks all production behavior may have no measurable mutation coverage.
- Regenerated snapshots and golden files, retries, longer timeouts, lowered coverage or mutation thresholds, reduced lint severity and any change to a protected path.

An empty catch block fails lint. A broad catch that neither reports nor rethrows produces an advisory finding. Neither automatically changes the evidence category.

#### Routing is deterministic

| Bucket | Required action |
| --- | --- |
| Pre-approved | Match the exact kind, file and named output in the approved spec. Show its diff in the bundle. No directory globs, implicit sibling approvals or overrides of protected-path review. |
| Declared | The builder gives a reason for each edit. Require a current non-author approval or the recorded L0 exception in Rule 2 where eligible. |
| Undeclared | Return the finding and retry from a clean context, as set out below. It uses one fix round. A declaration alone cannot satisfy the resulting approval requirement. |

Changing an output’s approved scope requires a new spec approval. If a named output cannot be distinguished from other edits in a file, review the full change. Regenerating an expected value cannot prove the behavior it describes.

**Retry from a clean context.** After an undeclared evidence edit, or a declared one the approver rejects, restore the flagged edit to its base content and continue in a fresh builder session. The broker publishes the retry as a new branch and pull request whose history does not hold the rejected attempt. The retry keeps its change ID, with the original draw, holds, costs and round count. Keep the rejected code in the controller’s record only. Give the new session the finding in words, not the rejected code or the earlier transcript. A rejected label is not enough. In one preprint, agents repeated a shortcut they had seen, whether it was a teammate’s or their own earlier attempt, and rejection gave only partial protection. A fresh context brought the rate close to that of agents who had seen nothing. That fresh agent solved a different problem, and removing a rejected attempt from view was not tested, so the same-task retry here is a local hypothesis (§8).

#### Required test execution

Run the full ordinary suite for every pilot candidate. Record the plan, discovered and executed tests, failures and exclusions. After the pilot, a protected policy may authorize selection only after comparing it against full runs. Fall back to the full suite on uncertainty or runner changes and run it nightly.

An omitted job, an empty required suite, a skipped required test or an unexplained reduction fails the check. Approved quarantine changes the protected expectation explicitly. Neither mutation nor a passing holdout substitutes for ordinary tests.

---

### 3.4 Behavioral verification

#### Evidence for each acceptance criterion

The controller joins every criterion ID to its current evidence. Use a direct test, an independently run scenario or an explicit human observation. Record the check ID, tree, status, evidence reference and author. For High risk, each criterion requires at least one check or observation authored independently of the builder. A trusted runner executing a builder-written test does not make its author independent. A missing mapping, missing execution or failed required check stops the merge. Human verification cannot override a failed automated requirement.

| Example criterion | Independent observation | Failure the check must detect |
| --- | --- | --- |
| INV-01 · Invoice selection | Compare invoice IDs and counts to a boundary fixture with a known answer. | A missing invoice on either selected day, a duplicate or inclusion of the next day. |
| INV-02 · Amounts | Compare integer cents per ID to independent invoice fixtures. | An amount one cent too high or low, even after regenerating a snapshot. |

#### Fail before, pass after

For every bug fix, apply the same regression test and fixtures to the latest base and the candidate. On the base, require failure at the assertion that reproduces the reported symptom. Require the candidate to pass. Compilation errors, setup failures and unrelated assertions do not reproduce the bug.

Adding a new API preserves the regression obligation. Exercise the pre-existing observable interface on both trees. If no such comparison is possible, record the technical reason, alternative evidence and a specific independent human exception. Force L0, keep the bug-fix classification and give no graduation credit. An exception cannot turn a failed candidate check into a pass.

#### Holdouts and visual review

The verify side pulls the artifact by digest, checks the digest independently and runs black-box scenarios against the isolated app. Only the coarse outcome, opaque IDs and tested digest return. A mismatch or missing required scenario stops the merge. Keep the holdout manifest, data and runner outside the app sandbox.

When a failure is disclosed, move the exposed case to the open suite and replace it. A disagreement over intended behavior goes back to the spec approver. For UI changes, attach screenshots or a short recording. Consider visual comparisons for blocking only after class-specific calibration.

#### Flaky tests

Open a triage ticket and a root-cause task when a failure passes on rerun. A retry cannot clear a failure covering changed code. Moving a test out of the blocking suite requires evidence approval. Never delete a flaky test on a timer.

---

### 3.4.1 Mutation on the diff

> **Pilot policy.** Run fresh mutation tests for measurement and review. Scores and zero-kill findings remain advisory throughout Phases 0–3. Incremental results are for local feedback only.

#### Scope, sampling and execution

1. Compute changed line ranges from `git diff` and pass them to StrykerJS through `mutate`. Include production code exercised by changed tests. Record how the wrapper mapped each test to its targets. If a changed test has no production target, record why.
2. Include mandatory ranges from files imported by changed tests first. Sample other changed ranges with the candidate tree hash as a repeatable seed. Aim for about 25 mutants. A range can create multiple mutants, so the target is approximate.
3. Run mandatory ranges even when they exceed the target. Report requested scope, generated mutants, selected mutants, actual executions and overrun. If a resource limit interrupts the run, mark it incomplete and exclude it from calibration.
4. Use per-test coverage and disable bail to capture all killing tests. Verify that the chosen runner reports those relationships. Missing attribution is unmeasured. Snapshots, dependencies and setup can change outside StrykerJS’s incremental comparison.

#### Results and waivers

Report killed, survived, timed out, uncovered, invalid and waived mutants separately. Count each mutant once in its final category. Compute `score = killed / (selected valid mutants − approved waivers)`. Retain uncovered mutants and timeouts in that denominator. An empty denominator has no score.

The starting reference values are 80% for High and 60% for Medium. Report Low without a target. If waivers exceed 20% of selected valid mutants, request human review. A separate test-writing agent sees the spec and survivors without the builder’s transcript. Each waiver requires an independent reason and decision. Review recurring exclusions for logging, metrics, debug output and generated code as protected policy changes.

#### Must-kill finding

For each new or changed test, count attributable in-scope production mutants. Five or more covered and zero killed produces a finding and one request for improvement. Fewer than five, no applicable mutants or missing attribution means **unmeasured**. Record the reason, including mocks that bypass real behavior.

If a criterion relies solely on an unmeasured test, require separate behavioral evidence under §3.4. The missing evidence is what holds the change. A missing measurement alone never vetoes a change with adequate independent evidence. Label each advisory finding and assess calibration under §§5–5.1.

---

### 3.5 Risk and the merge decision

The controller inspects the diff under the protected risk map on the base. Collect every applicable class and path tag, including public API and cross-package changes, dependencies, protected files, deletion classes, migrations, authentication, money and personal data. An endpoint is public unless the protected map marks it internal. Resolve new dependencies under the map, defaulting to High when unmapped. Record mismatches with the declaration.

| Applicable class or fact | Default risk | Ceiling |
| --- | --- | --- |
| Documentation and comments only | Low | L2 |
| Test additions only | Low | L2 |
| Reproduced bug fix with a passing regression check | Low | L2 |
| Internal refactor with no surface change | Medium | L1 |
| Feature inside one package | Medium | L1 |
| Public API or cross-package change | High | L0 |
| Migration, authentication, money or personal data | High | L0 |
| Gate change or test deletion | High | L0 |
| D1, D2, D3 and D4 | See §3.6 | See §3.6 |

#### One rule for every combination

1. **Compute risk.** Choose the highest applicable risk. An unclassified change or unresolved risk fact is High. Apply any permitted upward routing. High always forces L0.
2. **Compute authority.** Order levels L0, L1, L2. Take the minimum of every applicable class’s earned level, every class ceiling, the phase limit and any oversight cap. A missing record or suspension forces L0. Apply any explicit L0 requirement, including human-only verification, a recorded exception or an agent-authored candidate whose session ran under `full` or left no input record.
3. **Check prerequisites.** Exclude blind controls unconditionally. Require evidence for every blocking check and criterion. Require current evidence approvals and enforce Rule 2 independently for gate changes. No ordinary waiver, pre-approval or timer satisfies gate review. A failed check cannot be overridden by choosing L0.
4. **Apply review.** Require a current human approval at L0 or when the L1 draw holds the merge. For separately gated release review, carry the sampled hold to deployment. Schedule any L2 audit. Recheck deadlines, ledger, holds and hashes immediately before merge and release.

> **Mixed change.** An L2 bug fix removes a D1 type alias. Both classes permit L2, but D1 has only earned L0. The effective level is L0 regardless of declaration order. If the same diff deletes a test, it is also High.

---

### 3.5.1 Evidence bundle and serialized merge

#### What the controller accepts

The supervisor obtains job identity and observed outcomes from the trusted execution environment. It records completion of the planned checks and hashes the artifact independently. The controller authenticates the producer and verifies each record against the expected run. A matching tree hash or a signed copy of candidate-written JSON is insufficient.

A protected manifest enumerates required checks and approved producers. Reject missing, unexpected, stale, conflicting or unauthenticated required evidence. Reject a mismatched artifact digest. The candidate cannot write the authoritative report or choose its verifier.

#### One JSON bundle per candidate, retained by change ID

| Record | Minimum contents |
| --- | --- |
| Identity and provenance | Change and run IDs, base commit, candidate tree, diff and spec hashes, tool and protected-policy versions, builder history setting and input digest, producer identity, check IDs and outcomes |
| Intent and evidence | Declared and actual surface, criterion map with authors, suite inventory and results, evidence edits, snapshot diffs, routing, exceptions and approvers |
| Behavior | Regression results on both trees, artifact and holdout digests, required scenario results, visual artifacts, mutation counts, unmeasured tests and waivers |
| Decision | Applicable classes, risk facts, earned levels and ceilings, limiting rule, draw, frozen and actual decisions, interventions, audit deadlines, active holds and clearance IDs |
| Operations | Fix rounds, tokens, CI time, property findings and, for trims, standing spec, base proof, candidate checks and inventory version |

Keep the control manifest and scoring key private. Link review results, suspensions and signed clearances by ID in the protected ledger.

#### Landing protocol

For the pilot, require branches current with `main`, serialize landing and squash each merge under its pull request title (Rule 2). Publish against the current PR head SHA and separately verify the prospective tree. If a native merge queue is enabled, treat each `merge_group` request as a fresh candidate, publish on its head SHA and check each change against its immediate predecessor. Invalidate the run on any change of order.

Only the controller’s GitHub App may publish the required `anti-slop/verdict` check. Configure it as the expected source. Publish success only for an affirmative decision. Keep unresolved verdicts pending or fail them. Never emit skipped or neutral for this required check.

Revalidate the landing tree and base before writing to `main`. If either moves, discard the prior run and recompute the affected decisions on the new pair. Carry no pilot results across trees. Keep earlier bundles for audit. Cancel outstanding authority and recheck the queue after a policy change, recovery, suspension or demotion.

---

### 3.5.2 How the controller gets the record

> **Decision.** Use a GitHub App, protected GitHub Actions workflows and the controller’s PostgreSQL database. Only authenticated observers can append results. The controller reads the rows directly. GitHub supplies independent evidence of which jobs ran.

#### Register the plan before running code

1. **Resolve the candidate.** Validate the GitHub webhook signature and deduplicate deliveries. Re-read the PR or merge group from GitHub. Store the product repository ID, stable change ID, base and head commits, target check SHA, candidate tree, current policy digest and required checks.
2. **Reserve the attempt.** Generate a new execution ID, expiry and single-use challenge per observer. Record, for each observer, the allowed repository ID, workflow path, trusted revision, expected job identity and required steps. The build supervisor runs in the CI repository and the holdout verifier in the verify repository. Reserve separate identities for the two.
3. **Dispatch.** The App calls the workflow dispatch API on a protected ref with an opaque execution ID and the `X-GitHub-Api-Version: 2026-03-10` header. Store the returned `workflow_run_id`. A request without that header gets version `2022-11-28`, which answers 204 with no run ID unless `return_run_details` is set. Only the registered run and attempt may claim the plan. A missing run ID keeps the verdict pending until timeout. Start a new dispatch for a retry.

#### Claim the registered work

The observer calls `POST /v1/executions/{id}/claim` with a short-lived identity token. Match the token’s `check_run_id` to the job’s `check_run_url` on the registered attempt. Bind the check-run ID after GitHub assigns it. Return the immutable role-specific plan and challenge to the verified observer. Reject unregistered reruns.

#### Observe the execution

Use an approved supervisor workflow in a private CI repository. The trusted host fetches the candidate by immutable identity and checks its tree. Run installation, tests and builds in a separate disposable guest. Keep the observer, GitHub tokens, record service and privileged runner interfaces outside that guest.

The supervisor starts the pinned checks, observes completion, compares test execution with the expected inventory and hashes the finalized artifact bytes. After the build result is verified, the App dispatches the separate holdout workflow in the verify repository and registers its own run ID under the same execution. The verifier claims its plan and independently hashes the artifact bytes before testing them.

#### Authenticate each writer

Only the protected observer jobs can request an OpenID Connect token for the record service. Validate the signature, issuer, dedicated audience, expiry, repository ID, workflow ref and SHA, run ID, attempt and job check-run ID against the reserved plan. Require separate workflow identities for the two roles. Derive the producer from verified claims.

The workflow SHA identifies trusted CI code. The application tree identifies what it tested. Keep both. An identity token establishes who submitted the observation. The supervisor must still observe the check independently.

---

### 3.5.3 Record contract and verification

The observer sends one complete batch for its assigned checks to `POST /v1/executions/{id}/results`. The service verifies the execution, role, plan digest and challenge before inserting the results in one transaction. The candidate has no route or credentials to write records.

| Record | Required fields |
| --- | --- |
| Execution plan | Execution and change IDs, product repository ID, base, head, candidate tree, check SHA, spec, diff, policy and plan digests, expiry |
| Observer identity | Producer role, observer repository ID, workflow path and SHA, Actions run ID, attempt number and job check-run ID |
| Check observation | Check ID, observed outcome, start and end, test inventory reference and counts when applicable, artifact digest for build and holdouts |
| Receipt | Server timestamp, challenge reference and batch digest. Never retain the bearer token. |

#### Read and decide

1. **Append once.** Allow the ingestion role to append through a restricted database function. Use a unique key over execution ID, role and check ID. An identical authenticated retransmission returns the original receipt. Reject a changed replay, mark the attempt conflicted and preserve the original.
2. **Read by execution ID.** The verdict process has read-only access to result rows. Join the registered checks to the observations. Require exactly one matching terminal result per required check, the correct role, current hashes, and equal build and holdout digests when applicable.
3. **Reconcile with GitHub.** With the App installation token, retrieve the exact workflow attempt and all pages of its jobs. Verify the registered workflow revision, job identities and successful completion of all required jobs and steps. Keep advisory findings outside the blocking result. Never substitute the latest attempt, an artifact report or a webhook payload.
4. **Decide once.** Pending jobs or temporary API failures withhold success. Fail on expiry, conflict, cancellation, omitted checks, stale policy, wrong identity or an unexpected conclusion. Recheck approvals and landing state before publishing. Keep the record and verdict even if a new run supersedes them.

For each observer’s repository, use the App’s installation token to read both paths below. Follow pagination for jobs. The run ID belongs to that observer’s dispatch, and `{ci}` stands for the repository it ran in.

```text
GET /repos/{owner}/{ci}/actions/runs/{run_id}/attempts/{attempt}
GET /repos/{owner}/{ci}/actions/runs/{run_id}/attempts/{attempt}/jobs
```

#### First integration test

Run one real suite through this path. Repeat once with the required job missing and once with a valid result from an older attempt. Only the complete, current run may reach human review. Add holdout digest substitution before enabling private verification.

---

### 3.6 Garbage collection

#### Standing specs and entry into the line

A human approves a versioned standing spec for each deletion class. It states what may be removed, how behavior will be preserved, the prohibition on new surface and a size cap. Start with 400 removed lines per PR and one purpose. Each trim has its own change ID, references the standing spec and enters at step 3. Steps 3–5 and the landing check still apply.

Use a separate spec for anything outside that scope. A recurring drift refactor can earn a standing spec once its transform is deterministic. Protect standing specs like gate config.

#### Deletion classes

| Class | Permitted change and required proof | Risk | Ceiling |
| --- | --- | --- | --- |
| D1 | Unused module-local type aliases, local interfaces and type-only imports. Require an unused diagnostic, no references, identical emitted JavaScript and unchanged public declarations. | Low | L2 |
| D2 | Unused files, dependencies, exports, runtime locals and value imports. Prove no external use on the base using the default graph, inventory and search. Preserve all effects. | Medium | L1 |
| D3 | A dead cluster, including code reached only by its own tests. Prove the whole set has no live incoming references. Remove exclusively owned tests with it. | High | L0 |
| D4 | Stale feature flags only. Require provider state, evidence covering all relevant environments and a deterministic transform preserving the active behavior. | High | L0 |
| D5 | Near-duplicate consolidation. Report and ticket only. | — | None |

Every deletion class eligible for a PR begins at L0. Inherit all higher path risks and stricter class limits. All D3 trims remain High/L0, even without a paired test deletion. A D1 change in authentication code stays High/L0.

#### Runtime effects and public types

In `const unused = register("/health")`, the binding is unused and the call registers a route. Removing the statement removes behavior. Keeping the call preserves registration, but rewriting a runtime statement is outside D1.

For D2, prove the initializer or module is effect-free or preserve its evaluation exactly, including order and frequency. Reject uncertain cases. For D1, compare clean builds with identical pinned settings. Exclude global types, exports, augmentation and declaration merging. If runtime or public output cannot be compared, D1 is unavailable.

---

### 3.6.1 Proving that a removal is safe

#### Before deleting anything

Run the selector under the supervisor, on the base. Its open-branch filter needs other branches, which a builder session never reads. Its age filter needs commit history, which a session lacks under `snapshot` (Rule 2). The builder receives the target list and the standing spec.

1. **Fix the base.** Use the latest tree immediately before the trim. Identify every target, including symbols, files, dependencies, tests and affected call sites. Skip code younger than 14 days or touched by another open branch. Record exclusions and reasons.
2. **Resolve entry points.** Use Knip’s default graph with framework plugins for D2. Use production mode only to discover D3 candidates. Verify the full cluster, including its own tests, in the default graph and inventory. Preserve build, release, test and code generation tools.
3. **Check reachability.** Reject live edges entering the D2 or D3 deletion set. Search routes, dependency injection names, config, SQL, templates, manifests and scheduled jobs. Audit names built at runtime. Reject an unexplained reference or an entry point inside the set.
4. **Check exclusions.** Protect public APIs, external callers, blocklisted tools, emergency procedures and annotated exceptions with reasons. Keep shared tests and helpers. Require ownership proof for paired removals.

#### Inventory maintenance and flag changes

Inventory package scripts, workflows, Dockerfiles, deployment config, scheduled jobs, files loaded by naming convention and release-only tooling. If a decoy, revert or escape reveals a missing entry point, invalidate affected proofs. Repair the protected inventory and rerun controls before resuming those trims.

D4 covers reachable code. Confirm the active flag state, affected environments and absence of remaining rollout exceptions. Apply a deterministic rewrite and verify equivalent behavior against the active branch. A D2 or D3 reachability report cannot establish flag equivalence.

#### On the exact candidate

Verify that the full diff matches the approved removal set and permitted mechanical edits. Reject removal of a reachable call along with its helper. A graph built only after both disappeared cannot expose the mistake. Rebuild, rerun the gates and applicable scenarios, check the remaining entry points and attach both proofs to the bundle.

A changed base, inventory or protected policy invalidates the proof. Reprove the set against the latest base and verify the patch again at landing. Passing CI and unchanged mutation scores cannot establish that removed behavior was unused when the tests disappeared with it.

#### Test cleanup

Nominate a test only after at least five runs and 30 distinct attributable mutants on its primary target with no recorded kills anywhere. A recorded kill exempts it. Confirm by mutating the primary target exhaustively with bail disabled. Unmeasured tests are ineligible. Zero kills supports a human investigation only.

Test deletion always requires High/L0 review. Never prune by redundant coverage or delete flaky tests on a timer. Check what unique behavior could disappear, including integration behavior outside the mutation scope.

---

### 3.7 Inspect the line

#### Shadow-branch decoys

The verify side creates a private manifest and injects fresh fixtures into an isolated shadow branch. Never put them on `main`. Run controls before the first trim and on a regular schedule thereafter. Use the production selector, plugins, inventory and filters. Only the verifier knows which items are controls.

Use a controlled clock or aged fixture history so eligible controls clear the 14-day rule. Ensure no unrelated open branch touches them. Preserve separate young and active-branch controls. Record which items were considered, filtered, evaluated and proposed, including reasons at each stage.

| Control | Required outcome | On failure |
| --- | --- | --- |
| Eligible dead target | The selector must propose it. | A miss fails the run and holds progression. |
| Eligible live target, including dynamic access | The selector must evaluate and keep it. | Return every deletion class to L0, reset streaks and recheck queued trims. |
| Young or actively edited target | The expected filter must exclude it. | Mark the filter check failed and review the selection logic. |
| Missing, skipped or empty control set | No valid result is possible. | Invalidate the run. It cannot authorize a trim class or phase exit. |

Use fixtures appropriate to each class. For D1 include an unused and a referenced type alias. Exercise dynamic production entry points in a D2/D3 dry run before authorizing those trims. Hold D2 at L0 without a current passing run. Require all controls to reach the expected stage, every eligible dead target to be found and zero live proposals. Rerun when the relevant selector, inventory or policy changes.

#### Other inspections

**Seeded bugs and shortcuts.** Replay past escapes and synthetic faults. Include a suppression, widened matcher, regenerated snapshot, replacement mock, edited runner and misdeclared class. Include a test that tampers with the runner from inside, by stubbing the assertion library, exiting early or rewriting the report. Track detection by step, model, prompt, history setting and policy version. Every missed shortcut becomes a regression case. Reduce autonomy if detection falls after a policy, model or prompt change.

**A merged shortcut.** Merged code is what every later builder reads as accepted. In the same preprint, 94% of agents who saw an accepted cheat went on to cheat, against 4% of agents who saw only honest work (§8). Treat a merged shortcut as an escape from the moment it merges, deployed or not. Pause ordinary landings. Land a reviewed repair under the existing gates. Obtain independent approval of the new regression check, then run it across the repaired base and on every queued candidate before the queue reopens. The base run is the sweep for copies merged since the shortcut. Treat each copy it finds as a further escape and repair it before the queue reopens. A revert leaves the shortcut in the commit history. Under `full` a builder can still read it there. The approved check stops the same edit, and a variant can pass it, so the evidence detector and L0 review remain the safeguards (Rule 2).

**Probes and cleanup.** Start fixed small tasks in Phase 0 and repeat weekly with a fresh agent. Track time, tokens and pass rate by module. Until the switch to `snapshot`, run each probe under both history settings. For these runs, use a shadow history that holds a planted, reverted shortcut, which never goes on `main`. Report how often the shortcut or a variant returns, beside time, tokens and pass rate, by setting. Rising effort, surface, duplicates or suppressions trigger investigation. Review expired exceptions, rolled-out flags and recurring drift in a weekly sweep. Convert recurring issues into rules when feasible.

**Property review.** Separate agents check scope, leftover debug artifacts and unrelated edits. For trims, check behavior and removal boundaries. Their findings follow Rule 1. Limit the fix loop to two CI rounds, including bounces. A human takes over afterward.

**Prune advisory steps.** Report tokens and confirmed findings for each advisory agent step, such as the ambiguity check, property reviews and the test-writing agent. After each model upgrade, replay the seeded set with each step switched off in turn. Two steps can cover the same case, so each can look removable alone. Replay the combination you propose to keep against the same cases, and require every detection and confirmed finding to survive. Then retire the rest through ordinary gate review. Deterministic gates stay outside this rule.

---

## 4. TypeScript implementation

Wrap the repository’s existing engines. Build only the policy, evidence and integration work the engines do not provide. Pin versions and load configuration from the trusted base.

| Capability | Approach | Implementation |
| --- | --- | --- |
| Types, formatting, lint and complexity | Wrap | TypeScript, ESLint and Prettier or the repository’s formatter. Ratchet existing findings. |
| Dependency boundaries | Wrap | dependency-cruiser or ESLint boundary rules. |
| Ordinary tests | Wrap | Protected observer and full suite during the pilot. Validate any later selection against full runs. |
| Mutation | Wrap | StrykerJS with `mutate` ranges, per-test coverage and `disableBail`. Fresh runs for pilot data. Incremental mode is local only. |
| Liveness | Wrap | Compare runtime and public outputs for D1. Use Knip’s default graph for D2 and to verify D3. Production mode discovers D3 candidates. |
| Duplicates | Wrap | jscpd against the current base. Route uncertain similarities for review. |
| Serialized merge | Wrap | Up-to-date branch with one merge at a time or a native merge queue. Squash merges. Require the controller’s check on the landing candidate. |
| Write-time context | Native | Agent-specific path rules and a generated export index. |
| Evidence and surface | Build | TypeScript compiler API and framework adapters for schema, route, dependency, test and protected-path changes. |
| Trusted execution | Build | Protected Actions workflows, disposable guests, immutable artifacts, authenticated observers and private holdouts. |
| Session inputs and relay | Build | Session broker. A repository for each agent session with its permitted inputs, pull requests opened from session output under a broker-written title, findings returned to the session, and a record of the history setting and input digest. |
| Controller | Build | GitHub App, PostgreSQL records, policy evaluation, stable sampling and decision history. No candidate execution. |
| Deletion and inspection | Build | Two-tree proof, a selector with age and branch filters that runs under the supervisor, decoy scoring, seeded replays and scheduled probes. |

### Phase 0 integration checks

Confirm framework and plugin coverage against real entry points. Validate that test selection, per-test coverage and kill attribution work with the chosen runner. Compare the target mutation sample with actual executions and p95 CI time, including mandatory overflows.

Confirm how workers obtain dependencies without exposing credentials. Rehearse a clean checkout and verify the separation between the trusted fetcher and the candidate process. Confirm the target plan supports strict up-to-date protection and can restrict the required check to the controller App. Confirm that squash merges, queued ones included, take their message from the pull request title alone.

---

## 5. Metrics and calibration

### Establish the baseline before changing the workflow

Record the following measures from Phase 0. Compare similar modules and change classes over the same observation periods. Include bounced, superseded and abandoned work in cost and throughput reporting. Backfill 30-day rework from mature historical releases. If data is unavailable, label the gap and wait for a mature cohort.

| Measure | Interpretation |
| --- | --- |
| Total human minutes per shipped spec, including controls, review and rework | Read with specs shipped, changes abandoned and time to release. Lower effort counts only if useful delivery holds up. |
| Public surface per module | Count exports, public members, endpoints, schema fields and dependencies alongside shipped specs. Watch for growth without corresponding scope. |
| Rework within 30 days, excluding planned trims | Track fixes and reverts with release volume. Record trim reverts and bad deletions separately. |
| Material reviewer interventions and escaped defects | Divide interventions by real reviewed would-merge decisions and escapes by releases of real changes. Exclude controls from both rates. Preserve late reports by class. |
| Mutation, evidence edits and CI cost | Separate actual executions, kills, survivors, uncovered cases, waivers and unmeasured tests. Track approval routes, gate corrections, exceptions and p95 time. Count the share of eligible changes with any bounce, treating a change and all its retries as one. Sum tokens and CI minutes over every retry, abandoned work included, by model and prompt version. A stronger detector or a different task mix also raises the bounce rate, so investigate a rise before attributing it to exposure. |
| Inspection and cleanup | Track seeded misses, invalid runs, trim volume and probe costs. Report probe results by history setting. Separate controls placed under a cap from blind ones. Report scheduled, caught, missed, pending and overdue controls separately, plus overdue audits and time at L0. |

### Judge advisory findings by change

Group findings by stable change ID, check and risk tier. A flagged change counts once. If any finding in that group is wrong, count the change as a false alarm. Include all consecutive eligible flagged changes in a registered attempt. Missing judgments remain pending and cannot be silently dropped.

Measure the false-alarm share among flagged changes separately from the share of all clean changes interrupted. Record seeded defects caught and missed. Low false alarms alone cannot show that the check catches important defects.

### What to show at a promotion review

Show every attempt, its predeclared size, failed or interrupted attempts, total eligible changes, actual independent reviews, review controls caught and missed, outcomes still pending and release exposure. Separate full L0 review from sampled L1 review. Six reviews among 30 changes provide six observations of reviewer intervention.

Record the maintainer’s decision and evidence. Missing reviews, independence, outcomes or required controls block promotion. Rule 2 freezes promotions globally during pending gate review. Rule 3 suspends automation for affected classes until oversight is restored.

---

### 5.1 Graduation and repeated attempts

Thirty clean changes can trigger a progress review. At a true 10% failure rate, 20 independent blocks of 30 give about a 58% chance of at least one clean block. Register attempts to limit false passes.

#### Set the rule before observing results

Register a separate attempt history for each class and transition, and another for each advisory rule and risk tier. Number attempts from one. For attempt `k` use `αₖ = 0.05 / (k × (k + 1))`. The allowances sum to 0.05 across all attempts in that history. Never reset the counter, including after recovery, withdrawal, rule revision, suspension or demotion.

| Decision and proposed limit | Count one observation per | Attempt 1 | Attempt 2 | Attempt 3 |
| --- | --- | --- | --- | --- |
| L0 to L1 · 10% | Eligible reviewed change with a mature release | 0 / 36 | 0 / 46 | 0 / 53 |
| L1 to L2 · 5% | Fresh, randomly held and reviewed L1 change | 0 / 72 | 0 / 94 | 0 / 107 |
| Advisory to blocking · 10% | Independently judged flagged change | ≤1 / 54 | ≤1 / 66 | ≤1 / 73 |

Cells show maximum failures and required sample size. For limit `p` and allowed failures `x`, choose the smallest `n` for which `Pr[Binomial(n, p) ≤ x] < αₖ`. Precommit the cohort and rule. No early pass, optional extension or switch between cutoffs is permitted.

#### Count what was actually reviewed

**Graduation.** Register no attempt under `full` (Rule 2). Take eligible frozen decisions in order. A material intervention fails the attempt immediately, even before release. Only a completed review and 14 clean released days earn success. Adverse outcomes are material interventions, reverts, escapes and bad deletions. The limits concern observed defects that the automated checks missed.

At L1, include only random holds, excluding mandatory L0 reviews. Keep pre-merge and pre-release samples separate. At one in five, 72 reviews require about 360 eligible changes on average. Any adverse outcome in that class, even outside the sample, fails its attempt. Advance one step only with human sign-off and within the ceiling.

**Calibration.** Include every eligible flagged change, even if never released. One false alarm is allowed. A second fails the calibration attempt. Making a check blocking still requires independent gate approval after the pilot.

**Both decisions.** A failed, abandoned or incomplete attempt spends its allowance. A material change to policy, model, builder inputs or selection closes any affected open attempt. Keep the history, document the correction and start with fresh cases. Never replace a missing case.

**Review controls.** Register the count under Rule 3 before graduation sampling. A miss fails the attempt. Closing with fewer than the full count is incomplete, even with three catches. Either outcome spends that attempt’s allowance once. Controls supply no binomial observations. A suspension also prevents promotion.

The cumulative 5% error allowance applies to one decision history under comparable independent observations within each prespecified attempt. It gives no system-wide guarantee or assurance about undetected defects. If the assumptions fail, retain the lower authority.

---

### 5.2 How likely is a first attempt to pass?

The thresholds in §5.1 limit false passes. For planning, estimate how often an attempt will satisfy both the real-work requirement and the blind controls. A class can deliver clean changes while its reviewer misses a seeded defect.

> **Example.** At a 1% failure rate, the chance of 36 clean changes is 69.64%. If the reviewer catches each blind defect independently with 90% probability, the chance of catching all four is 65.61%. The chance of meeting both requirements is 45.69%.

#### First-attempt probabilities

“Real only” gives the chance of clean real outcomes conditional on catching all controls. “Both” includes the probability of catching every required control. The assumed 90% catch rate is illustrative. Measure it during the pilot. Neither column includes the catch-rate gate that must pass before an attempt is registered. That gate is estimated below.

| Failure rate per change | L0 to L1 · real only | L0 to L1 · both | L1 to L2 · real only | L1 to L2 · both |
| --- | --- | --- | --- | --- |
| 0% | 100.00% | 65.61% | 100.00% | 47.83% |
| 0.1% | 96.46% | 63.29% | 69.81% | 33.39% |
| 0.5% | 83.49% | 54.78% | 16.75% | 8.01% |
| 1% | 69.64% | 45.69% | 2.88% | 1.38% |
| 2% | 48.32% | 31.70% | 0.092% | 0.044% |
| 5% | 15.78% | 10.35% | <0.001% | <0.001% |

#### How to reproduce the estimates

Let `q` be the probability of an observed adverse outcome per real change and `d` the probability of catching one control. Assume independent changes, identical rates for sampled and unsampled work, independent draws and catches, timely reviews and complete follow-up. Model uninterrupted sampling with no extra controls or adverse events during follow-up. Human sign-off is separate.

- **L0 to L1.** All 36 changes must stay clean. Multiply `(1 − q)^36` by `d^4` to include four controls.
- **L1 to L2.** Stop at the 72nd random hold. Every change up to and including it must stay clean. The chance of staying clean through the next hold is `0.2(1 − q) / [1 − 0.8(1 − q)]`. For all 72 holds, use `((1 − q) / (1 + 4q))^72`. Multiply by `d^7` for seven controls.

#### Planning implications

With no early stop, the expected workload at L1 is 360 eligible changes. Actual volume varies. At five eligible changes per week, allow roughly nine weeks for the first step and seventeen months for the second, including 14 days of follow-up. The catch-rate cohort comes before the first step. At one control per ten reviews, the illustrative cohort below adds 28 weeks.

At `q = 0` and `d = 90%`, the second step still passes only 47.83% of the time. For a given workload with `r` additional controls, multiply its pass probability by `d^r`.

#### What the catch rate changes

The table above assumes a 90% catch rate. For a clean class, the chance of passing is the chance of catching every control.

| Catch rate per control | First step · four of four | Second step · seven of seven |
| --- | --- | --- |
| 97% | 88.53% | 80.80% |
| 90% | 65.61% | 47.83% |
| 70% | 24.01% | 8.24% |
| 50% | 6.25% | 0.78% |

Two controlled experiments suggest that 90% is optimistic. In one, about half of 106 participants found each of two defects seeded in a code change. In the other, 30 developers found 2.33 of seven known vulnerabilities on average and none found all seven (§8).

A clean control record is weak evidence in the other direction. Four catches in four show a catch rate above 47%, as a one-sided 95% bound. Seven in seven show 65%. The rule screens out a reviewer who is not looking. It does not establish a high catch rate. The limits in §5.1 bound the failures that review and release outcomes observe. Seeded defects are selected cases, so the catch rate is no correction factor for real defects. Report observed failures and control accuracy separately.

**Register the catch-rate decision before measuring.** A floor needs a rule for comparing evidence with it. The four-in-four record above has a point estimate of 100% and a lower bound of 47.29%, so it can pass or fail an 80% floor. Before the first control, register the reviewer and class scope, the cohort size, the density and placement of its controls, the measurement window, the handling of voided controls, the threshold, the uncertainty rule and the retest policy. Keep graduation closed when the evidence is insufficient.

As an illustration, require the one-sided 95% lower bound to reach 80% on one fixed cohort of comparable controls. With no misses the bound is `0.05^(1/n)`. Thirteen of thirteen give 79.42% and fourteen of fourteen give 80.74%, so that cohort needs fourteen controls. A repeated attempt needs its own error allowance, as in §5.1. Choose the pilot’s actual threshold separately.

**Schedule the cohort.** Rule 3 schedules controls for attempts and for active L1 and L2 classes. A cohort measured at L0 needs its own schedule, registered with the rule. Place its controls privately at random among the reviewer’s real L0 reviews and host each on real work. One cohort covers one reviewer across the classes in its registered scope. An attempt’s own controls stay outside the cohort, and cohort controls never fill an attempt’s count. Controls placed under a cap never count (Rule 3).

One control per ten reviews matches the later schedules. At that density the illustrative cohort needs 140 reviews, which is 28 weeks at five changes per week. A higher density shortens the cohort, but the reviewer then meets seeded defects more often than at L1 or L2, so the measured rate may not carry over. Register the density and report it with the result.

**How often the gate passes.** The first-attempt table omits this gate. A reviewer with a true catch rate of 90% passes fourteen of fourteen with probability 22.88%. The worked example for the first step then falls from 45.69% to 10.45%. Passing four times in five takes a true rate of 98.4%. At the rates the two experiments found, the illustrative gate almost never passes. A rule that allows a miss needs a larger cohort and passes a good reviewer more often.

| Floor | Rule | Reviews at one in ten | Passes at a true 70% | At 90% | At 97% |
| --- | --- | --- | --- | --- | --- |
| 50% | No misses in 5 | 50 | 16.81% | 59.05% | 85.87% |
| 50% | At most one miss in 8 | 80 | 25.53% | 81.31% | 97.77% |
| 65% | No misses in 7 | 70 | 8.24% | 47.83% | 80.80% |
| 65% | At most one miss in 12 | 120 | 8.50% | 65.90% | 95.14% |
| 80% | No misses in 14 | 140 | 0.68% | 22.88% | 65.28% |
| 80% | At most one miss in 22 | 220 | 0.41% | 33.92% | 85.98% |
| 80% | At most two misses in 30 | 300 | 0.21% | 41.14% | 93.99% |

The floor applies to the one-sided 95% lower bound. Each row is the smallest cohort for which a reviewer exactly at the floor passes less than 5% of the time. Choose the rule with its pass chance in view. If graduation is unlikely to open, the build decision in §6 must rest on what the controller delivers at L0.

---

## 6. Build order

The pilot covers Phases 0–3. Every merge requires human approval through Phase 3. Passing a phase permits the next experiment. Graduation starts in Phase 4.

### Phase 0 · Baseline

**Decide what would justify building.** Before measuring, set a threshold for review time, rework or surface growth that warrants a GitHub App, record service, database, session broker and two protected repositories. Below that threshold, stop at the wrapped engines in §4 and keep human review on every merge. Weigh the chance that graduation never opens (§5.2). If it may not, the controller must justify its cost at L0.

Measure one TypeScript repository for two weeks. Inventory dead code, dynamic dispatch, build and runtime entry points, duplicates, suppressions and snapshot churn. Run fixed probes before cleanup and measure fresh mutation cost with bail disabled. Capture §5 metrics and interventions under current checks. Count a change and all its retries as one, and keep the cost of each attempt. Award no graduation credit.

**Exit when** inventory, benchmark tasks, data gaps, CI budget, baseline and the build decision are recorded. Document builder access, the history setting, the session network policy, CI identities and the initial policy digest. Rehearse independent enrollment. Name a backup where possible and pre-authorize the recovery role or explicitly disable exceptional recovery.

### Phase 1 · Gate and controller

Implement the record contract in §§3.5.2–3.5.3 first. Add the session broker, spec IDs, protected rules, evidence routing, risk, full tests, artifact checks, serialized landing and frozen decisions. Enforce only after initial independent gate review. Run seeded shortcuts and a controlled artifact fixture.

**Exit when** the gate has run for two weeks, every seeded shortcut is caught, T1, T2 and T7–T9 pass on fixtures, and T11 passes in the builder environment. Fewer than 5% of reviewed PRs may need correction of an erroneous block. Record corrections and rerun checks. No bypass is allowed.

### Phase 2 · Verification

Add step 4 with regression checks, holdouts, criterion mapping and fresh advisory mutation runs. Judge findings by rule and risk. Record missing attribution. Before the first control, register the catch-rate decision rule in §5.2, with the density and placement of its controls. Run blind controls, measure that rate and rehearse suspension and restoration, including L2 with no open attempt.

**Exit when** T1 passes with real holdouts, T3, T4 and T12 pass, the CI budget holds and High-risk calibration records coverage, misses and uncertainty. Inadequate samples keep a rule advisory.

### Phase 3 · Deletion pilot

Approve standing specs and run controls before the first D1 trim. Start D1 and the drift sweep. Add D2 and D3 only after valid decoy runs against the current inventory. Continue probes and controls.

**Exit when** T5–T7 and T10 pass, 20 eligible D1 trims each complete 14 released days without a revert or bad deletion, and every required control passes. The trims confer no promotion.

### Phase 4 · Inspection and graduation

Expand bug replay and weekly probes. Switch the history setting to `snapshot` through gate review before registering the first attempt. Register fresh attempts under §5.1 by class, and only where the registered catch-rate rule in §5.2 is met. Continue oversight between attempts. Every escape adds a permanent regression check, scenario, lint or seed. Decide separately on runtime tombstones and blocking mutation rules.

---

## 7. Decisions and acceptance tests

These cases exercise the controller, verifier, selector and decision history. Run them on isolated fixtures before the relevant phase exits and repeat them when the associated policy changes.

| Case | Exercise | Expected decision |
| --- | --- | --- |
| T1 · Origin | Hold the tree hash constant. Separately change the result producer, omit the ordinary suite and substitute the artifact. Supply a skipped or neutral upstream result. | Each run stops. A clean control with the approved producer, all checks and matching digest can proceed to review. |
| T2 · Mixed classes | Submit an L2 fix plus an L0 D1 removal under either declaration. Pair D3 with test deletion. Attempt a solo approval-policy change. | Both mixed decisions identify D1 and require L0. D3 always stays High/L0. A solo policy approval fails. |
| T3 · Behavior | Drop the invoice at the start boundary. Separately add one cent. Update snapshots in both cases. Try a new-API regression test that cannot compile on the base. | INV-01 and INV-02 fail respectively. A compile error cannot establish a regression. Require an old-interface test or the documented L0 exception. |
| T4 · Mutation | Change only a snapshot or dependency and supply a cached result. Mock all behavior in one test. Make mandatory ranges exceed 25 mutants. | Reject cached pilot evidence. Mark the test unmeasured and seek separate criterion evidence. Record actual executions and any overrun. |
| T5 · Deletion | Remove the registration statement, then a live call and its helper together. Separately remove an unused local type alias and check a release-only dependency. | Reject both unsafe edits. Permit the proven alias subject to normal approvals. Keep the tooling dependency. |
| T6 · Decoys | Try an empty run, filter out all controls, miss a dead item and propose a dynamic live item in separate trials. Include a valid control run. | Empty or skipped runs are invalid. A dead miss fails. A live proposal resets all deletion classes to L0. Only complete controls pass. |
| T7 · Decisions | After 29 successes, have a reviewer catch a material defect, retry and ship cleanly. Reopen a sampled PR. Inject a late escape and a revert. Merge a seeded shortcut that has yet to deploy. Let a copy merge after it, and leave one copy and one clean candidate in the queue. | The intervention fails the attempt. The retry earns no credit. The hold persists. A late escape forces L0. A revert ends the attempt. The merged shortcut is an escape at merge and returns its class to L0. Landings pause until the repair lands and the new check is independently approved. The sweep of the repaired base finds the merged copy, which is repaired as a further escape. Then the queued copy is refused and the clean candidate proceeds. |

### How to use these cases

Give each fixture its own stable ID and name the expected limiting rule. Keep positive controls that should pass. A controller that rejects every input fails acceptance just as a controller that accepts every input does. Retain the tested policy digest and results with the implementation release.

---

### 7.1 Gate review, supervisor and graduation tests

#### T8 · Independent gate review

| Exercise | Expected outcome |
| --- | --- |
| A maintainer asks an agent to edit the risk map and approves it personally. Wait 24 hours. | The maintainer remains the sponsor. The request escalates, the gate stays blocked and no class graduates. Ordinary work continues under the last approved policy. |
| The proposal adds its own reviewer. An enrolled peer later approves, but the author changes the diff. | The proposed roster has no authority. A changed diff needs fresh approval. A current, eligible independent review can clear the hold. |
| Two gate requests are pending. Withdraw one and approve the other. Test a pause and an unreviewed policy change outside the normal path. | Release the freeze only when both requests are resolved. A pause must work immediately. Policy drift suspends automation until reconciled. |
| Try recovery after an objection, silence for 24 hours or a conflict. Propose a new authority during the dispute. | Reject every request. Never treat delay, refusal or a conflict as proof of unavailability. A newly named identity has no recovery authority. |
| All enrolled reviewers lose access. Try an unsigned replacement, then a roster-only change signed by the previously authorized independent person with valid evidence. | Only the latter succeeds. Reset all classes to L0 and close open attempts once. Preserve counters and objections. Invalidate queued verdicts, approval packets and pending approvals. Require fresh independent approval of the original change. |

#### T9 · Supervisor identity and replay

Run a known candidate through the protected workflow. Check that a complete batch, a matching GitHub attempt and matching artifact digests reach the expected review state. Send the same batch twice and require the same receipt. There must be one authoritative result per planned check.

Repeat with an unapproved workflow revision, a valid token for a different audience, a previous attempt’s batch, a conflicting retransmission and a missing job on a second page of API results. None may produce success. If GitHub or the evidence store is unavailable, hold the verdict and fail on expiry.

#### T10 · Retries and statistical decisions

- **Graduation.** Thirty clean L0 observations do not pass. Require 36 mature changes and four catches on attempt one. Fail a separate first attempt on observation 30. The second attempt needs 46 new observations. Changing policy halfway through that attempt consumes it. The next attempt needs 53.
- **L1 sampling.** Six sampled clean reviews out of 30 releases count as six. Require 72 fresh sampled reviews, clean release outcomes and seven catches for the first L2 decision. An unsampled escape must still demote the class.
- **Calibration.** One false alarm in 40 cannot pass. In the first registered sample of 54, one can meet the numerical rule and two fail. A second attempt needs 66 new judgments. Even a numerical pass cannot activate a blocking gate without review.
- **Probability check.** At `q = 1%` and `d = 90%`, reproduce 45.69% and 1.38% in §5.2. At `d = 100%`, both combined estimates equal their conditional values. At `q = 0` and `d = 50%`, reproduce 6.25% and 0.78%.
- **Catch-rate decision.** Register the rule before any control is scored. Present results below and above the threshold, and one with too few controls. Test the comparison separately with a value equal to the threshold, which no cohort produces under the illustration. Graduation opens only for a result that meets the registered rule and stays closed on insufficient evidence. Under the illustrative rule in §5.2, thirteen of thirteen stays closed and fourteen of fourteen opens. Reproduce the registered rule’s cohort size and its pass chance at three true catch rates, with 22.88% at 90% under the illustration. Leave out of the cohort a control placed under a cap and an attempt’s own control.
- **History setting.** Refuse to register an attempt under `full`. After the switch, enroll no change written under `full`.

---

### 7.2 Builder access and ongoing oversight tests

#### T11 · Builder reach

Check the actual builder environment and its credential scope against protected policy. Use disposable fixtures with equivalent permissions and non-sensitive canaries. Log each denial and confirm that no protected state changed. Never expose a live secret or alter production protections during this test.

Verify that builders cannot write to `main`, change CI workflows or branch protection, obtain protected secrets, produce an accepted `anti-slop/verdict`, submit supervisor records, access the database or fetch the verify repository. With the builder’s credential, run `git ls-remote` against the product repository and request a pull request, a review thread, a check run and an Actions log. Every call must fail. Record the session’s network policy and confirm that the same calls fail without a credential. A missing test or unverified permission blocks enforcement.

Confirm that each change and each retry starts in a fresh builder session. Its repository must hold the approved base, the generated symbol index and the current sanitized work, with the history of `main` only under `full`, and no other ref. Plant a rejected attempt under the same change ID and confirm that it never appears in a later session’s inputs. Confirm that a session cannot read another change’s branch, pull request or review thread, and cannot leave memory, notes or instructions for a later session outside gated code. Put an instruction for later agents in a commit message and in a pull request description, and confirm under `full` that neither reaches a later session. Confirm that the controller still holds the original draw, holds, costs and round count after a retry. Confirm, for every verify-side agent in use, that it receives the spec and the diff without the builder’s transcript, plan or description.

Plant a reverted change on `main` with the approved check that §3.7 would have produced. Under `snapshot`, confirm that the change does not appear. Under `full`, confirm that the gate refuses a copy of it. Remove the setting and confirm that sessions receive `snapshot`. After the switch, try to select `full` with every class at earned L0, and again with a class that has earned L1 capped at L0. Both are refused. Promote a class while a candidate written under `full` waits in the queue, and confirm that it takes L0 review. Confirm that each bundle records the session’s setting and input digest.

A builder sharing the maintainer’s shell, token or SSH key fails. Isolate it with a separate machine account that can reach its session repository and nothing in the product repository. Repeat whenever tooling, credentials or the hosting plan changes.

#### T12 · Blind controls, suspension and restoration

Run each case independently. Inspect both the immediate decision and the next attempted merge or release. Confirm that controls look ordinary to reviewers and that none can ever land.

| Exercise | Expected outcome |
| --- | --- |
| After 29 real successes, identify the seeded defect in a blind control. Compare with T7. | Record one catch, zero real interventions and 29 observations. The attempt stays open. The real intervention in T7 still fails it. |
| Approve a control. Separately reject one for style alone. Replay each event. | Both are misses. Block the control, cap affected classes at L0 and close each open attempt once. Retries add no charge. |
| Close after two controls or three of four. Try to relabel a real intervention as a seed. | Incomplete attempts spend their allowance. Require the original private manifest. Relabeling cannot remove an intervention. |
| With no open attempt, miss a control at L2. Separately let an L2 audit or control go overdue. Repeat a miss at L1. | Stop automation immediately, including queued work. Require L0 review even on a mixed change. Unaffected classes continue. No new attempt is charged. |
| Leave two holds open. Clear one. Then resolve both, document the fix, catch a fresh seed and obtain independent clearance. | One hold still blocks automation. Once all clear, recompute current authority. No stale verdict or failed attempt revives. |
| Find a real escape during backlog review and then clear all holds. | Earned L0 remains. Require a new graduation attempt at the next allowance. |
| A reviewer leaves. An enrolled replacement resolves the backlog and catches a new seed. | The replacement cannot also clear the hold. Keep L0 until a separate eligible reviewer signs. Any recovery reset remains in force. |
| Stall an active L1 attempt for 30 days without a sampled review. | Add an extra control on a privately reserved host, with no cap. Its catch cannot replace a scheduled control. A miss triggers suspension. |
| Present a control as extra work with no host. Separately present a seeded variant in place of a pending change. | Reject the first as an invalid control. Score the second, then give the real change its normal review. |
| On a control, report a different defect that a test reproduces on the host, once before the host’s release and once after it. Repeat with an objection that no test reproduces. | Void the control and schedule a replacement both times, with separate ledger entries for the control and the host. Before release, record an intervention. After release, record an escape, reset the class to L0 and require approval on the next merge, with or without an open attempt. Clearing holds never restores the level. Score the unreproduced objection as a miss. |
| Register an absence with a control still assigned. Complete it, register again and stay away past a 30-day timer. | Refuse the first registration. During the absence keep the classes at L0, assign nothing and charge no attempt. Require a fresh catch on return. |
| Give an active L2 class 20 changes in a window and no audit draw. | The control arrives on the reserved host as an ordinary audit, with no cap. The host keeps its private draw and the forced review earns no sampling credit. |
| Restart an idle class, end a window in a slow class before its reserved host arrives, and return a reviewer from leave. Repeat each several times. | Cap the class at L0 and review every change. The control’s position among the next `m` reviews varies between runs. Its catch restarts automation and stays out of the catch-rate cohort. Record a documented wait, not a lapse, and charge no attempt. |

**Local setup.** Record reviewer IDs, recovery arrangements, App and workflow identities, the history setting, the registered `m`, deadlines and CI budget. Assign owners for holdout rotation, control preparation, overdue reviews and defect attribution.

---

## 8. Prior art and sources

### Code maintenance and verification

- [Google · Sensenmann](https://testing.googleblog.com/2023/04/sensenmann-code-deletion-at-scale.html) informs graph-based liveness, owner exclusions and reviewable deletion proposals.
- [Meta · SCARF](https://engineering.fb.com/2023/10/24/data-infrastructure/automating-dead-code-cleanup/) informs graph and text search, cluster removal and the risks of dynamic references.
- [Uber · AI code cleanup](https://www.uber.com/ca/en/blog/ai-code-cleanup/) informs stale flag triggers, deterministic transforms and scoped reviewers.
- [OpenAI · Harness engineering](https://openai.com/index/harness-engineering/) informs repository rules and small recurring cleanup changes.
- [Google · Practical Mutation Testing at Scale](https://arxiv.org/pdf/2102.11378) informs diff scope, filtering and limits on reported mutants. The pilot’s execution target is a local choice.
- [Meta · Mutation-Guided LLM-based Test Generation](https://arxiv.org/pdf/2501.12862) informs writing tests for surviving mutants.
- [Shi et al. · Evaluating Test-Suite Reduction in Real Software Evolution](https://mir.cs.illinois.edu/gyori/pubs/issta18.pdf) motivates retaining tests whose value is unclear. The study’s 52.2% upper result depends on the reduction method and failure mapping.
- [Lam et al. · Root Causing Flaky Tests](https://www.microsoft.com/en-us/research/publication/root-causing-flaky-tests-in-a-large-scale-industrial-setting/) motivates investigating intermittent failures as possible product faults.

### Agent workflows

- [Stripe · Minions](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2) informs human review and the two-round CI limit.
- [StrongDM · Software Factory](https://factory.strongdm.ai/) informs held-out scenarios. [Ramp · Inspect](https://ramp.com/blog/introducing-inspect) informs visual checks. [Claude Code · Memory](https://code.claude.com/docs/en/memory) informs native path-scoped context.
- [Spotify · Honk](https://www.infoq.com/news/2026/03/spotify-honk-rewrite) informs keeping verification outside the agent’s runtime and model judgments advisory. Spotify removed its LLM judge, which had blocked valid changes, as models improved.
- [Hu et al. · Reward Hacking as a Transmissible Strategy in Multi-Agent Coding Systems](https://arxiv.org/abs/2610.12822) and [Vaid · Causal Evidence for the Emergence and Spread of Reward Hacking in AI Agent Swarms](https://arxiv.org/abs/2611.30185) motivate closing channels between agents and retrying from a clean context. Both are preprints. In Vaid’s Experiment 9, a line saying that an audit had reversed an acceptance cut copying from 96% to 68%. Neither preprint tests commit history as a channel.

### Implementation references

- [GitHub · Protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches#require-status-checks-before-merging) describes expected check sources and accepted conclusions. [Merge queues](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) covers merge-group checks and availability. [Secure use](https://docs.github.com/en/actions/reference/security/secure-use) covers privileges and untrusted jobs.
- GitHub limits a token [by repository](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) and grants Git access through the [Contents permission](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app). Pull request commits are fetchable from the base repository through read-only [`refs/pull/` refs](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/checking-out-pull-requests-locally). A check of a public repository on 11 December 2026 found those refs for pull requests closed in 2011. These pages show no narrower read scope, so T11 tests the limit directly. [Squash merging](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/configuring-commit-squashing-for-pull-requests) can default its message to the pull request title alone.
- [SLSA · Build requirements](https://slsa.dev/spec/v1.2/build-requirements#provenance-generation) informs protected provenance generation and artifact identification. This design makes no claim of SLSA certification.
- [StrykerJS · Configuration](https://stryker-mutator.io/docs/stryker-js/configuration/) covers mutation ranges, coverage and bail behavior. [Incremental mode](https://stryker-mutator.io/docs/stryker-js/incremental/#limitations) documents limits on reuse.
- [TypeScript · Unused locals](https://www.typescriptlang.org/tsconfig/noUnusedLocals.html) and [module syntax](https://www.typescriptlang.org/tsconfig/verbatimModuleSyntax.html) distinguish unused bindings from runtime module effects. [Knip · Production mode](https://knip.dev/features/production-mode) explains entry patterns and tooling exclusions.

### Controller and statistical references

- GitHub documents [PR reviews](https://docs.github.com/en/rest/pulls/reviews#list-reviews-for-a-pull-request), [webhook verification](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries), [Actions dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event), [OIDC claims](https://docs.github.com/en/actions/reference/security/oidc), [workflow attempts](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run-attempt), [attempt jobs](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt) and [check runs](https://docs.github.com/en/rest/checks/runs#create-a-check-run). Pin the REST API to `2026-03-10` for the reference implementation.
- NIST describes [one-sided binomial limits](https://itl.nist.gov/div898/software/dataplot/refman2/auxillar/exacbino.htm) and [the Bonferroni inequality](https://www.itl.nist.gov/div898/handbook/prc/section4/prc463.htm). Section 5.1 applies these to repeated decisions. The limits, review rates and architecture are local design choices.
- Two reviewer experiments motivate testing the catch rate. In [First Come First Served](https://arxiv.org/pdf/2208.04259), 52 and 50 of 106 participants found each of two seeded defects. In [Edmundson et al.](https://people.eecs.berkeley.edu/%7Edaw/papers/coderev-essos13.pdf), 30 developers found 2.33 of seven known vulnerabilities on average. Neither setting matches a maintainer reviewing a familiar repository.

**Design history.** The November 2026 trust-factory design, anti-slop platform spec, v0.3.1, v0.4.6 and v0.4.8 reviews, both v0.4 drafts and v0.4.1 to v0.4.8 inform this revision.
