# Process Focus

Open source toolkit for modelling and executing business processes.

## Usage

### New project

To set up a new project, run `pfcli init` with an email address:

```sh
bunx --package @processfocus/cli@latest pfcli init ./my-first-org \
  --identity-provider passkey --email admin@example.com
```

Start the Dashboard with:

```sh
cd my-first-org
bun run dev
```

### Existing monorepo (Bun)

Include `apps/*` in the root `package.json` `workspaces` list, then run the
install commands **inside the app**. Bun updates the app's `package.json`
and the shared `bun.lock`. Create the app manifest first:

```sh
mkdir -p apps/pf
cd apps/pf
test -f package.json || printf '%s\n' '{"name":"@my-org/pf","private":true,"type":"module"}' > package.json
```

For SDK-only use, install `processfocus` and its React peer. If your code
imports `effect`, match the version printed by
`bun -p 'require("processfocus/package.json").dependencies.effect'`:

```sh
bun add processfocus react@^19.3.1
```

For local Dashboard development, install all Process Focus packages at the
same version.
Bun's isolated linker requires the app to declare dependencies imported by
the generated organisation bundle, including the local database driver.
Match the Effect version used by the SDK.

```sh
PF_VERSION=$(bun pm view processfocus version)
bun add --exact processfocus@"$PF_VERSION" @processfocus/runtime-local@"$PF_VERSION"
bun add --exact @processfocus/runtime@"$PF_VERSION" effect@4.2.1 react@19.3.1 \
  @tursodatabase/database@0.8.4 @tursodatabase/serverless@1.4.1 \
  @tursodatabase/sync@0.8.4 @cedar-policy/cedar-wasm@^4.15.0
bun add --dev --exact @processfocus/cli@"$PF_VERSION"
```

Export your organisation as `org` from `src/index.ts`. For a working example,
copy the [delivery process](./examples/delivery-process.ts) and its
[form](./examples/delivery-form.ts) into `src/`, then export the example's
`org` from `src/index.ts`:

```ts
export { org } from "./delivery-process.js"
```

#### Configure your coding agent

From `apps/pf`, run:

```sh
bunx --package @processfocus/cli pfcli agents init
```

With the CLI installed locally, use `bun run pfcli agents init`. This creates
the same `AGENTS.md` as `pfcli init` or appends the missing `## Process Focus`
section. An existing section stays unchanged.

For manual SDK-only setup, copy the template without overwriting an existing file:

```sh
cp -n "$(bun -p 'require.resolve("processfocus/templates/AGENTS.md")')" AGENTS.md
```

If `apps/pf/AGENTS.md` already exists, merge the
[Process Focus section](./templates/AGENTS.md) into it once. Commit the
file with the app. It points agents to the installed SDK's guide and
examples, so they follow SDK upgrades even when Bun hoists the package.

### Running a project

With an isolated Bun workspace, Turbopack needs access to `node_modules`
at the repository root. From `apps/pf`, set `PF_RUNTIME_ROOT` to that root
and pass the organisation path relative to it:

```sh
PF_RUNTIME_ROOT=../.. bun run pf-runtime-local --dev --org apps/pf
```

For a standalone project, run `bun run pf-runtime-local --dev --org .` from
the organisation directory. Ignore `.processfocus/` and the local port files
at the runtime root, plus `db/`, `files/` and `dist/` in the app.

## More information

See the [Process Focus documentation](https://www.processfocus.com/docs/) for help developing business applications.

## License

See [LICENSE.md](LICENSE.md) for the O'Saasy license.
