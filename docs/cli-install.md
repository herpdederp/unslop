# Install the local Unslop CLI

Use Node 24.14 or later in the 24.x line, npm and a recent Git with `--no-lazy-fetch` and `--since-as-filter`. The standalone archive provides [working-tree checks](evidence.md), [history audits](audit.md), [review evaluation](evaluation.md), [behavioral verification](behavior-review.md) and [controlled comparisons](review-studies.md).

The archive uses TypeScript, YAML, Zod and the SAX parser `saxes@6.0.0` with `xmlchars@2.2.0` for Cobertura XML. Builds that import `minimatch` also include the matcher and its three dependencies. The archive omits the hosted controller, database, sandbox, Stryker and Vitest. The optional local fault runner requires an existing Vitest 4 installation in the project or a directory specified with `--deps`.

[Discovery](discovery.md) also runs from the standalone archive. Use `node cli.mjs discover --help` from the extracted package. Its generated examples use Node and the included TypeScript compiler. The local model adapter under `examples/discovery` is opt-in.

[Pre-merge checks](check.md) work with the included compiler and local Git history. The archive reads saved Knip and Fallow results. Direct `--knip` runs require a full Unslop installation.

## Install from an archive

Get the tarball from a trusted build. Check its SHA-256 against the value supplied by the builder. A matching hash confirms identical bytes, so keep the expected hash somewhere you trust. The archive is a private local build. It has no registry release.

In a fresh directory, extract the archive, install its pinned packages and inspect the available commands. Replace the example archive path with your copy.

~~~sh
tar -xzf /path/to/unslop-cli-0.4.9.tgz
cd package
npm ci --ignore-scripts --no-audit --no-fund
node cli.mjs --help
node cli.mjs check --help
node cli.mjs evidence --help
node cli.mjs audit --help
node cli.mjs evaluate --help
node cli.mjs discover --help
node cli.mjs behavior --help
node cli.mjs gaps --help
node cli.mjs review --help
node cli.mjs compare --help
node cli.mjs experiment --help
~~~

The archive includes `npm-shrinkwrap.json` with the exact versions and integrity values from the full project lock. The first install still needs a registry or populated npm cache. After installation the commands read local files and Git history. They do not install the target project's dependencies.

## Prepare a review worksheet

Run these examples outside the audited project. Start by saving the proposed targets once. Review and freeze the settings and random seed before examining the study period.

~~~sh
node cli.mjs evaluate targets > targets.json
~~~

Use `--review --json` to include the ranked commits and the comparison group. This example uses seven days. For a repeatable study, follow the [evaluation guide](evaluation.md) to pin the revisions.

~~~sh
node cli.mjs audit --repo /work/project --since 7d --review --json > weekly.json
node cli.mjs evaluate sample --audit weekly.json --targets targets.json > worksheet.json
~~~

Give each reviewer a separate copy of the blank worksheet. After both reviewers independently complete their copies, including distinct reviewer IDs, score them against the same audit and targets.

~~~sh
node cli.mjs evaluate score --audit weekly.json --targets targets.json --labels first.json --labels second.json
~~~

## Build a distributable archive

From a clean Unslop checkout, run the following commands. The first two are also the full development installation.

~~~sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node scripts/pack-cli.mjs
~~~

The last command writes a versioned tarball and its `.sha256` file to `.work/packages/`. Pass an output directory as the first argument to change that location. Rebuild after source changes. The packager follows imports from the CLI launcher into `dist/` and preserves the module layout used to calculate the audit ruleset. It stops for a new dependency or an unpinned dependency graph so the smaller package can be reviewed. The pack step runs offline and never publishes.

The packager treats `minimatch/package.json`, used for the ruleset fingerprint, as part of `minimatch`. A build that imports either requires a direct pin to `minimatch@11.0.12` in both project manifests. The reviewed dependency tree includes `@isaacs/nonrecursive-glob-match@1.1.0`, `brace-expansion@5.1.4` and `balanced-match@4.0.4`. The packager checks the locked versions, dependency declarations, tarball URLs and SHA-512 integrity fields before copying the entries. If the tree changes, review it in [the packager](../scripts/pack-cli.mjs) and repeat the installation checks.

