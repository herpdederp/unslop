# Anti-slop line · Independent review of v0.4.9

12 December 2026 · Scope and sources below

**Verdict.** Start the two-week measurement at L0 once the owner has set the build threshold. Keep enforcement off until the actual installation demonstrates exclusive landing, broker isolation and independent observation. The numerical rules reproduce. The evidence that would feed them is less secure. The schedule can tell a reviewer when to expect a seed, and the real pull request can tell them where to look. Treat the first control runs as a test of blinding. Keep every merge at L0 through Phase 3. A useful pilot must pay for itself at L0 even if the team never qualifies for an attempt.

| Resolve | When | Evidence to retain |
| --- | --- | --- |
| 01 · One writer to the base | Before enforcement | Forced race, withheld verdict and verified squash |
| 02 · Broker, credentials and session boundaries | Before the first real builder and at T11 | Signed assignment, input digest, privileged access checks and a positive control |
| 03 · Independent execution and fixture integrity | Before a hard check is trusted | Real runner tests, including interrupted and misleading results |
| 04 · Predictable controls and independent review | Before counting the first catch | Blinding rehearsal with ordinary and forced reviews |
| 05 · Overlapping review schedules | Before registering a cohort | One assignment per host and a reconciled denominator |
| 06 · History already on main | Before selecting full | History inspection, planted probe and one-way switch test |
| 07 · Separate deployment and late evidence | Before using pre-release sampling | Expired and renewed executions, release receipt and one review draw |
| 08 · What the build decision buys | Before measuring | Registered threshold, cost of L0 and a documented stop decision |

## 01 · Critical · A valid head check alone leaves a race

§§3.5.1–3.5.3 and §4 · lines 548–552, 600, 717 and 729

