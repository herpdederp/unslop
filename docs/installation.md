# Installing a measurement line

For the managed deployment, use [Vercel, Supabase and GitHub Actions](hosting.md). The file-based configuration below covers a long-running self-hosted service. Both installations use the same authenticated records and SQL migrations.

This guide covers one private GitHub.com organization repository, one private CI repository and one private verification repository. Use separate disposable repositories for rehearsal. Keep real installation secrets, product files and private cases outside this checkout. The [operating guide](operations.md) begins with the Phase 0 threshold.

## 1 · Separate the roles

| Location | Inputs and permission | Keep out |
| --- | --- | --- |
| Controller and trusted broker | Approved release, App private key, current policy, separate database roles, protected digest file and service keys | Candidate processes, candidate plugins, model processes and untrusted Git hooks |
| CI host | Approved observer release, Actions identity and a product-only read credential | App private key, verification data, database access |
| Verification host | Approved observer release, Actions identity, private cases and expected answers | Product credentials and CI secrets |
| Worker guest | One JSON task, pinned runtime, offline dependencies, a disposable filesystem | Host mounts, sockets, network, Git checkout, Actions token, expected private answers |
| Builder guest | One broker repository, read-only tool image and disposable home | Controller account, shared agent memory, credentials, Docker socket and network |
| Operators | Their own signing key and approved public policy | Other operators’ keys and workflow tokens |

The CLI can run on a trusted operator machine. The `builder` subcommand runs where the session folder has been made available to the isolated Docker host. The returned session path is for the trusted launcher. Never give a builder access to the host shell. The controller and broker are one trusted service in this implementation. Keep the Docker daemon that runs user-supplied tools off the controller host. Export only the assigned directory to a separate builder machine and retrieve its stopped working tree at the same broker path. Preserve the session ID and do not copy a previous guest’s home or cache.

## 2 · Build and qualify the images

Install the locked dependencies with Node 24. Build the images in the trusted source tree. The sample tags are for local qualification.

```sh
npm ci --ignore-scripts
npm run build
docker build -f deploy/worker/Dockerfile -t unslop-worker:0.4.9 .
docker build -f deploy/builder/Dockerfile -t unslop-builder:0.4.9 .
```

The worker image seeds an npm cache from [a separate lockfile](../deploy/worker/dependencies/package-lock.json). Replace the empty fixture dependency project with the approved product dependency set, including build and testing dependencies. Bake any required packages into the protected image without retaining registry credentials. The guest uses `npm ci --offline --ignore-scripts`. A package missing from the cache, an unsupported native build, a nonstandard runner or an unobserved entry point needs a protected adapter and a new qualification run. No automatic online fallback exists.

Run the normal build, suite, holdout and deletion probes in disposable checkouts. Check framework inventory, discovery, module resolution, generated files, test IDs, mutation attribution and artifact contents. Compare the measured p95, including mandatory range overruns, with the budget. The bundled configuration uses TypeScript emit, the tool image’s ESLint and Prettier rules, a protected Vitest configuration and a base TS configuration. It does not run product-defined scripts. Review differences from the product’s real commands before accepting this profile.

After release approval, make the worker available to the observers by an immutable registry digest. The observer executes `docker pull` by that digest. Configure registry read access on the protected host if necessary. The guest never receives it. The builder image can be extended with a qualified local coding agent and its dependencies. The supplied base image contains tooling and the access probe. It contains no model or model login. A remote model integration needs its own restricted relay and fresh access tests.

## 3 · Prepare the GitHub App and the two observers

Install the App only on the three intended repositories. Grant the minimum repository permissions needed by the selected operations. The [installation token code](../src/github.ts) requests one repository and a subset of permissions on each call. The App key remains at the controller.

| Repo | App operations |
| --- | --- |
| Product | Read metadata and administration for protection checks. Read and write contents for the broker and squash. Read and write pull requests. Read and write checks for the required verdict. |
| Protected CI and verify | Dispatch the registered workflow, read the exact attempt and all job pages with Actions write and read access. |

GitHub documents additional Workflows permission for editing Actions files. Keep trusted observer changes in their protected repositories. The broker’s ordinary product tokens do not request that permission. Treat workflow releases as an independently reviewed gate change. Consult [GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app).

