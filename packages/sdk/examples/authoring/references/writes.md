# Editable Lists and automation

Direct List creation, List editing and starting a Process are separate operations. Use one server-side data source for all paths. Detail rows include display-only fields. Use `ReadOnly(TextField(...))` on immutable detail values, ordinary fields for editable values, and an independent create struct with its own browser export.

## Make the Dashboard save work

The edit screen selects **every List output column** from the update response, including hidden columns. GraphQL validates that selection against the **detail struct**. If a column is missing, saving fails before the update callback is reached. Keep these aligned:

- Include **all output field names** in the detail struct, including `id` and flags. Include them in the records returned by both `itemQuery` and `update`. Project user input down to the editable fields.
- For an internal ID, declare `id: ReadOnly(TextField({ label: "ID" }))` in the detail struct and use `withFormRules(..., () => ({ id: { hidden: true } }))` to hide it. A hidden output column still needs its detail field.
- Test `list.outputFieldNames().every(key => list.formFieldNames().includes(key))`, a real save, the returned row and a subsequent read. Run `check-app.ts` after the build. Callbacks alone miss GraphQL selection errors.

## Opening the store from multiple workers

Keep the default SQLite journal for this example. Set `PRAGMA busy_timeout` on each connection before creating tables. Create tables with `IF NOT EXISTS`; seed once under an immediate transaction or use unique keys and `INSERT OR IGNORE`. Two workers can both be the first to open an empty store.

Running `PRAGMA journal_mode = WAL` on every connection can fail with `SQLITE_BUSY` during simultaneous startup, even with a busy timeout. If the application requires WAL, enable it once during exclusive setup before workers start. This advice applies to your own local `bun:sqlite` store. Leave the Process Focus runtime database to the runtime.

[check-open.ts](check-open.ts), run by `check-store.ts`, starts two fresh Bun workers. Both load the module before either opens the file. Both retry the same action; the stored ID and row count must agree. Adapt it to the application's own store. Also try competing actions with different keys, then reopen and verify the result. Test first access on an empty file separately from writes to an existing database.

## Working example

From the app directory, run the storage check:

```sh
sdk="$(dirname "$(bun -p 'require.resolve("processfocus/AGENTS.md")')")"
bun "$sdk/examples/authoring/references/check-store.ts"
```

It uses the installed SDK to create, filter, page, update and reopen real records. Adapt these pieces together:

- [room-forms.ts](room-forms.ts): `directoryEntry` for create, `directoryEdit` for details. Keep both schemas browser-safe.
- [editable.ts](editable.ts): the complete server-side `List`. Only `title` can change; the server projects the submitted fields down to that one value. Update returns the full row or `null`. Create returns the generated string ID.
- [rooms-store.ts](rooms-store.ts): one connection per worker, a unique normalised code, and a transaction with an optional operation key.
- [check-store.ts](check-store.ts): how to drive the registered instance in a test. `Effect.flip` exposes typed failures; narrow `_tag` before checking a field.

With these modules directly under `src/`, register in `src/org.ts` after defining the unit, roles and any process:

```ts
import { addDirectory } from "./editable"
import { openRooms } from "./rooms-store"

let rooms: ReturnType<typeof openRooms> | undefined
export const directory = addDirectory(operations, employee, () => rooms ??= openRooms())
```

Pass a Process instance as the fourth argument for a shortcut. Match its first Form's permissions to the intended starters. `ListUpdateValidationError` is exported by `processfocus`. For create, the SDK expects a tagged Effect failure, `ListCreateError`. Use the class in `editable.ts`; the package omits its constructor.

Recheck conditional constraints server-side. A List receives the fields of a struct, so the callback must validate its input independently of browser rules. On a Process Form use `validate: input => Effect.succeed(messageOrUndefined)`. Catch correctable errors before automation and enforce uniqueness atomically at insertion.

## Permission to create

Default policies allow List view and update for members of `roles`. **Create also needs a grant** in the configured `cedar/custom.cedar`. Use exact slash-prefixed paths from `"/" + role.node.path` and `list.normalizedPath()`, including unit names. Example for a root role and a nested List:

```cedar
permit (
  principal in PF::Role::"/Employee",
  action == PF::Action::"create",
  resource == PF::List::"/operations/directory"
);
```

