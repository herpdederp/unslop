# Independent test of the intent tokenizer

This is a local analysis plan for an additional retrospective test. It was written after feature development, while collecting Git history and running the existing detectors, before screening the new outcomes or computing new project rankings. There is no third-party registration. Keep the earlier [context study](token-protocol.md) and its results separate.

## Question

Does ranking the actual changes in operations and tests help prioritize defect review beyond volume and the same message signals? Compare the training-free `intent` and `intentChars` scores at the top 10% within each repository. Report the difference in pooled recall of linked failures over 30 days. This is the primary comparison. Report cases gained and lost, absolute counts, product cases, number of PRs reviewed, and volume in added plus deleted lines.

A positive difference with a 95% paired project-week interval excluding zero supports incremental value in this population. An interval spanning zero is inconclusive. Check robustness by resampling repositories and by leaving out each project. Gains over Unslop alone can have value for review even if code volume explains them. Neither a retrospective win nor this evaluation plan authorizes enforcement.

## Population

Use all eligible changes from the following 39 additional public projects, pinned on December 21, 2026 UTC. These are a convenience sample of JavaScript and TypeScript libraries, developer tools and applications. Storybook was left off before collection after zero verifiable matches in the earlier study. Include every project with eligible changes regardless of the number of failures found.

- `cypress-io/cypress`
- `puppeteer/puppeteer`
- `webdriverio/webdriverio`
- `typescript-eslint/typescript-eslint`
- `npm/cli`
- `yarnpkg/berry`
- `vuejs/vitepress`
- `meta/docusaurus`
- `vuejs/language-tools`
- `sveltejs/language-tools`
- `software-mansion/react-native-reanimated`
- `software-mansion/react-native-screens`
- `floating-ui/floating-ui`
- `mantinedev/mantine`
- `radix-ui/primitives`
- `ueberdosis/tiptap`
- `meta/lexical`
- `mermaid-js/mermaid`
- `apache/echarts`
- `TanStack/table`
- `apollographql/apollo-client`
- `graphql/graphql-js`
- `mswjs/msw`
- `axios/axios`
- `Automattic/mongoose`
- `better-auth/better-auth`
- `payloadcms/payload`
- `actualbudget/actual`
- `hoppscotch/hoppscotch`
- `outline/outline`
- `logto-io/logto`
- `remotion-dev/remotion`
- `TryGhost/Ghost`
- `continuedev/continue`
- `RooCodeInc/Roo-Code`
- `openai/openai-node`
- `anthropics/anthropic-sdk-typescript`
- `modelcontextprotocol/typescript-sdk`
- `mastra-ai/mastra`

Apply the previous [data protocol](README.md) to the new projects. Use January 1, 2025 through November 15, 2026 UTC with follow-up through December 18, 2026. Require unique merged PRs on the pinned first-parent history. Cap the unique pool at the first 4,500 SHA strings in ascending order per project before checking for usable diffs. Use the original Git object for message inputs. Exclude unreadable, unsupported, empty and binary changes from this comparison. Retain incomplete detector analyses and run a sensitivity check excluding them.

Screen links in follow-up pull requests, issues and Git commits with all rankings hidden. A single AI reviewer will record explicit reports of failures, regressions or omissions in the new behavior. Treat unexplained reverts, nearby mentions, administrative links, code references without attribution, guesses and unlinked changes as lacking sufficient evidence. Record ambiguous cases separately. Finish adjudication and lock the fixtures before evaluation. Never use new outcomes to select features, weights, budgets or thresholds.

## Frozen ranking rules

The development set consists of 39,235 landings from 27 earlier projects. The experiments explored many variants, including rolling token histories, repository-wide reference counts, normalized edit patterns and overlap with immutable Git messages. The coefficients below were selected during development. No label file, previous audits or fitted classifier are needed at scoring time.

Let L(x) = ln(1 + x). Use the same source, test and support filters as the operation tokenizer. Process up to 262,144 UTF-16 code units of eligible changed text in diff order, removals before additions. Compare the two sides within each hunk. Use exact token triples and roles as in `operations.ts` for file breadth. For the patch-wide count, retain an operation's spelling and generalize identifiers, property names, keys, calls, types, numbers and strings to their categories in its three-token neighborhood. Subtract patterns present on the removed side anywhere in the change. Names in prose use a small English stop list, splitting underscores, camel case and acronym boundaries. No author features are included.

| Component | Contribution |
|---|---|
| Breadth | 0.50 L(sum by source file of distinct incoming operation roles) |
| Novelty | 0.50 L(distinct incoming operation patterns across the patch) |
| Tests | 0.25 L(distinct names in test additions) |
| Agreement | 0.30 L(title terms in eligible added text) + 0.15 L(title terms in newly introduced source tokens) + 0.25 L(title terms in release notes) |
| Wording | +0.25 for corrective language in the message body, +0.15 for conditional wording in the title, −0.30 for maintenance and −0.50 for documentation or test language |
| Optional findings | +0.30 each for a new conditional or a protected-file alert |

Use the first 32,000 code units of the original Git message, remove credit trailers, and use the first body line as title for conventional GitHub merge subjects when possible. Scan up to 16,000 code units of added release notes independently. The tokenizer uses no later descriptions or edits.

- `intent` sums the first five components. `intentPlain` uses the first three only.
- `intentChars` holds agreement and wording fixed, replacing the first three components with two thirds of L(added source characters) + 0.25 L(added test characters), scaling the entire expression. This brings the larger volume measures onto a similar score scale. `intentCount` makes the same substitution using raw token counts. `intentSize` uses character volume and wording alone.
- `combined` and `combinedChars` add the optional findings to the tokenizer and character control respectively.
- Reuse the prior Unslop, size, edit and context baselines. Refitting on the original 27 projects removes duplicate source and patch fingerprints shared with this sample. The prior 20- and 26-project sets stay out of training.

## Further comparisons

Use the [earlier analysis rules](token-protocol.md) for deterministic SHA ties, rank metrics, 4,000 paired bootstrap draws and temporal validation on 2026 landings. Round PR budgets up within projects. Include sensitivity to 5% and 20%, weekly queues, product defects, changes linked to a PR or commit, complete analyses, orders within size bands, and separate queues among passing and flagged changes.

Compare against the actual Unslop blocking queue with both its PR and line counts as caps per project. Report all three policies, using only its PR count, skipping whole changes that exceed the remaining lines, and filling as many slots as possible under both caps via the existing uniform line-price search. Also compare 10% of slots with caps of 10%, 25% and 50% of all changed lines. Compare against the character control under each policy. Check the cost of the selections as well as the cases found. Treat all additional comparisons as descriptive.

Reuse the earlier JS/TS follow-up tracing to check repair locations separately. Keep that proxy out of adjudication and fitting. These retrospective associations cannot determine authorship or the true defect rate.
