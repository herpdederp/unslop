# Find changes that are likely to need a follow-up

`risk` ranks the changes that landed on a branch by how likely they are to need a fix or a revert later, and lists the ones worth a second look. It reads Git history only. It runs no project code and calls no model or service. The list is advisory and never changes the exit code.

Run it from a built Unslop checkout. The standalone CLI doesn't include it yet.

~~~sh
npm run build
node dist/src/cli.js risk --repo /path/to/project
node dist/src/cli.js risk --repo /path/to/project --since 4w --above 98
node dist/src/cli.js risk --repo /path/to/project --after "$PREVIOUS_HEAD" --json > risk.json
~~~

- The default range is the last seven days up to HEAD. `--since` takes hours, days or weeks, such as `36h` or `4w`.
- `--after` takes the full SHA of an earlier landing and covers everything since. Use the `tip` of the previous report to pick up where it stopped.
- `--above 98` lists only changes that score higher than 98% of the ones before them. The default is about 93%. A higher number gives a shorter list.
- `--json` prints every change in the range with its rank. Listed changes also carry the earlier follow-ups in the same files, with the commit that followed up.

## How a change gets on the list

Every first-parent commit counts as one change, so a merged pull request is judged as a whole. Its score combines three things:

- **The change itself**: its size, the files and code it edits, its tests and the wording of its message.
- **Routine**: how much it resembles the 128 changes before it. Most look-alikes, such as another version bump, score lower. Files that keep changing score a little higher.
- **Earlier trouble**: whether its files and folders were part of changes that needed a follow-up. This memory loses two thirds of its weight every 120 days.

A score means little by itself, because projects differ in size and habits. So a pull request is compared with the 512 pull requests before it in the same project, going back a year at most, and listed if it scores higher than about 93% of them. Commits without a pull request number are compared with each other in the same way. There is no quota. A quiet week can list nothing and a rough one several changes.

Git also tells which changes needed a follow-up: reverts, messages such as "regression from #12", and fixes or reverts that name a pull request from the 30 days before. So it helps to name the earlier pull request in the fix.

## How well it works

We ran the command over 123,585 merged pull requests in 222 public JavaScript and TypeScript projects. A public issue, revert or fix tied 4,169 of them to a failure within 30 days. None of these pull requests was used to fit the ranking.

| Pull requests to look at | Share of all | Failures found | Right |
| --- | ---: | ---: | ---: |
| Listed by `risk` | 8.2% | 964 (23.1%) | 9.6% |
| The largest for their project, same number | 8.2% | 752 (18.0%) | 7.5% |
| Picked at random, same number | 8.2% | 340 (8.2%) | 3.4% |

"Right" is the share of the listed pull requests that had a reported failure. The gain over size alone is 5.1 percentage points (95% interval 3.3 to 6.9). Half of the projects were completely new to the ranking. There it found 22.6% of the failures in 8.6% of the pull requests.

A shorter list is right more often. With `--above 98` it holds 2.5% of the pull requests and 9.8% of the failures, and 13.1% of it is right.

## Limits

- It's a list of places to look, not an alarm. Nine in ten listed pull requests had no reported failure.
- It misses three in four failures. Use it to decide where to look first, never to skip a review.
- An AI made the failure labels from public reports, so failures that nobody wrote about count as fine. Of 44 labels we read, 35 were clear failures, 9 were minor and none was made up.
- We had compared earlier versions of the ranking on the same 222 projects, so others may see slightly less.
- Only merged pull requests were measured. Commits without a pull request number are ranked too, but we don't know how well. Open pull requests aren't covered.
- A young project has little to compare with. The report says how many earlier changes a rank is based on.
- The clone needs up to two years of history before the first change it ranks. A shallow clone that lacks it stops with an error.

The weights in `src/risk/model.json` fit the measurements in `src/risk` exactly, and a test fails if a measurement changes. To change one, fit the weights again with the study code on the `codex/tokenizer-benchmark` branch.