Scope each grant to the intended role and List. Verify the built `dist/cedar/custom.cedar` and use a permitted and unrelated principal if testing authorisation. `list.executeCreate(input)` tests the callback only.

## Persistence

Put source under `src/store/`. The starter ignores `db/` at every depth, including `src/db/`. A fresh checkout loses code there. Use `db/` only for generated data.

In a `NodeStep`, translate business errors to tagged errors with `retryable: false`. Preflight uniqueness when submitting a request and again when approving it, then enforce it at insert.

- Follow the app's existing storage convention. For a standalone Bun pilot a separate `bun:sqlite` file under `join(process.env.PF_RUNTIME_ROOT ?? process.cwd(), "db")` is shared by local runtime workers. Open lazily on the server, create the directory first, use bound parameters, map sort keys to known columns and handle contention. Never open the runtime's `db/pf.db` with a SQLite client: it uses Turso with a separate WAL protocol.
- Keep the record ID separate from editable attributes. Enforce uniqueness on a normalised key in storage. Apply updates only to editable fields. For a side effect in a `NodeStep`, use its `input` to capture `ctx.process.executionId` and identify the logical action. Persist an operation key (unique per step and execution for a once-only step). In a transaction return the original result on replay; unrelated collisions are errors. Write inside the executing Effect. `SystemStep` is abstract.
- Verify through `executeCreate`, `executeUpdate(id, changes)`, `executeItemQuery(id)`, filtered `executeQuery` and the actual step's `input` and `execute` methods. Retry with the same operation key. Reopen the same isolated test store from a second process and check the ID, edits and row count. Keep test data out of the pilot.

Use a single transaction for any operation that consumes a limited resource. Validate at submission for early feedback, then check availability again inside the write. In SQLite, `transaction.immediate(...)` serialises writers at the start of a transaction. A conditional `UPDATE ... WHERE remaining >= ? RETURNING ...` can decide availability. Store the outcome with the operation key in that same transaction, including any refusal. A retry should return the first outcome even if availability has changed.

For a step that can run several times in one execution, use a durable identity per occurrence. A `NodeStep` can read `const { todoId } = yield* CurrentStepJobContext` inside an `Effect.gen` in `execute`. Import it from `processfocus`. In tests supply the same identity on replay: `Effect.provideService(CurrentStepJobContext, { todoId, stepPath: step.node.path })`. Verify separate requests, a retry of each, and reopening the store.

## Isolate tests and workers

Give each test suite a private store. Use `mkdtempSync(join(tmpdir(), "example-"))` with `tmpdir` from `node:os`. Open lazily after setup. Pass a path directly to the store, or set `PF_RUNTIME_ROOT` before loading an app that reads it. Close connections, restore the original variable and remove only your own directory in `finally` or `afterAll`.

**Pass the same path to every worker**, including the one that reopens the store. On Bun 1.4.5 and 1.5.0 a `Bun.spawn` or `Bun.spawnSync` child can inherit the initial environment even after the parent assigns `process.env.PF_RUNTIME_ROOT`. That can change pilot data while all tests pass. Use an argument, or pass an explicit environment:

```ts
const child = Bun.spawnSync({
  cmd: [process.execPath, "--no-env-file", "tests/reopen.ts", root],
  env: { PF_RUNTIME_ROOT: root },
  stdout: "pipe", stderr: "pipe",
})
assert.equal(child.exitCode, 0, child.stderr.toString())
```

In `tests/reopen.ts`, check `assert(process.argv[2] && process.env.PF_RUNTIME_ROOT === process.argv[2])` **before opening the store**. Read an existing record before retrying its write. A retry alone could create the expected row in a different file. See [check-store.ts](check-store.ts).

For a trusted app whose store uses `PF_RUNTIME_ROOT`, run `bun "$sdk/examples/authoring/references/check-isolation.ts"` before plain `bun test`. This starts the suite with a fresh, empty outer root. It fails if `bun test` fails or leaves anything there. Each suite must own its own inner directory. The check cannot catch hardcoded paths, writes relative to the working directory or files deleted during teardown. Inspect storage paths first. Use a disposable project if in doubt.
