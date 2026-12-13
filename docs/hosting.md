# A measurement deployment on Vercel

Use a dedicated `unslop` Vercel project and an empty Supabase project. Pin the source release and keep the implementation repository separate from the three private rehearsal repositories. No product writer, App installation, model credential or reviewer signature is needed to deploy the first profile.

## What runs where

| Service | Responsibility |
| --- | --- |
| Vercel | The [container](../Dockerfile) runs Node 24 and Git as an unprivileged user. Production receives the HTTP routes and a [scheduled](../vercel.json) authenticated reconciliation request each minute. Only `measure` is accepted by this entrypoint. |
| Supabase | The private `unslop` PostgreSQL schema stores the journal, pilot state, uploads, immutable artifacts, evidence and broker exports. The controller and ingestion roles have separate logins. Neither is a database owner. |
| GitHub Actions | The private build and verification repositories run independently. A manual preflight checks OIDC delivery without any product credential. The normal workflows require a registered plan and approved pins. |
| Vercel Sandbox | Optional after qualification. Each authorized launch gets a new network-denied VM, a bounded lifetime, one export and no shared drive or snapshot. Only the stopped output is retained. |

Vercel documents its [container runtime](https://vercel.com/docs/functions/runtimes/container) as beta. Instances can stop between requests. Database transactions serialize work across instances and the controller holds no durable state on local disk. `/health` and `/` expose status and mode. A healthy response says nothing about reviewer enrollment, pilot outcomes or a particular observer run.

## 1 · Select and verify the destinations

Confirm the organizations and any new recurring charges with the owner. Choose the actual transaction pooler address from the new database's Connect panel. Use [transaction pooling](https://supabase.com/docs/guides/database/connecting-to-postgres#supavisor-transaction-mode) on port 6543 and require a verified TLS certificate. This application uses parameterized queries with no named prepared statements. Choose a nearby Vercel region. The checked-in deployment selects `sfo1`.

The hosted PostgreSQL client checks the server name and certificate chain. Its [public CA](../src/records/supabase-ca.json) is the [Supabase production root](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt) linked by [Supabase Studio](https://github.com/supabase/supabase/blob/master/apps/studio/hooks/custom-content/custom-content.json). This root expires on 26 April 2031. For rotation, obtain the replacement from [Database Settings](https://supabase.com/docs/guides/database/psql), verify its fingerprint independently, update the certificate and test pin, and recheck both logins before rollout. Do not disable TLS validation. The ordinary HTTPS client trust store is unchanged.

In the main checkout, verify the CLI identity and team before linking. Use an existing link only if the team ID, project ID and name all match the new project. Stop if the target is an unrelated project. The deployment uses the Container preset. Select it explicitly when Vercel detected a different framework.

```sh
vercel whoami
vercel teams ls
vercel project create unslop --scope TEAM
vercel link --yes --project unslop --scope TEAM
vercel project inspect unslop --json --scope TEAM
vercel project update unslop --framework container --scope TEAM
npm ci --ignore-scripts
npm run build
```

The CLI examples use `TEAM` for the team slug. The setup helper takes the absolute path to the authenticated CLI's `vercel/dist/vc.js` entry as `CLI`. This lets Node pass sensitive values directly on stdin on Windows as well as Linux. It checks the API and `.vercel/project.json` before any production environment write. Run the framework update only on the verified new project.

## 2 · Prepare the private fixtures

Run `node scripts/rehearsal.mjs PATH` with a new output directory. It builds three clean source trees and a digest manifest. It performs no remote writes. Create each named repository as private, then initialize its `main` from the matching tree only. Do not push the parent directory, credentials or local test runs. Record each numeric repository ID and the full workflow commit SHAs. Protect the observer branches against unrelated edits. Keep the existing human review path on the product. The seed product and arithmetic cases are disposable public fixtures.

- `unslop-pilot` contains the TypeScript fixture. It holds no observer credentials.
- `unslop-ci` contains the build observer and its own manual preflight.
- `unslop-verify` contains the independent observer, its own preflight and sample cases. It receives no product read token.

For a deployment before repository selection, omit both product and observers in step 3. That deployment supports health, authenticated reconciliation and signed reports. A threshold requires a real product. A profile without a product can attach its first product while retaining the original maintainer and key. Never reuse a database with pilot history for a different product.

## 3 · Prepare the database and operator

Put the target information in a private JSON file. The example below is a template with deliberately invalid placeholders. Use the GitHub account's actual numeric ID for the signing maintainer. Use one stable HTTPS audience for both observers. Use a URL under the receiving service’s control, such as its production origin followed by `/v1/observers`. If the final alias is unknown, a unique URL under an owned domain also works as an audience identifier. A GitHub repository URL failed token issuance during rehearsal. The setup helper rejects `github.com` audiences.

```json
{
  "scope": "TEAM",
  "team": "team_REPLACE",
  "project": "prj_REPLACE",
  "database": "SUPABASE_PROJECT_REF",
  "pooler": "HOST_FROM_THE_CONNECT_PANEL",
  "maintainer": "GITHUB_USER_ID",
  "product": {
    "id": "PRODUCT_ID",
    "name": "OWNER/unslop-pilot",
    "branch": "main",
    "private": true
  },
  "observers": {
    "audience": "https://UNSLOP_SERVICE_DOMAIN/v1/observers",
    "build": { "id": "CI_ID", "name": "OWNER/unslop-ci", "revision": "FULL_CI_COMMIT" },
    "verify": { "id": "VERIFY_ID", "name": "OWNER/unslop-verify", "revision": "FULL_VERIFY_COMMIT" }
  }
}
```

Run this as the maintainer in a trusted operator session. `PRIVATE` must be a new directory outside the checkout. The helper creates a private directory, limits its Windows ACL to the current identity, or requests mode 0700 on Unix. Keep the resulting credentials under the operator's control and back them up in a protected vault.

```sh
node scripts/hosting.mjs prepare --scope TEAM --cli CLI --target TARGET.json --directory PRIVATE
```

The directory contains `operator.pem` for signing, the public `profile.json`, a `report.json` command, `roles.sql` with salted SCRAM verifiers, the target and `production.json` with sensitive service values. Keep the entire directory private. The operator signing key stays off the host. The helper cannot rotate an existing identity by rerunning preparation.

Inspect the empty database first. With a migration administrator, apply [001](../db/001_line.sql), [the upload migration](../db/20261213010244_bounded_transfers.sql), [role policies](../db/20261213022122_private_role_policies.sql), then the generated `roles.sql` to the verified new project. An installation already on 001 applies the remaining migrations in order and retains its existing login grants. The ordinary `line migrate` command installs all three schema files on a fresh database. Never give either application login administrator or cross-role privileges. Keep the schema out of the exposed Data API list. Check [Supabase security and performance advisors](https://supabase.com/docs/guides/database/database-advisors) after migration.

```sh
node scripts/hosting.mjs check --scope TEAM --cli CLI --directory PRIVATE
node scripts/hosting.mjs env --scope TEAM --cli CLI --directory PRIVATE
```

For a new project, enable [Supabase SSL enforcement](https://supabase.com/docs/guides/platform/ssl-enforcement) before deploying. Changing that setting closes existing pooler connections. The first command checks the two TLS logins and their exact application grants. The second adds missing production variables using the Vercel CLI. It does not replace existing values. Do not use it to change an existing policy. The web process never receives a Supabase service key, an administrative URL or a private operator key. The production values are `PORT=8080`, `LINE_MODE=measure`, the profile, its digest, two pooler URLs, a webhook secret and a separate `CRON_SECRET`. Vercel sends the latter as a [bearer credential on scheduled requests](https://vercel.com/docs/cron-jobs/manage-cron-jobs#securing-cron-jobs).

## 4 · Deploy and test the live service

```sh
npm run verify
npm run verify:report -- reports/latest.json
vercel deploy --dry --json --scope TEAM
vercel deploy --prod --scope TEAM
vercel inspect PRODUCTION_URL --scope TEAM
node scripts/hosting.mjs smoke --scope TEAM --cli CLI --directory PRIVATE --url PRODUCTION_URL
```

Check the dry run's file list before uploading. Only the controller source, locked package manifests, TypeScript config and container/deployment configuration belong in it. `.vercelignore` excludes the fixtures, database scripts, reports, local credentials and release evidence. Git-triggered deployments are disabled so an implementation push cannot silently replace the qualified release.

Wait for READY. Use the verified production `https://…vercel.app` origin without a trailing slash. The smoke test checks its project and production target before sending credentials. It checks health, declines a false webhook signature, rejects an anonymous cron request, fetches an authenticated operator report, rejects the same signed command a second time, then runs a real authenticated reconciliation. The report creates a signed audit entry. It never starts the clock or creates a fictitious observation.

Create a repository webhook only on the private product. Use JSON at `PRODUCTION_URL/v1/github` with the matching webhook secret, TLS verification and the push, pull request and review events. Verify GitHub's ping and a redelivery. The service verifies the raw bytes and retains hashes and minimal event metadata. Webhook counts never substitute for process observations. GitHub does not split large deliveries. A webhook over the [provider request limit](https://vercel.com/docs/functions/limitations#request-body-size) can be rejected before ingestion. Check failed deliveries and reconcile against GitHub.

Set `LINE_URL` and `LINE_AUDIENCE` as repository variables on both observers. Dispatch each `preflight.yml` on its pinned main ref. Require both jobs to succeed and match their role, job, run and revision in the signed report. OIDC uses the [GitHub claims](https://docs.github.com/en/actions/reference/security/oidc), with no product token or GitHub App key in this rehearsal. Preflight records are separate from accepted evidence.

The CLI and observers send larger requests in authenticated 3 MiB parts. Staging is private, keyed by the writer, ordered, bounded and expiring. Final assembly checks SHA-256 and the normal signature or observer binding. Commands are capped at 8 MiB, result batches at 32 MiB and immutable artifacts at 64 MiB. Large responses stream to the client. PostgreSQL remains the immutable evidence store. Size it for the pilot's artifacts, exports and journal growth.

### Correct an audience rejected by GitHub

If GitHub refuses to issue tokens for the initial audience, verify that the service’s stable production URL plus `/v1/observers` works. A single correction is available before the first accepted preflight, threshold or full-policy enrollment. Run the following command with the original operator directory.

```sh
node scripts/hosting.mjs correct-audience --scope TEAM --cli CLI --directory PRIVATE --url PRODUCTION_URL
```

The helper verifies the project, live profile and signature, stages an owner-signed approval in the journal, and updates only the production measurement profile and its digest. It cannot change a repository, workflow revision, product, maintainer or key. Keep the original private directory protected. Use its `service-audience` subdirectory for future operations. Deploy the tested release, run the smoke test against the new profile, set both observers’ `LINE_AUDIENCE` to the exact approved value and trigger new preflights. Re-running a previous job increments its attempt and will be rejected. Activation retires the previous profile and preserves every event.

## 5 · Start the right clock

For signed commands set `LINE_OPERATOR_KEY_FILE` to the private PEM path, `LINE_ACTOR` to the maintainer ID and `LINE_URL` to the production origin.

```sh
npm run line -- send --kind measurement --policy PRIVATE/profile.json --input PRIVATE/report.json
```

The measurement profile permits only `report`, `threshold` and `observe`. Agree the [Phase 0 rule](operations.md) before sending a signed threshold. The first accepted threshold starts the pilot. Wait at least 14 days and collect the required observations, paired probes and independent evidence. If the rule needs mature rework data, respect the 30-day window. A functioning service alone cannot authorize a phase exit.

For the complete controller, follow [installation](installation.md) to enroll real observers, a dedicated GitHub App and independent signers. Replace `LINE_MEASUREMENT_JSON` with `LINE_POLICY_JSON` and a new matching `LINE_APPROVED_DIGEST`. Supply the App PEM in `LINE_APP_PRIVATE_KEY`, separate `LINE_CHALLENGE_KEY` and `LINE_DRAW_KEY` secrets and the actual `LINE_PROFILE`. Retain the product ID, name, branch, maintainer, public key and registered CI budget. Redeploy and verify. The first full-policy startup retires the initial profile and preserves its journal. Old measurement-only instances cannot resume signing or recording events against that database. This hosting entrypoint still rejects `check` and `land`.

## 6 · Qualify a builder separately

The base builder has no coding agent. Add the selected offline executable at `/opt/line/bin/agent` in a reviewed derivative of the builder. Pin it as `BUILDER` for [Sandbox.Dockerfile](../deploy/builder/Sandbox.Dockerfile). Publish only the approved image to the team's private Vercel Container Registry. The controller needs its immutable `vcr.vercel.com/TEAM/IMAGE@sha256:…` reference. [Vercel supports pinned sandbox images](https://vercel.com/docs/sandbox/concepts/images) and [project OIDC](https://vercel.com/docs/sandbox/concepts/authentication).

Use the intended Vercel project identity for `npm run line -- sandbox-probe --image VCR_DIGEST --input ENVIRONMENT.json`. The environment record describes the account, hosting plan, client, toolchain and credential restrictions without secrets. The command uses a synthetic fixture. It requests a new VM with `persistent: false`, `networkPolicy: "deny-all"`, no network ports, mounts, source credentials or snapshots. The trusted launcher uses private Linux namespaces and drops privileges to uid 1000. Missing isolation features stop the run. Each VM must pass the existing 30 checks before agent work begins. A VM probe alone cannot establish live T11.

After real review, configure `LINE_SANDBOX_IMAGE`, `LINE_SANDBOX_ENVIRONMENT` and the resulting profile digest in `LINE_PROFILE`. The independent reviewer signs the access record after checking the actual client and private fixtures. A signed `session` or `probe-start` then stores a bounded broker export. Submit a signed `{"action":"sandbox-run","session":"SESSION_ID"}` once per export. No database lock spans the VM run. The service discards the guest after the builder stops. Only explicitly requested relative files from that output are eligible for the following probe or relay. A failed or interrupted reserved session needs a fresh export. Relay remains disabled on this deployment.
