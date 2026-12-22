# Workload validation on the remainder of the earlier samples

The earlier 39-project test found 437 linked failures in 5,200 slots for the intent tokenizer and 424 for its character control. The difference in recall was inconclusive. The tokenizer selected about 32% fewer changed lines. This observation motivates the following **new** test of workload on disjoint changes. The original result stands.

## Scope

Use the 17 projects with more than 4,500 unique matching landings in the confirmation, panel or replication studies. Within each, take all SHA strings after the first 4,500 in the original sort, then apply the original file checks. The candidate total is 49,234 before exclusions. Keep all eligible repositories regardless of coverage and all eligible PRs regardless of findings. Follow the [same rules for evidence](README.md). The Git histories, original API pages and time windows are unchanged. Reapply the same reference discovery to the new PRs. The reviewer sees candidate reports with rankings hidden. Some follow-ups, related exposure and modified files may be shared with earlier work. Prior project-level results are known. This checks new PRs within known projects. It is neither a new-project nor a forward-in-time test.

Use the frozen [intent weights and control](intent-protocol.md) verbatim. No feature, weight or threshold search. Fit the comparative Unslop models on the same 27 development projects, removing duplicates as before. Withhold the other test PRs from fitting. Freeze outcomes before looking at the new scores. Report incomplete analyses, clipping and project counts.

## Primary outcome

Measure review effort up to each documented case in an unmodified ranked queue. Order each project's changes by decreasing score, breaking ties on ascending SHA. At each linked PR, record cumulative lines added plus deleted across all regular text files **through the end of that PR**, divided by total changed lines in that project. Average this fraction across cases. Lower is better. Every case has equal weight. Include the full PR cost since no particular location of a defect is assumed. The same PR's own cost cancels in the paired difference. This is equivalent to comparing the area under recall versus the fraction of changed lines reviewed. It is a retrospective ranking measure. It does not supply a stopping rule.

The primary difference is mean effort with `intentChars` minus mean effort with `intent`, in percentage points of repository lines. A positive difference means the tokenizer reaches linked failures sooner by that measure. Use the locked 4,000-draw paired bootstrap on project-weeks with cases. Also resample whole projects and report differences by project and after dropping each project in turn. The principal interval must exclude zero to support an improvement on the chosen endpoint. A result driven by only a few projects needs qualification.

## Checks and controls

- Measure PR count in place of lines, and the mean of the two cost fractions. Check median ranks, product cases, merged PR or commit evidence only, 2026 changes, and complete analyses. For an outlier check, cap each PR's line cost at the 95th percentile in its project. Repeat the primary comparison on project-week queues.
- Report exact case counts at 5%, 10% and 20% of PRs per project. Compare average precision and ROC area. Include the raw token count control, operation patterns alone, the combined tokenizer with two findings, and detector-only and size-plus-detector rankings.
- At 10% of PRs, apply project line caps of 10%, 25% and 50%. Also use the actual Unslop blocking and test-weakening queues as separate sources of both PR and line budgets. Report the existing skip and balanced policies. Comparisons under both caps should state the actual PR and line costs. The unbalanced policy can leave many slots unused. Include the matched balanced comparison to avoid mistaking this for a benefit in detection.
- All checks are descriptive. The effort measure assumes every changed line costs the same to review. Large generated changes, repeated edits, attention and setup costs can invalidate that assumption. The data do not measure minutes or actual reviewer success. These links establish neither authorship nor the causal effect of review.
