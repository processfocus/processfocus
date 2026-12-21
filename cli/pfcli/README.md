# pfcli

`pfcli` builds Process Focus organisations and manages their cloud hosting.
Use [pforg](../pforg/README.md) to work with Processes, Todos and records inside
an organisation.

## Coding agents in an existing app

From the app directory with `processfocus` installed, run:

```sh
bunx --package @processfocus/cli pfcli agents init
```

With a local CLI, use `bun run pfcli agents init`. The command creates
`AGENTS.md` from the installed SDK template or appends the missing
`## Process Focus` section. It preserves existing sections, including your
edits, and only updates the current directory.

## Local development

```bash
pfcli init ./my-org --email admin@example.com --identity-provider passkey
```

This creates an invite-only organisation, installs its dependencies, and imports
it into a local database. From `my-org`, run `bun run dev`. When the Dashboard
is ready, interactive startup opens passkey registration for the invited
administrator. Use `bun run dev --no-open` to skip automatic setup. As a
fallback, run `pfcli invitation registration-link . --email admin@example.com`
while the runtime is running. Passkeys require no OAuth credentials.

The starter composes the organisation in `src/org.ts`. Find its Todo process
in `src/processes/` and its form definitions in `src/forms/`. Add List
definitions to the empty `src/lists/` directory as needed.
`pfcli init` also copies the installed SDK's `AGENTS.md` template into the
project root to help coding agents find the SDK guide and CLI workflows.

Passkey registration opens in your system default browser. To choose another,
run `bun run dev --browser firefox`. The browser identifiers are `chrome`,
`firefox`, `edge`, `brave`, `safari` (macOS), `browser`, and `browserPrivate`
(private mode for a supported default browser). The `open` package also
supplies these platform-specific names:

- Linux: `google-chrome`, `google-chrome-stable`, `chromium`, `chromium-browser`,
  `microsoft-edge`, `microsoft-edge-dev`, and `brave-browser`.
- Windows: `msedge`.

For example, `bun run dev --browser microsoft-edge-dev` selects Edge Dev on
Linux. `--no-open` and CI still suppress automatic setup.

To use OAuth, choose a provider such as `google` and set its client ID and
secret before running `init`. Repeat `--identity-provider` to combine passkeys
and OAuth or to configure multiple OAuth providers. With passkeys and OAuth
configured, interactive startup asks before opening registration.

Development mode watches organisation edits. For a production preview, run
`bun run build` then `bun run start`.

To update the local database manually or build deployment artifacts:

```bash
pfcli import ./my-org
pfcli build ./my-org
```

Import includes schema migrations. Use `--database-path` when the database is
outside the organisation's default `db/pf.db` location.

## Cloud hosting

With no Git selection, `pfcli deploy` uses the exact installed `processfocus`
version from a Bun, npm, pnpm, or Yarn registry install with a lockfile. Yarn
must install into `node_modules`. The Backend verifies the release's npm
provenance and deploys the attested public source revision.
A frozen install keeps selecting the same release even if the npm tag changes.
The Deploy Attempt log records the npm version, public SHA and Backend SHA.

For a workspace checkout or unpublished rehearsal tarballs, install
`@processfocus/cloud-deploy` and create `src/cloud-deploy.ts`:

```ts
import { CloudDeploy } from "@processfocus/cloud-deploy"

export const cloudDeploy = new CloudDeploy({ platformRef: "trunk" })
```

To verify merged public-package changes, use an authorized existing Backend
and set `platformRef: "trunk"`. For a reproducible Git deployment, select a full
commit SHA.
The CLI evaluates `src/cloud-deploy.ts` with `PF_ENV` set to the target
customer environment, so the config can select a different ref per environment:
`platformRef: process.env["PF_ENV"] === "prd" ? releaseCommit : "trunk"`.

Set `platformSource: "public"` to resolve `platformRef` in the official
`processfocus/processfocus` mirror. Use a branch name such as `"trunk"` to
follow that branch. Both `pfcli build` and `pfcli deploy` resolve a configured
branch once per build and record its commit in `dist/deploy-manifest.json`.
For standalone builds, set `PF_ENV` if the selection depends on the target.
When running pfcli from source, a branch name pins the checkout's `HEAD` if
the selected platform repository contains it. This keeps the runtime aligned
with the bundled Cedar files even when a different branch is checked out.
pfcli trusts local remote-tracking branches and only tries to fetch the commit
if none contains it. After a force-push or branch deletion, stale tracking
refs can cause deployment to fail if the remote no longer has the commit.
For an unpushed commit or an installed pfcli, it resolves the remote branch
instead. Remote lookups need network access and Git read access. For an offline
Git build, pass `pfcli build <org-path> --platform-sha <40-character-commit>`
to pin a known platform revision explicitly.
Each Deploy Attempt uses the same commit for the Dashboard and generic runtime.
Starting a new Deploy Attempt resolves the branch again and can pick up a newer
commit. The build logs `Deployment platform SHA` alongside `Deployment Backend SHA`, which identifies
the revision supplying the AWS deployment code. To reproduce the public inputs
after the branch advances, keep `platformSource: "public"` and set `platformRef`
to the logged platform SHA.