1. Set the product webhook URL to `https://YOUR-HOST/v1/github` with the exact shared secret and JSON delivery. Subscribe to pull requests, pull request reviews and pushes. The service checks the signature on the original bytes and deduplicates delivery IDs. It re-reads GitHub for the decision. An unexpected merge group pauses landing.
2. Put the reviewed TypeScript source, package files and tsconfig at the root of each protected observer checkout. Copy [observe.yml](../deploy/ci/observe.yml) to `.github/workflows/observe.yml` in CI and [verify.yml](../deploy/verify/verify.yml) to `.github/workflows/verify.yml` in verify. The verified revision must contain the workflow and the observer code. Protect the default branch and the dispatch ref against unrelated changes.
3. Set `LINE_URL` and `LINE_AUDIENCE` as repository variables on both observers. Use a unique HTTPS audience matching the controller policy. Only CI receives `PRODUCT_READ_TOKEN`. Limit it to read access to the one product repository, including pull requests for the selector. The product repository holds no verification credentials. Use [GitHub OIDC claims](https://docs.github.com/en/actions/reference/security/oidc) and verify the actual job and step names at rehearsal.
4. Store private cases at `private/scenarios.json` in verify. The [invoice example](../examples/private/invoice.json) shows the supported shape. Use new, undisclosed cases. Register their IDs, authors and class or path mappings in policy. Store regression fixtures at `regressions/<canonical-digest>.json` in CI. Keep the same fixture on the base and the candidate.
5. Pin both protected commit SHAs and the worker digest in the controller policy. A newer branch tip never counts as the enrolled revision. Rehearse the [dispatch response](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event), [exact workflow attempt](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run-attempt) and [paginated jobs](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt).

### The serialized landing profile

Use the existing product protections during measurement. Rehearse the following profile on the disposable product before making the line required. The App may need to produce a rehearsal check before it appears as an expected source.

- Use strict up-to-date PR heads. Require `anti-slop/verdict` from the enrolled App. Keep unrelated required checks in force. Enable administrator enforcement. Forbid force pushes and deletion.
- Restrict writes to the base to this App alone. The service validates the classic branch protection response and rejects any user, team or second App in the writer list. [GitHub’s restrictions](https://docs.github.com/en/rest/branches/branch-protection#update-branch-protection) require an organization-owned repository for this profile. Review any additional rulesets and bypasses separately.
- Enable squash merging with `PR_TITLE` and `BLANK`. The controller also supplies the exact title and empty message and checks the resulting commit. See [squash settings](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/configuring-commit-squashing-for-pull-requests).
- Disable competing merge paths and native merge queues. The [merge API](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) conditions its write on the PR head. The controller checks the base and prospective tree before publication and verifies the resulting single parent, tree and title. Exclusive writer configuration matters during the interval between those calls. [Ordered group evaluation](../src/service/queue.ts) is available to adapters. It does not activate a native queue.

## 4 · Create a dedicated database

Use a new PostgreSQL database. The local integration test exercises PostgreSQL 17. Supply `LINE_MIGRATION_DATABASE` only to a one-time migration process with permission to create the schema and two group roles.

```sh
npm run line -- migrate
```

The command installs [the main schema](../db/001_line.sql) followed by [bounded transfer staging](../db/20261213010244_bounded_transfers.sql) and [row security policies](../db/20261213022122_private_role_policies.sql). For a database already on the original schema, apply the remaining files in order with the migration owner before restarting the service. Recheck role grants. Staging rows expire independently of the retained evidence.

Create two separate least-privileged login roles through the organization’s normal database administration process. For logins named `line_controller` and `line_ingest` the grants are

```sql
GRANT unslop_control TO line_controller;
GRANT unslop_ingest TO line_ingest;
```

Do not grant either login ownership, superuser, role administration or membership in the other group. The ingestion login can invoke the restricted append and artifact functions. The controller reads immutable observations and appends registration, journal and delivery records. Separate connections are required because observer writes run while the controller holds its transaction lock. Use encrypted connections, protect backups and restrict access. The ledger contains product source, evidence, review text and private manifests. Each artifact is limited to 64 MiB. Size the pilot for repeated full state and candidate snapshots. Test restoration and retention before use. A database owner or a compromised controller remains inside the trust boundary.

## 5 · Configure real identities and policy

Use [policy.yaml](../examples/policy.yaml) only as a starting point. Replace repository IDs, installation IDs, names, job names, audience, revisions, image, suite, risk map, owners, tool versions, budgets and timings. Use decimal GitHub IDs as quoted strings. Set one unique Ed25519 public key for each maintainer, reviewer and owner in `authority.operators`. Each operator creates their own private key in a protected directory outside Git. One way to generate a pair is

```sh
openssl genpkey -algorithm ED25519 -out operator.pem
openssl pkey -in operator.pem -pubout -out operator-public.pem
```

Use only the public PEM in policy. Keep the private PEM with the named human. Recovery is disabled with `recovery: null`. To enable it, predesignate a different authority, its distinct public key, accepted unavailability evidence kinds and the Ed25519 method. Preload any potential replacement’s operator public key outside the reviewer list. The earlier designation must authorize the single-use roster signature.

Verify the parsed policy with `npm run line -- policy --policy /etc/unslop/policy.yaml`. Record the resulting digest outside the product and place only its 64 lowercase hexadecimal characters in the protected approval file. An independent reviewer must confirm this digest in a signed enrollment command. Rehearse that both reviewers can inspect packets and that an ineligible signer fails.

## 6 · Start the service

Use [the environment template](../.env.example) as a list of names. Do not give every process every variable. Use a secret manager for the App key, separate PostgreSQL URLs and three independent high-entropy secrets of at least 32 characters. Keep the draw and challenge keys stable across restarts. `LINE_PROFILE` is a SHA-256 digest of the enrolled builder image, account, network policy, client, credential setup and hosting plan. Keep its source record and recompute on changes. A changed profile requires a new access review.

Run `npm start` after building. Bind the service to a trusted interface. Terminate HTTPS at a reverse proxy, preserve the raw webhook bytes, restrict access to the command endpoint and suppress request bodies, authorization and challenge headers from logs. The default address is `127.0.0.1:8080`. `GET /health` is a liveness check. It grants no assurance about external services. Reconciliation runs every 15 seconds.

| Mode | Effect |
| --- | --- |
| `measure` | Default. Collect observations and inspect decisions. Broker PR submission and verdict publication are disabled. |
| `check` | Rehearsal. After enrollment, baseline exit and access qualification, it can open broker PRs and publish pending or failed checks. Success and landing are withheld. Use a disposable target. |
| `land` | The App can publish success and squash after the full decision. Every merge through Phase 3 still needs current human approval. |

Stay in measurement until Phase 0 exit, independent enrollment and live access qualification. Exercise the gate with isolated private fixtures first. If deployment policy, builder isolation, private workflow identities or protections are uncertain, stop the writer and investigate. Never remove a required check as a workaround.
