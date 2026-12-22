# Do repeated token sequences help?

This is a **secondary experiment** using the [100-project sample](external-protocol.md). It cannot change the decision in that protocol. The original 45-project evaluation was already known when this experiment was designed. Treat its history results as exploratory. The public projects, period, eligibility, outcomes and reviewer are shared with the main replication.

## Prediction

Keep the original patch tokenizer and the original training data. Add a rolling vocabulary of the last 128 eligible first-parent changes in each repository. Start empty, include empty channels, measure a change, then update the vocabulary. Never use outcomes from the study projects. Do not connect separate projects. In the dated replay, earlier changes still contribute context. Only 2026 changes enter the dated review queue. Weekly queues do not reset the vocabulary.

Tokenize the original Git title, body and paths. Track the changed files, source files, source directories and test files separately. Track triples of neighboring roles, operation spellings in context, pairs of names separated by a token and triples of spellings centered on a non-punctuation token. Spend at most 65,000 UTF-16 units on the changed source, counting both removed and added text against the same allowance. Form triples within an added hunk only. Keep up to 512 distinct entries per code or file channel. Message terms use the original tokenizer's input bounds.

For each channel measure the number of distinct tokens or patterns, highest count of prior changes sharing one, fractions seen in history, together in a single change and in the last eight changes, and the best normalized and rarity-weighted overlaps. The [implementation](../src/recurrence.ts) defines the smoothing constants and exact matching rules. Fit each recipe separately with the original solver, scaling and penalty, using 155,541 changes from the original 85 training projects. Also freeze the version trained only on changes with completed follow-up before 2026.

## Decision

Use the same within-project ranking, mean fraction of the queue opened through each linked change, 4,000 paired project bootstrap draws and seed as in the [first patch study](priority-protocol.md). Lower fractions are better. A difference is the control minus the history score. Check the following in order with a strictly positive lower endpoint of the 95% interval. Stop making claims at the first failure.

1. To support the history-aware ranking, require `tokenPast` to reach cases earlier on average than the unchanged patch score (`tokenStatic`).
2. To attribute a gain to code history, require it to reach cases earlier than both the version with only message and path history (`tokenWithoutHistoryCode`) and that same control with the four current code-pattern counts (`tokenWithSizes`). Both controls retain the full original patch tokenizer.
3. For a claim about all patch patterns in this model, also require earlier retrieval than `tokenWithoutPatch`. That control keeps the original change and token counts, message and path inputs, and history of messages, files and paths.

Report 10% recall, lines selected, product cases, weekly queues, effort, source coverage, complete inputs, full history, and the dated test as descriptive checks. A gain in average rank does not establish a gain at a fixed cutoff. The historical sample includes only eligible PRs after the original sampling cap. A live repository contains additional changes and can have a different mix.

The [secondary lock](history-lock.json) records the analysis and weight digests before inspecting the new projects' outcomes. It is a local record without an independent timestamp. Recompute the original scores from the same Git inputs and verify them against saved predictions before comparing queues.