Setting `platformRef` without `platformSource` selects the private monorepo
(`processfocus/monorepo`). Remote branch resolution requires Git read access to the
selected repository. For private repositories the CLI tries HTTPS and SSH,
starting with SSH for an SSH checkout of the platform. A full commit SHA skips
the CLI lookup. If checkout fails, deployment stops without falling back to
another source or to published packages.

To migrate, move `platformRef` and `platformSource` from `Organisation` into
`src/cloud-deploy.ts`. For one release, `pfcli deploy` accepts the old settings
with a warning if the file is absent. Using both is an error.

Log in to the Console, choose a project and environment, then deploy:

```bash
pfcli auth login --base-url <console-origin>
pfcli projects
pfcli env list --project <project-number>
pfcli deploy ./my-org --project <project-number> --env <environment-name>
pfcli deploy status --project <project-number> --env <environment-name>
```

Deploy checks for an active Backend execution before building or uploading,
even with `--no-wait`. Ctrl-C stops waiting, not deployment. After an
interruption or timeout, run `pfcli deploy status` for the same project and
environment before retrying. Status reflects the Backend process execution,
not the underlying CodeBuild runner.

Configuration belongs to a project's stage. For example, to store an already
exported environment variable as a secret:

```bash
pfcli config set --project <project-number> --stage <stage-name> API_TOKEN --secret
```

Redeploy after changing stage configuration. Use `logs` for runtime diagnostics
and `custom-domain` for certificate status and DNS records.

For GitHub Actions authentication, see
[project OIDC federation](../../docs/authentication/project-workloads.md).
Use `pfcli workload list`, `save`, or `remove` with `--project <number> --env <name>`.
The registration applies only to that Process Focus environment. Give the job
`id-token: write` and run `pfcli deploy --project <number> --env <name>` within
48 hours. In GitHub Actions, the organisation path defaults to the current
directory. The first matching exchange binds the repository and owner IDs.
Remove and recreate an expired registration. Production is the default;
for dev, set `PFCLI_BASE_URL: https://dev.backend.processfocus.com`.

For `pfcli workload save`, pass only the filename to `--workflow`. For example,
use `--workflow deploy.yml` for `.github/workflows/deploy.yml`.

Use `pfcli workload save --environment <name>` when the GitHub Actions job
uses a GitHub Environment. Omit `--environment` to match jobs without one;
omitting it on an edit removes the previous setting. Adding, changing, or
removing the setting starts a new 48-hour validation window. This does not change the
Process Focus deployment target selected by `pfcli deploy --env`.

Grant `deploy`, `database-download`, or `database-upload` for the operations
the workflow needs. `PFCLI_WORKLOAD_PROVIDER_USER` is retired
and explicitly rejected.
Long-running commands exchange fresh GitHub assertions as needed. Failed
OIDC authentication never falls back to saved credentials or a client secret.

## Databases and access

- `pfcli db download --masked --project <number> --env <name>` requests a
  Masked Database Download. If you can download the full database, you can
  request a masked copy of the same environment without a separate grant.
  The masked command never returns a database credential or falls back to a
  full download. For masked-only access, a Backend administrator can give the
  user the `/Developer` sign-in role. The project owner must also use the
  Backend GraphQL mutation `setScopedRoleAssignment` to assign `/Developer`
  to the sign-in email for the environment or project. To revoke access,
  use the same mutation with `assigned: false` and a fresh `requestId`.
  For TursoDB, the trusted worker captures the live database after authorisation
  and applies the deployed policy. pfcli waits up to five minutes for preparation
  without relying on scheduled backups. It prints the snapshot time, policy revision
  and SHA-256 digest. Use `--output ./copy.sqlite` to choose the offline file.
  pfcli verifies the digest and database before replacing existing output.
  Download access lasts up to five minutes and can end sooner if the signing
  credentials expire. If access expires, request a new download.
- `db download` starts a fresh read on each invocation, using Turso Sync for
  SQLite or a logical dump for TursoDB. Both full and masked downloads replace
  existing output only on success. Local edits do not update the hosted database.
- `db upload` replaces the entire hosted database, including its schema. The
  environment keeps the uploaded schema until the next deploy runs migrations.
  If the database comes from a different platform version, redeploy the
  environment after uploading it. The default `data-copy` mode preserves the
  destination's authentication identity; `exact-restore` also replaces authentication
  state.
- `db shell` opens live read-write access using the external
  [Turso CLI](https://docs.turso.tech/cli/installation). It requires Database Shell
  permission. Its short-lived token may be visible in local process listings.
- `invitation` and `grant role` support operator bootstrap and access management.
  Registration Links, recovery links and frontend JWTs are credentials; keep
  their output private.
- `get-frontend-jwt` and `refresh-frontend-jwt` accept `--client-id` to select
  a credential by its OAuth client ID. Without it, they use the configured
  frontend client as before.
- `destroy` deletes a hosted environment and its AWS stacks and requires `--yes`.

## Command help

```bash
pfcli --help
pfcli deploy --help
pfcli deploy status --help
pfcli --completions bash
```

The package also includes a generated [command reference](dist/command-reference.md)
and [Usage spec](dist/pfcli.usage.kdl). These are created during the build and
shipped with the release.