**Verified.** The [merge endpoint](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) accepts an expected head SHA. Its documented input has no expected base SHA or expected tree. [Strict checks and an expected App](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) address freshness and origin. [Classic push restrictions](https://docs.github.com/en/rest/branches/branch-protection#update-branch-protection) limit the writers on an organization-owned repository.

**Inference.** A controller lock serializes its own writers. A second authorized merger can act after the controller’s last read. An existing green head check can also outlive a changed review or a hold. Discovering an unexpected parent after a squash is too late to prevent exposure.

**Change.** Require one authorized path to the protected base, strict up-to-date checks, the expected App and no bypass. Refuse an unverified configuration. Record a landing intent before the write. Bind current reviews, tree, base, head and title at the last read. Reconcile an ambiguous response before any retry. Check the resulting parent, message and tree. Stop landing on disagreement. Leave the native queue disabled until its ordered trees and squash message have been proved.

**Test.** Move the base between the check and the write. Try another writer and a withdrawn review. Lose the response after a successful squash. Require one landing at most. The local tests cover a moved base and a lost commit read. They cannot prove the installation’s branch permissions.

## 02 · Critical · Define the broker’s identity and the builder’s boundary

§1, Rule 2, §§3.3.1 and 4, T11 · lines 173, 217–225, 259, 435, 721 and 954–962

**Inference.** A new working directory can still share an account, editor state, provider conversation or credential helper. A proxy with unrestricted write access to an allowed registry can carry state between sessions. A denial from an unroutable fixture shows that a network path was unavailable. It does not establish what the account could do if that path opened.

**Change.** Run the broker on the trusted side. Give only it the ability to read the base and relay a branch. Keep the controller’s check authority outside the guest. Sign the sponsorship decision before the session. Bind each output to the approved spec, base, tree, input digest and broker PR. Verify the human route against the named GitHub user and record takeovers. Keep the sponsor an author. Require a new isolated identity, empty memory and a read-only or offline dependency source. Return findings as bounded text. Restore rejected paths before any retry. Do not claim support for an agent until its client, residual storage, provider and network have passed T11.

**Test.** Exercise the actual machine account with disposable equivalents of the production permissions. Include an allowed read of the assigned work. Compare the protected state before and after. Repeat with no credential, a second session, a replacement PR and a bot declared as a person. Retain the route and denial for each attempt. Rehearse a policy change and repeat the probe.

## 03 · High · Authenticate what the supervisor observed

§§3.3.1, 3.4, 3.5.1–3.5.3 and 3.7 · lines 439–441, 458–460, 530–532, 572–580 and 693

**Verified locally.** A TypeScript fixture can refer to a new interface that is absent on the base. The compiled fixture in this implementation is rejected there. A separate implementation error reaches the intended assertion and passes after the fix. The worker also rejects an ordinary run that omits a required test.

**Inference.** An approved observer can still misunderstand a runner’s output. A test executing inside the runner can alter the runner. Repeating a count from that same report provides little independent evidence. A digest proves which bytes were tested. It does not prove the answers were meaningful.

**Change.** Bind discovery, the protected expectation, an independent inventory, completion, exit state and assertion identity. Reject unexplained missing or duplicated results. Use a separate private black-box check for behavior that matters. Keep all candidate configuration and plugins out of the trusted host. Treat an unsupported framework or a runner that cannot be observed reliably as a failed integration check.

**Test.** Supply a skipped test, empty discovery, mismatched discovery and execution, early termination and an apparently successful local report without the registered observer. Include a genuine pass. Run each supported runner and plugin combination in the pilot. An isolated Vitest run alone cannot establish that every future runner is trustworthy.

## 04 · High · A reserved host can reveal a control

Rule 3, §5.2 and T12 · lines 310–324, 841–847, 966 and 981–982

**Deduction.** Start a new L2 window. Suppose the reviewer sees every audit and none has occurred in the first 21 days. The reservation must already have elapsed. The next eligible change before the window closes must host a control, even if it also draws a normal audit. Conditional on those facts, the probability of a control is 100%. The 35.85% figure answers the separate question of seeing no independent draw in 20 changes. The same inference applies after the last possible day for an extra control. Separately, a reviewer with access to the real PR or merged tree may compare the two versions.

**Change.** Register which scheduling facts a reviewer can observe. Give both variants the same first-review interface. Hide draw, label, real tree links and status shortcuts until the response is frozen. Record forced, capped and naturally sampled placements separately. Preserve the oversight requirement even if an intervention becomes predictable. Keep an identifiable placement out of claims about blind detection. Qualify the reviewer using a separately registered cohort. Change the reservation rule only after deciding which timing guarantee can be relaxed.

**Test.** Run a rehearsal with a real reviewer. Before scoring, privately collect a guess and the reason for it. Include an empty first three weeks, a stalled L1 attempt, a host with a visible PR and a genuine review. Test timing, navigation and notifications as well as payload fields. No automated fixture can establish human blinding.

## 05 · High · A scheduled position needs an actual reviewer

Rule 3 and §§5.1–5.2 · lines 314–326, 780–788 and 841–847

**Inference.** A pooled reviewer cohort, two mixed classes and a returning reviewer can all claim the same change. The first review can be replaced only once. Counting a change assigned to someone else inflates the apparent review volume. Replacing a missed sample with a convenient later success biases the result.

**Change.** Register who takes the first real review. Keep a single host assignment and carry competing obligations forward. Keep outstanding reviews visible across attempts. Exclude a booked absence and reviews performed by substitutes from that reviewer’s sample. Distinguish a replacement for a voided seed from replacement of a missing real observation. Separate scoring, remediation and clearance. Report pending and overdue assignments.

**Test.** Force two positions to coincide. Give the first review to the wrong person. Register leave during an L0 attempt and a separate L1 attempt. On return require a fresh capped catch. Reconcile the counts by reviewer, class, host and obligation. Check that closing an attempt loses no outstanding control.

## 06 · Medium · Full history includes earlier messages

Rule 2, §§3.7 and 6, T11 · lines 223–233, 695–697, 873 and 958–960

**Deduction.** A title-only squash affects future commits. A historical merge already reachable from main can expose old branch commits, descriptions, instructions and reverted changes. Filtering extra refs does not remove an ancestor. A previously prepared session can also remain open after the switch.

**Change.** Inspect reachable history before enrollment. Prefer snapshot immediately if prior messages or files are unsuitable. Otherwise record the relaxation and its owner. Expire unused sessions on a setting change. Keep the original history of queued work and charge it to L0. Never rebuild an agent’s repository from a clone that also contains unrelated objects.

**Test.** Plant a pre-pilot merge with a private-looking canary in an ancestor and a reverted shortcut. Compare log, object reachability and input digests across both settings. Confirm that removing the setting selects snapshot and that promotion, demotion or a cap never restores full.

## 07 · Medium · A review can outlive its execution

Rule 3, §§3.5 and 3.5.3 · lines 282–298, 520, 552 and 600

**Inference.** A separate deployment may occur days after a complete run expires. A sampled hold must survive. A new PR for the same merge could change the draw or reintroduce code. A stale green run cannot attest the current policy.

**Change.** Keep the verified squash, original stable ID and draw. Recheck the same released bytes or rebuild and verify the exact merged tree under the current policy with fresh challenges. Bind a fresh release review to the renewal. Preserve the original merge and every prior receipt. Require a separate deployment integration to enforce and record release.

**Test.** Expire a run, change policy and suspend its class before deployment. Reuse the old approval. Require a refusal, then authorize only the reviewed tree after fresh checks. Verify that no second merge or graduation observation occurs.

## 08 · Medium · Decide what the line must save at L0

§§4–6 · lines 725–729, 741–746, 822, 849 and 867–887

**Inference.** The illustrative catch cohort takes longer than the initial pilot. Its controls, repeated reviews, guest startup and mandatory mutants cost time even when no reviewer qualifies. A lower review time per PR can hide abandoned work and smaller changes.

**Change.** Register a build threshold before recording baseline outcomes. Measure human minutes per shipped spec, retries, abandonment, inspection, CI p95 and rework together. Keep immature 30-day outcomes pending. Decide explicitly whether the benefits at L0 warrant operation. Building this implementation does not answer that question.

**Test.** Feed a below-threshold baseline, a partial observation window and a successful comparison. Require an explicit stop or a substantiated build decision. Recheck delivery volume and account for every retry.

## Numerical checks

I independently calculated the binomial tails with integer probability weights. I tested each proposed size and the previous integer. For L1 I summed the probabilities of the 72nd hold occurring at each possible workload through 3,000 changes. The remaining terms do not affect the reported precision. [The executable checks](test/numerical.test.ts) compare these calculations with the implementation and the note.

| Quantity | Result |
| --- | --- |
| L0, L1 and calibration · first three sizes | 36, 46, 53 · 72, 94, 107 · 54, 66, 73 |
| Clean 30-change block in 20 independent trials at 10% | About 58% |
| No audit draw in 20 L2 changes | 35.85% |
| 1% failures and 90% catches · first and second combined | 45.69% · 1.38% |
| Lower limits · 4, 7, 13 and 14 perfect catches | 47.29% · 65.18% · 79.42% · 80.74% |
| Candidate catch cohorts in table order | 5, 8, 7, 12, 14, 22 and 30 |
| Fourteen perfect catches at 90% · joint first step | 22.88% · 10.45% |
| Catch probability for an 80% chance of fourteen perfect catches | 98.4% |

All displayed cells in the three probability tables match at the stated precision. At five eligible changes a week, 36 changes plus follow-up take about 9.2 weeks. The expected L1 workload takes 74 weeks with follow-up. The illustrative catch cohort takes 28 weeks at one control in ten. These figures assume comparable independent observations. They do not estimate the probability of undetected faults.

## Source checks

- I checked [Hu et al., v2](https://arxiv.org/html/2610.12822v2) for transmission through code, memory and plans. [Vaid, pp. 8–15 and experiments 9 and 11](https://arxiv.org/pdf/2611.30185) reports 94% versus 4%, and 96% falling to 68% after a reversal notice. The fresh agent received notes and solved a second problem. Neither result validates a sanitized retry of the same change or estimates the effect of Git history.
- I checked the reported counts of 52 and 50 among 106 in [First Come First Served](https://arxiv.org/pdf/2208.04259) and the mean of 2.33 among seven known issues in [Edmundson et al.](https://people.eecs.berkeley.edu/~daw/papers/coderev-essos13.pdf). No participant in the latter found all seven. Neither experiment measures this pilot’s reviewers.
- GitHub documents the [current dispatch response](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event), [older optional response](https://docs.github.com/en/rest/actions/workflows?apiVersion=2022-11-28#create-a-workflow-dispatch-event), [job check-run claim](https://docs.github.com/en/actions/reference/security/oidc), [attempt jobs](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt) and [squash defaults](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/configuring-commit-squashing-for-pull-requests). I checked the documented contract. A live installation must still demonstrate the observed values.
- [GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app) and [inactive PR checkout](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/checking-out-pull-requests-locally) support withholding product credentials. I could not establish the absence of every possible narrower permission, a retention guarantee for old refs or the exact message for a native merge queue.
- I checked [Stryker settings](https://stryker-mutator.io/docs/stryker-js/configuration/) and [Knip production mode](https://knip.dev/features/production-mode) against the wrapped engines. Framework coverage remains a repository-specific integration check.

## Scope

This is a review of the numbered v0.4.9 source. I left it and the handoff unchanged. I distinguished specifications and deductions from local observations. The same work session produced the implementation and this review. The review supplies an independent reading of the note, with no authority to approve this code or enroll a reviewer. The fixture results cover local processes, synthetic identities and disposable data. The owner’s repository, credentials, real reviewers, live controls, deployments and longitudinal outcomes remain outside that evidence.
