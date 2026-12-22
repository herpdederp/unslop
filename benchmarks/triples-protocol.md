# Independent validation of three-token patterns

This final new-project test answers whether the *structure of code tokens* adds value beyond volume at a fixed number of reviews. It uses the original training-free `patterns` score, with no changes to its lexer or weights. The prior twelve-project test found 156 cases versus 159 for its character control. On three later test sets, the same score found 223 versus 217, 530 versus 518, and 454 versus 428. The last of these was one of many secondary comparisons. It motivates a separate test. The [workload validation](workload-protocol.md) on additional changes in known repositories is distinct and remains in progress.

## Frozen question

Use the top 10% of eligible changes per repository, rounded up. Order by decreasing score and ascending full SHA for ties. The main endpoint is the fraction of all changes with a linked failure within 30 days that make this queue. Compare `patterns` with `areaCharacters`, then `areaTokens`, then `detectors`. The first two comparisons use **exactly the same** file groups, deletion weight and square-root transformation. The last uses the learned ranking of Unslop findings alone. Require a positive difference with a paired 95% project-week interval excluding zero on all three comparisons to claim that triples beat all three in this sample. If any comparison fails, report it as inconclusive or negative. Also report intervals by repository, wins and losses by repository, and leave-one-repository-out differences. No model selection or extra trials on this sample.

A role is a guard, effect, value, declaration, call, name, punctuation or other operator. Use a separate boundary symbol. Count distinct ordered triples centered on each non-punctuation token by file and by side of the patch. Do not form triples across hunks or files. Sum the per-file counts within a group. The group score is its weight times the sum of the square root of the additions and 0.2 times the square root of the removals. Weights are 1 for existing source, 0.5 for new source and 0.25 for supporting code. Sum the three scores. Use the previously locked [lexer](../src/defect-model/roles.ts), file filter and 262,144 UTF-16 code unit token budget. The character control includes all eligible changed text, so also check unclipped inputs.

## Sample

The 38 projects below were chosen before obtaining outcomes or viewing scores. Include all eligible changes in each project, including projects with no cases. Follow the [original collection rules](README.md) and the 4,500-SHA cap for the same date window as the [intent test](intent-protocol.md). These public Git histories and API records use the branches at collection time. Projects can have moved, rewritten history or changed branches. Count missing matches and exclusions. As in the other studies, screen follow-up evidence with rankings hidden and lock the labels before calculating scores. The 27 development projects supply all fitting data. Keep all other studies out of the fitting set.

- `angular/angular-cli`
- `nuxt/ui`
- `nuxt/content`
- `nitrojs/nitro`
- `vuejs/router`
- `element-plus/element-plus`
- `vuetifyjs/vuetify`
- `primefaces/primeng`
- `primefaces/primevue`
- `quasarframework/quasar`
- `ionic-team/ionic-framework`
- `react/react-native`
- `callstack/react-native-paper`
- `react-native-community/cli`
- `pixijs/pixijs`
- `mrdoob/three.js`
- `maplibre/maplibre-gl-js`
- `Leaflet/Leaflet`
- `pmndrs/react-three-fiber`
- `TanStack/form`
- `TanStack/db`
- `getsentry/sentry-javascript`
- `PostHog/posthog-js`
- `supabase/supabase-js`
- `firebase/firebase-js-sdk`
- `mongodb/node-mongodb-native`
- `LibreChat-AI/LibreChat`
- `openai/openai-agents-js`
- `CopilotKit/CopilotKit`
- `FlowiseAI/Flowise`
- `twentyhq/twenty`
- `toeverything/AFFiNE`
- `louislam/uptime-kuma`
- `umami-software/umami`
- `jitsi/jitsi-meet`
- `nocodb/nocodb`
- `ToolJet/ToolJet`
- `RocketChat/Rocket.Chat`

## Secondary checks

Report the same queues on product cases, complete detector analyses, 2026 landings, and changes with matched line-count ranges. Include average precision, rank area, top 5% and 20%, weekly queues and both PR and line costs. Compare the actual blocking queue, the baseline with both size and findings, the intent tokenizer, and controls with added and deleted lines and hunk counts. Repeat the dual budget checks, including the balanced comparison, and the workload measures. Report the separate earlier test groups when discussing stability. These additional analyses are descriptive. Failure links are incomplete and rely on reviewer judgment. This test cannot establish authorship, true defect rates or time saved by individual reviewers.
