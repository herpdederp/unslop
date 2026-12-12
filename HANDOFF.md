# Handoff: Anti-slop line design note, v0.4.9

## What this is
The "Anti-slop line" is a design note for a pre-pilot process that controls how agent-written changes merge into one TypeScript repository. It rests on three rules: deterministic checks govern the merge, authorship is separated from verification, and autonomy (levels L0 to L2) is earned from observed decisions. It is a design only. No component exists and none of its acceptance tests (T1–T12) has run.

## Where things are
- Current note: `C:\Users\Stanchion\unslop\anti_slop_line_design_note_v0_4_9.md` (12 December 2026). The folder is a git repository (branch `main`, remote `origin` at `https://github.com/herpdederp/unslop`) and holds only the note and this handoff.
- History: `C:\Users\Stanchion\Downloads` holds earlier versions (`anti_slop_line_design_note_v<ver>.md`) and reviews (`anti_slop_line_review_v<ver>.md`). The two that matter are the v0.4.8 note and the v0.4.8 review. There is no v0.4.7 file.

## What happened in the last session
One agent reviewed v0.4.8 and then wrote v0.4.9 from its own review. v0.4.9 was made as targeted edits over v0.4.8, so a diff of the two files shows every change (about 110 lines added, 53 removed) and all other text is identical. The note's "Changes since v0.4.8" table lists the changes by finding. In brief:
- The `full`/`snapshot` commit-history setting is recorded as a relaxation, with a one-way switch to `snapshot` before the first graduation attempt.
- Agent sessions hold no credential for the product repository. A new trusted "session broker" gives each session its inputs and opens its pull requests.
- Merges are squashed under a broker-written pull request title.
- Blind controls with no host get a privately reserved host instead of a visible cap.
- §5.2 gains a schedule and a pass estimate for the catch-rate gate.

## What is verified and what is not
Verified in that session:
- Every figure in §5.1 and §5.2, including the new candidate-rule table, was recomputed.
- Both cited preprints (arXiv 2610.12822 and 2611.30185) were fetched and support the claims made, including the 96% to 68% result in Vaid's Experiment 9.
- GitHub's docs confirm the REST API version `2026-03-10` behaviour for workflow dispatch, and the squash option that uses the pull request title alone.
- An anonymous `git ls-remote` of a public repository showed that `refs/pull/*/head` refs persist for pull requests closed years ago.

Not verified:
- v0.4.9 has had no independent review. Its author also wrote the review it applies.
- The claim that GitHub offers no read scope narrower than a repository is consistent with the docs read but not proven. T11 is meant to settle it.
- The pages read do not say what commit message a merge queue uses for a squash.
- No PDF of v0.4.9 exists. This machine has `pdftotext` (use `-enc UTF-8`) but no PDF renderer.

## Choices that still need the owner's confirmation
The review left these open and the author of v0.4.9 picked a default for each:
1. The pilot starts under `full`.
2. The trusted component is named "session broker". ("Export" already means TypeScript exports in the note.)
3. The reading limits are stated to hold only for a private repository and sessions with restricted network access.
4. A reserved host is drawn at a random time in the first three weeks of each 30-day window, or within a week for an extra control in a stalled attempt. Under a cap the control sits among the next `m` reviews, with `m` left to registration.
5. There is one catch-rate cohort per reviewer, pooled across its registered classes. It excludes an attempt's own controls and uses a registered density, with one in ten as the reference.

## Your task
Review v0.4.9 independently, the way earlier versions were reviewed. Read the note and form your own view before weighing the doubts below. The purpose is to find what the author could not see in their own work before the pilot starts.

The author is least sure of these parts, all new in v0.4.9:
- Whether a reviewer can still predict a reserved control, since a review is forced only when no control has been hosted in the window so far.
- Whether the session broker is specified well enough to build: where it runs, what credentials it holds, how a session gets gate findings, and how the controller tells agent-authored from human-authored changes.
- Whether restricting session network access is practical for "any coding agent". If T11 cannot pass, Phase 1 cannot exit.
- Whether the new text contradicts any section it did not touch. Two such contradictions were found and fixed after the first draft (probes that needed the broker in Phase 0, and an exclusion that would have blocked Phase 3's exit), so more may remain.

## Constraints
- All merges stay at L0 through Phase 3. That boundary is fixed.
- Decisions recorded in the revision history were settled in earlier rounds. Reopen one only if you find a concrete flaw.
- If you edit the note, change only what a finding requires and leave other text identical. Add a "Changes since" table and a revision-history entry for the new version.
- Match the note's style: short declarative sentences, no em dashes, typographic apostrophes, `·` separators and `§` references.
- Do not commit, push or publish anything without asking the owner.

## What to return
Save the review as `anti_slop_line_review_v0_4_9.md` beside the note. Follow the earlier reviews' layout: a one-paragraph verdict, a table of what to resolve and when, numbered findings in severity order with line references and a proposed change and test for each, then numerical checks, source checks and scope. Mark what you verified directly apart from what you inferred, and say what you could not check.
