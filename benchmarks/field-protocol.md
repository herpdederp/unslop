# Do edit tokens buy more review coverage?

The [sampling plan](field-sampling.md) and [fixed roster](field-frame.json) define the projects, selection and time window. Keep every eligible PR. The 45-project and 99-project patch studies contributed to development of this rule and its evaluation policy. Report those as exploratory. Preserve the conclusions of the earlier protocols, including the failed fixed-slot replication. No labels, rankings or examples from the new projects may be used to choose the rule.

## What is predicted

A hit is a change with an accepted public reference to a failure within 30 days, counted once. Use the [original eligibility and outcome definitions](priority-protocol.md). The endpoint includes tooling failures. Report product failures separately. An unlinked PR can contain a defect. A reference to a failure is evidence of an association. There is no authorship label.

Collect the immutable Git inputs and public records independently of scores. Lock the eligible commits and analysis before screening outcomes. Screen references with rankings hidden. Record accepted and uncertain decisions and the merged follow-up mapping. Lock those records before comparing scores. These are local digests, without an independent timestamp or a second reviewer.

## Fixed edit rule

Use [the same tokenizer](../src/priority/tokenizer.ts), [structural pass](../src/priority/structure.ts) and [history of up to 128 previous changes](../src/recurrence.ts) in the benchmark and the local command. Each repository starts empty. The current PR enters history only after scoring. Keep both sides of a hunk separate. Never use a later comment, commit, author or outcome as an input.

The [edit rule](../src/edit-tokens.ts) has no fitted weights, vocabulary file or need for past labels. It was chosen after comparing variants on earlier projects. Use the score directly to rank changes and apply the line limit. It is an ordering score with no probability interpretation. The score adds the following contributions, where L(x) means log(1 + x).

- Count hunks with at least one added guard or effect, distinct parts of added identifiers absent on the deleted side and distinct terms in added test text. Add half L(hunks), half L(name parts) and one quarter L(test terms). Hunk and identifier counts include qualifying configuration files. A shared name part counts once per patch.
- Credit file breadth and changes to existing files, discount documentation and cap the contribution of added lines at 64. The tokenizer itself can still process the rest of a large change.
- Use the original title and body, including word diversity, mentions of infrastructure, maintenance, conditions and fixes. Credit activity in the busiest touched source directory and discount repeated titles, descriptions, paths, recently touched files and repeated code triples.

The [control calculations](../scripts/token-edits.mjs) share the same scope, message and history terms unless indicated. Raw counts replace action hunks with nonempty tokenized hunks, new name fragments with all added lexer tokens divided by 20 and test vocabulary with added test lines. The length control uses nonempty hunks, added source characters divided by 100 and added test characters divided by 40. These fixed scales limit the influence of the first few tokens or characters. A third control uses raw hunk and token counts with the original test vocabulary. Further comparisons omit the two code-history penalties or use the three edit counts alone.

## Primary comparison

For each repository separately, allow the ceiling of 10% of the PRs and the floor of 10% of all added and deleted lines. Include tests, generated files and lockfiles in line cost. Use the same [allocation](../src/defect-model/budget.ts) for every ranking. Keep changes whole. Rank by score, using ascending full commit ID for ties. If the highest-ranked PRs do not fit, find the largest feasible number of PRs and subtract a common price per line from that method's scores to fill that many slots within the cap. Search separately for each ranking. This is a deterministic approximation. It uses PR sizes and scores only. All methods must open the same number within a project. Report how many lines each actually selected.

This models a reviewer choosing from an available backlog. It cannot establish when a live reviewer would have seen the defect. The budget policy was chosen on the earlier projects because an unconstrained ranking often selected a few very large changes.

Use the change in recall in percentage points. For each comparison, sum cases gained minus lost and divide by all linked cases. Form a paired percentile interval by resampling whole repositories with cases, using 4,000 draws, seed 125371 and [the existing implementation](../src/defect-model/paired.ts). Include repositories without cases in workload totals. A step passes if the lower 95% endpoint is strictly positive for every comparison in it. Stop making confirmatory claims at the first failed step. Publish every result.

1. To recommend the rule for this budget over Unslop, require improvement against both the ranking fitted to Unslop findings and the same family using volume, file mix and token counts as well.
2. To attribute a gain to the edit units beyond size, also require improvement against both the raw count and character controls.
3. To isolate the added actions and name fragments, also require improvement against the raw count control retaining test vocabulary. This still groups several features together. It does not isolate BPE or recurring triples alone.

Report product cases and the subset in which a named follow-up actually replaces a substantive JS/TS line introduced by the PR. Also show an alternative proxy in which any fix-titled landing replaces such a line. Those outcomes never enter the tokenizer. Improvements on public reports alone cannot support a claim about finding the exact faulty line.

## Additional checks

- Report the same ranking at 10% of PRs without a line cap. Repeat the earlier fitted history score at that cutoff against both Unslop rankings. Keep its 85-project training set, model and controls unchanged. This is a separate descriptive replication. The result cannot overturn the primary test.
- Compare raw flags with the same number of review slots per repository. Also report untrained BPE sequence frequency, message and path controls, fitted patch scores and the combined findings and patch ranking.
- Show the alternative policy that skips any PR too large for the remaining line allowance. Report the mixed effort model, weekly and ten-PR batches, complete inputs, source changes and the later-year slice. For 2026, keep earlier changes as context and use the separate fitted weights trained only on changes whose follow-up ended before 2026. The hand-written rule is unchanged. Its development did include later examples in other projects.
- Check commit disjointness, exact reproduction of the locked patch score, all selected counts and line limits. No prospective deployment or merge-policy change follows from these results.