## Diagnose missing packages on a mirror

If a clean install fails on a package such as `caniuse-lite`, run this probe from the source checkout. It needs only Node, npm and the root lockfile. It uses a fresh temporary cache and compares the downloaded package with the locked integrity. Pass another locked package name to check that package instead.

~~~sh
node scripts/check-package.mjs caniuse-lite
~~~

Use the same npm user configuration and registry as the failing job. If the job configures the registry in a project-local `.npmrc`, set `npm_config_registry` for the probe because it uses a temporary project. Keep credentials in your usual npm credential store. Do not paste tokens, configuration files or raw logs into bug reports.

| Result | Next step |
| --- | --- |
| `verified` | The exact archive was available. Check the failing job's registry, account and scope settings. |
| `E404` or `ETARGET` | Check the requested version and access rights. Ask the mirror operator to sync the missing version and its tarball. Some registries hide unauthorized packages behind a 404. |
| `E401`, `E403` or `ENEEDAUTH` | Refresh the normal registry login and check read permissions. |
| Network error | Check the proxy, DNS, network policy and registry availability. |
| `EINTEGRITY` or `integrity mismatch` | Stop and investigate the returned bytes with the registry operator. |

Keep the original lockfile intact. For the local tools, a trusted standalone archive avoids the full build's `caniuse-lite` dependency. If policy permits a comparison with the public registry, test the same public package and version from a separate shell with `npm_config_registry` set to `https://registry.npmjs.org`.

## Repeat the installation checks

Run the full installation and build above with an empty npm cache. Then run the explicit network integration test. It requires `tar`, access to the public npm registry and permission to bind an ephemeral loopback port.

~~~sh
node scripts/test-cli-install.mjs
~~~

The test builds two archives and compares their bytes by SHA-256. It checks a clean full install through a local mirror restricted to public npm tarballs in the project lock. It then makes the locked `caniuse-lite` unavailable and verifies the smaller CLI still installs from both public npm and the mirror. Each install uses its own cache. The test exercises help, error status, a committed review with factory fingerprints, evaluation targets, a blank worksheet and a working-tree edit that disables a test. It also verifies the behavior plan, the short review and a sample paired comparison without installing Vitest. Temporary installations live under `.work/` and are cleaned up afterward.

Use `node scripts/test-cli-install.mjs dist --standalone` to repeat just the archive and CLI checks. Repeat with the minimum and a newer supported Node 24 release. Compare hashes using the same source revision, compiler, npm version and platform. A loopback mirror exercises registry routing and missing packages. It cannot validate a particular company's authentication, certificate chain or cache policies.

### Verified matrix

The development build was checked on Windows x64 with npm 11.17.0 and Git 2.55.0. Each full install used a copy of the root manifests in a fresh directory. Both standalone checks used the same compiled files.

| Node | Full install from public npm | Full install via loopback mirror | Standalone public npm | Standalone mirror missing `caniuse-lite` |
| --- | --- | --- | --- | --- |
| 24.14.0 | Passed | Passed | Passed | Passed |
| 24.19.0 | Passed | Passed | Passed | Passed |

Both runtimes produced identical tarball hashes from those inputs. The full installations added 432 packages on this platform. The standalone installations fetched three. The diagnostic verified the locked `caniuse-lite@1.0.30001833` on public npm and reported `E404` on the incomplete mirror. The test counts lockfile tarball requests separately from npm's optional update check. Recheck the matrix after dependency or compiler changes.

A separate Windows x64 check with Node 24.19.0 and npm 11.17.0 exercised the three-package build and a combined build using the protected-path matcher. Both installed from public npm and the incomplete loopback mirror. The combined build fetched exactly seven locked tarballs and flagged a hidden file under `pipeline/**`. Each build produced identical archives on two consecutive pack runs.
