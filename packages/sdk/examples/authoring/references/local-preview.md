# Optional signed-in Dashboard check

First verify the registered model, strict types, CLI build and `check-app.ts`. A signed-in journey also tests the rendered inputs and state saved between tasks.

## Disposable Linux preview

Use a trusted **fictional** standalone starter with its own `node_modules`. The isolated preview only mounts that directory, so hoisted workspaces are unsupported. Inspect the app, invitation, storage and any imports or integrations first. Use the project’s own installed packages. The preview copies source, runs application code and gives the fictional invitee all its configured roles in the copy. Existing project data and passkeys stay untouched.

Requirements: Linux with working unprivileged `bwrap`, `chromium`, `agent-browser`, Node.js and Bun on `PATH`. Tested with Bun 1.5 and agent-browser 0.45.1. The starter must use the stock `dev` command and an invited address at `example.com`, `example.org` or `example.net`. It must have no custom credentials, external storage, linked source files or active integrations.

From the project root, use the actual fictional invitation address:

```sh
agent-browser skills get core
sdk="$(dirname "$(bun -p 'require.resolve("processfocus/AGENTS.md")')")"
bun --no-env-file "$sdk/examples/authoring/references/preview.ts" --fictional admin@example.com
```

The helper creates a private temporary directory, mounts `node_modules` read-only, imports a fresh database, starts the Dashboard in a loopback-only network and registers a virtual test passkey. It uses a new browser profile. It prints the command path for that session after sign-in. **Reuse the printed path for every call.** The wrapper supplies `--session` and the disposable browser’s private socket directory.

```sh
# Set browser to the path printed after Ready: (the part ending in /browser).
"$browser" wait --text 'My To-Dos'
"$browser" snapshot -i
# Use refs from the current snapshot. Example: "$browser" click @e22
"$browser" stop
```

Use `wait --text` for the actual List or task, then `snapshot` for saved text and `snapshot -i` for controls. Refresh refs after navigation. Finish with `stop` even if a step fails. This closes the browser and runtime and removes the copy. The preview expires after 20 minutes. Restart it for a new copy after source changes.

The worker has its own process, network and IPC namespaces. Its filesystem includes the copy, installed dependencies, tools and selected read-only system paths. It needs no access to other projects or existing browser profiles. Use it only for trusted code. Only standard inputs are copied: `src/`, `cedar/`, the package manifest and lockfile, Drizzle config, optional `drizzle/` and `tsconfig.json`. If requirements are missing, the environment cannot run nested namespaces, or sign-in fails, report the gap. Leave the original database and invitations alone. Never scan other sessions, processes, ports or browser profiles.

## Exercise a real journey

1. Open the List, inspect a detail and start the Process. For an editable List, save a change and reopen the record.
2. Make an invalid choice. Check the error. Enter a conditional value and change the controlling choice before submitting.
3. Open the next task from **My To-Dos** and check the saved context. Try each branch. A single user with several roles can demonstrate routing; use distinct identities in model and policy tests to check who can act.
4. Report the completed paths and remaining gaps. Keep passkeys, links and screenshots with private data out of transcripts and Git. Use the app for data checks. A plain SQLite reader can disrupt the Turso runtime at `db/pf.db`.
