# Build with Process Focus

The Dashboard renders the schemas exported by your organisation. Use the
examples shipped with the installed SDK so they match its public API.

Run commands from the app directory. Set `sdk` once per shell so the checks
also work when the package is hoisted to the workspace root:

```sh
sdk="$(dirname "$(bun -p 'require.resolve("processfocus/AGENTS.md")')")"
```

## First pass

1. Read `src/org.ts`, `src/index.ts`, `package.json` and the [installed SDK guide](../../AGENTS.md).
2. Compare `bun -p 'require("processfocus/package.json").dependencies.effect'` with the project's Effect version. Match the SDK's version so schema types agree. Use `typescript` and `@types/bun` for strict type checking.
3. Run the in-memory checks from the app directory:

   ```sh
   bun "$sdk/examples/authoring/references/check.ts"
   ```

   Read the examples that match the requested features:
   - [room-forms.ts](references/room-forms.ts): portable fields, numbers, conditional rules, display and locking.
   - [money.ts](references/money.ts) for two-decimal currencies, [dates.ts](references/dates.ts) for calendar days. Both can run in the browser.
   - [bookings.ts](references/bookings.ts): register a List and lookup. A conditional review and the direct path share one automated step, then the requester gets a receipt. Both example modules assume `src/`; adjust browser paths when moving them.
   - [linked.ts](references/linked.ts) and [linked-forms.ts](references/linked-forms.ts): [dependent lookups](references/public-api.md#linked-lookups-on-the-signed-in-dashboard), including saved drafts and server checks.
   - [notices.ts](references/notices.ts) with [notice-forms.ts](references/notice-forms.ts): two reviews, independent decision fields and one personal outcome. Use distinct keys for each decision.
   - [check.ts](references/check.ts): real graph, typed context, List, Form, eligibility and automation tests. Adapt [flow-test.ts](references/flow-test.ts) into your test directory for typed actors, routing and decoding. Use `StepMeta` for fixtures and `satisfies` for inputs. Avoid `any` or `as never` to silence a mismatch; wrong context keys break real bindings.
   - Editable Lists and durable writes: use [editable.ts](references/editable.ts) and [writes.md](references/writes.md) for create, update, field errors and Cedar grants. Follow [the first-open check](references/writes.md#opening-the-store-from-multiple-workers) when several workers share a file. Run [check-store.ts](references/check-store.ts) for simultaneous startup and retries. Keep the default SQLite journal in each worker. [Isolate the tests](references/writes.md#isolate-tests-and-workers): pass the scratch path to every child explicitly. For an app using `PF_RUNTIME_ROOT`, run [check-isolation.ts](references/check-isolation.ts) before plain `bun test`.
4. Register your factory in `src/org.ts` (e.g. `export const bookings = addBookings(operations, employee, operations_manager)`). Keep Todo, authentication, `configureOrg`, policies and the invitation. Compile this first pass. For any remaining errors, check the specific public export with `bun -e` or read its declaration. Import only from public entry points, including in tests.

## Decisions to make while adapting

**Access.** Give a role the permissions the task calls for. List viewers and Process starters are independent. To use a List shortcut, a person needs List access and permission on the first Form. Use `supportingRoles` only for additional roles explicitly allowed to perform that task. In the example a coordinator can browse Rooms and start a booking; staff can start directly. Never add the primary role to `supportingRoles`. Test with one role at a time. Give the existing invitation the roles needed for the pilot.

For a task intended for the **original requester**, specify `assignee: (_, ctx) => ctx.process.startStep.providerUser.id` as well as the eligible role. A role alone offers the task to its members. The callback can return a provider-user ID or email. `alwaysNotify` forces assignment emails even after an opt-out; leave it unset unless requested. Verify `getAssignee(state, ctx)` with different people as requester and reviewer. A pending invitation has no provider user yet. The starter also grants Administrators a separate completion override. Check [personal tasks and overrides](references/public-api.md#personal-tasks-and-overrides) if completion itself is restricted. If nobody else may complete a step, scope the restriction to its exact path. After rebuilding, run `check-app.ts --personal '/exact/step/path'` to test the compiled policy, including access to unrelated starter Todo work.

**Lists.** Supply a stable string `id` in both `output` and rows. Filter and sort before slicing; `page` starts at 1. The Dashboard initially asks for 20 rows regardless of `defaultPageSize`; use more than 20 fictional rows when demonstrating pagination. Return `totalCount` before slicing. Use `sort.field`, `sort.direction` (`ASC`/`DESC`) and an ID tie-breaker. Disable unsupported sorts with `[ListSortable]: false`. Omit writes for read-only Lists. For editable Lists, every output field (even a hidden ID) must appear in the detail struct and update result so Dashboard saves can select it. The `browser` export is always the whole struct. A List takes `form: () => details.fields` and a Form takes the struct itself.

**Flows.** Route on trusted facts. Derive rates and eligibility server-side from selected IDs. Test an ineligible ID and a forged display value. Each step uses the previous returned flow as scope for typed, flat state. Give later inputs distinct keys. Conditional and else edges leave the same source. For two paths into one task, construct `shared` on the common earlier flow. Use `const joined = branch.elseNext(shared)`, `other.next(shared, { condition: { fn, text } })` and `other.elseEnd()`. Continue with `joined.next(...)`, or use `joined.end()` if the shared task is terminal. Define its outgoing edges once. Use concrete `NodeStep` for automation. When several paths join, write a test from each incoming branch through the shared task.

**Field state.** Use `summary` for a record of strings and `bindings` for task defaults. `ctx.process.startStep.providerUser.name` gives the requester. Keep server imports and protected data out of browser modules.

| Need                      | Public API                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Display prior information | `ReadOnly(TextField(...))` with a bound default. Excluded from submission.                                                                                                                                                                                                                                                                                                 |
| Preserve a locked input   | Bind its original from state and set `disabled: true` in the rule. An empty original on a required disabled field **blocks submission**. Use `S.optional` when it may be absent, or `ReadOnly` for display.                                                                                                                                                                |
| Nonblank text             | `TextFieldFrom(S.Trim.check(S.isNonEmpty()), { label })`. Plain `TextField` can accept an empty string.                                                                                                                                                                                                                                                                    |
| Calendar date             | Use `calendarDate(label)` from [dates.ts](references/dates.ts) to reject impossible days before decoding. Compare decoded dates in the Form. Format saved strings with `dateText` in later steps. See [check-dates.ts](references/check-dates.ts).                                                                                                                         |
| Dollars and cents         | Use `positivePrice(label)` from [money.ts](references/money.ts). It verifies the typed digits survive calculation, storage and display. Accept `"0.29"` and `"12.50"`; reject `"0.001"` and `"1.005"`. Calculate totals and compare thresholds in integer cents, checking for safe integer overflow. Test the server schema too.                                           |
| Positive quantities       | For whole units use `NumberFieldFrom(NumberFromString.check(S.isInt(), S.isGreaterThan(0)), { label, required: true })`. Enter `"5"` in tests.                                                                                                                                                                                                                             |
| Other positive decimals   | Use `NumberField({ label }).check(S.isFinite(), S.isGreaterThan(0))` for native numbers. Test `12.5` as a number. Use `NumberFieldFrom(NumberFromString.check(S.isFinite(), S.isGreaterThan(0)), { label })` when the encoded value is text, and test `"12.50"`.                                                                                                           |
| Yes or no                 | `BooleanField({ label, default: false })` accepts both booleans. A required confirmation needs `true`. Test both with `submissionEffectSchema`: rule preparation alone can accept `false`. `RadioField` uses option values.                                                                                                                                                |
| Conditional input         | `S.optional(...)` plus `withFormRules` returning `hidden` and `required`. For conditional text use `S.optional(TextFieldFrom(S.Trim, { label }))`. The rule handles blank input. Enforce business constraints in `Form.validate` as well. A hidden field leaves the submission. For a request to erase the **draft** too, see [reset-draft.md](references/reset-draft.md). |
| Independent lookup        | See [lookup signatures](references/public-api.md#lookup-callbacks-and-search). For opaque IDs use `LookupField({ label, mode: "server" })` with `setQuery` and `setResolver`. Reopen a draft with a choice beyond the first page and check its label. Reject stale and ineligible IDs with server `validate`.                                                              |
| Dependent lookup          | Use `dependsOn([parent]).setQuery(search, resolveSelection)`. Check the saved ID against the current parents in the resolver. Validate each submitted pair server-side and [test a reopened draft](references/public-api.md#linked-lookups-on-the-signed-in-dashboard).                                                                                                    |

## Verify

- [check.ts](references/check.ts) is a runnable test example. Check the registered instances and observable results, using the real SDK types. Use `isInvitation` from `processfocus` with `org.node.findAll().filter(isInvitation)` to find invited roles. Test `validateOrganisation`, actual graph predicates, List operations, selected labels and `submissionEffectSchema` for server validation. Check `prepareExecutableSubmission(schema, draft, originals)` for **both** cleaned `values` and `errors`. Exercise every choice through the _next_ task, including a request with no optional data. Resolve real defaults and locked originals with `step.resolveDefaults(state, ctx)` and `step.resolveOriginalValues(state, ctx)`. Repeat with `const stored = JSON.parse(JSON.stringify(decoded))` in place of `state`: transformed values such as dates can change type between tasks. Check each downstream summary and binding, including an acknowledgement.
- Run the app tests and `bun run tsc -p tsconfig.json`. Starter tsconfig: `strict`, `noEmit`, `skipLibCheck`, `module: "Preserve"`, `moduleResolution: "Bundler"`, `target: "ES2022"`, `types: ["bun"]`; include source and tests.
- Check the built app with the project's CLI and SDK:

  ```sh
  bun run pfcli skills get core
  bun run pfcli build .
  bun "$sdk/examples/authoring/references/check-app.ts"
  ```

  The checker uses the installed CLI to locate Cedar. It checks flows,
  browser exports, calendar rollover, detail columns, simple role-based
  grants, changes to starter Todo access and Git-ignored source. Compare
  the printed invitation and eligible roles with the intended access.
  Direct callbacks bypass authorisation. Test contextual permissions with
  representative identities.
- For a signed-in check on a trusted local starter with a fictional invitation, follow [local-preview.md](references/local-preview.md). On Linux, [preview.ts](references/preview.ts) starts an isolated copy and a disposable browser with a virtual passkey. Use only that session. If you cannot isolate the browser, report the checks left for a person.
- When requested, `bun run pfcli import .` locally. `bun run build` builds the Dashboard separately. Report what ran and any limits. For physical data inspection, `db/pf.db` is a Turso runtime file. Never use a plain SQLite client on it.
