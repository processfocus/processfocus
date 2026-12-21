# Public API

Use this index when a method, type or import is unclear. The examples are executable against the published package. Import application code only from package entry points.

| Entry point            | Frequent imports                                                                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processfocus`         | `Organisation`, `OrgUnit`, `Invitation`, `Role`, `Process`, `Form`, `NodeStep`, `CurrentStepJobContext`, `List`, `ListSortable`, `ListVisibleInList`, `ListUpdateValidationError`, `isInvitation`, `isForm` |
| `processfocus` types   | `StepMeta`, `FlowContext`, `ListQueryContext`, `ListQueryResult`, `InferFormSchemaType`                                                                                                                     |
| `processfocus/forms`   | `TextField`, `TextFieldFrom`, `TextArea`, `NumberField`, `NumberFieldFrom`, `NumberFromString`, `BooleanField`, `DateField`, `RadioField`, `LookupField`, `ReadOnly`, `withFormRules`, `searchLookupItems`  |
| `processfocus/testing` | `validateOrganisation`, `prepareExecutableSubmission`                                                                                                                                                       |
| `effect`               | `Effect`, `Schema as S`, `Context`, `Data`, `DateTime`, `Result`                                                                                                                                            |

To check a missing value export after a compiler error, run this in the app, substituting the name and public entry point. Type-only names do not appear at runtime.

```sh
bun -e 'import * as pf from "processfocus"; console.log("isInvitation" in pf)'
```

## Working with Form Rules and branches

1. `withFormRules(S.Struct(...), values => ({ field: { hidden, required } }))` receives decoded controllers. Treat a missing controller as unavailable. Make conditional fields optional in the Struct so hidden fields can be absent. For a draft, `prepareExecutableSubmission` takes **encoded** input, e.g. `{ seats: "21" }`. It returns rule errors and cleaned values. Switching back before submission can restore earlier input in the draft. For explicit erasure on uncheck, use the [optional checkbox renderer](reset-draft.md) and test the draft after reopening. Check the submitted `.values` for stale keys with `Object.hasOwn`. Stop if there are errors. Decode `submissionEffectSchema` on the cleaned values. This decoder checks types and `Form.validate`; by itself it can accept a missing conditional field. Enforce business requirements there too. See `requireNote` in [notices.ts](notices.ts).
2. For server-owned facts (eligibility, rates, limits), submit an ID and use server data. Validate the ID on the server even if the picker filters choices. For mutable data, capture the relevant facts in a server step before branching. Test that a submitted display value cannot affect routing.
3. One optional review and a shared automated step: [bookings.ts](bookings.ts). Two reviewers feeding one personal task: [notices.ts](notices.ts) and [notice-forms.ts](notice-forms.ts). Store each decision and reason under its own key. A branch joins with `next(shared)` or `elseNext(shared)`. Connect the downstream path or call `end()` just once. The two examples and the executable tests in [check.ts](check.ts) run against the installed release.

## Prices

For positive dollar amounts copy [money.ts](money.ts) beside your browser schemas. Use `fee: positivePrice("Hourly rate")` in the Struct. `fee` decodes from a string to a number. Use `cents(fee)` for calculation, so three units at $0.29 cost exactly 87 cents. Apply the organisation's rounding policy if it accepts fractional cents. For general decimals see `NumberFieldFrom` and `NumberFromString` in the guide.

## Dates and saved state

A Form's `validate` sees decoded `DateTime.Utc` values. The runtime persists them as UTC ISO strings and later steps can receive those strings even when TypeScript infers `DateTime.Utc`. Use the calendar date codec from [dates.ts](dates.ts). It validates the original day before the SDK can normalise it: 29 February 2027 would become 1 March. Use `dateText` for saved dates in later summaries, bindings and comparisons. A thrown binding can prevent a user from opening a task.

## Build

- `new Role(unit, "Approver", { name: "Approver" })`. An invitation takes `roles: [role]`. Grant permissions with the hierarchical `"/" + role.node.path`; display names can differ.
- `new Form(scope, "review", { name, role, form, browser, bindings, summary, validate })`: `form` is the exported Struct. `browser` is `{entrypoint: "src/forms/...", exportName: "..."}`. Omit unused callbacks. `validate(input)` returns `Effect.succeed(messageOrUndefined)`. `bindings(state, ctx)` returns `{field: {default: value}}`. `summary(state, ctx)` returns a string record.
- `type Draft = typeof struct.Encoded` and `type Values = typeof struct.Type` cover raw vs decoded values; `InferFormSchemaType<typeof struct.fields>` describes submitted fields. A `ReadOnly` field may be present on the full struct even though it is omitted from submissions. Use `step.sharedSchema` for field rules and `step.submissionEffectSchema` for server decoding.
- `const at = process.start(first)`. `at.next(a, {condition: {fn: state => ..., text: "..."}})` and `at.elseNext(b)` return new flows. Use `.end(last)` for a terminal step, `.end()` on a flow already at its terminal step and `.elseEnd()` for the fallback exit.
- `new NodeStep(flow, "issue", { name, input, output, execute })`. `input(state, ctx)` and `execute(input)` return Effects. `output: { reference: S.String }` declares merged state fields. Only `execute` performs the write. Its Effect can fail with a tagged error (`_tag: string`, `retryable?: boolean`); set `retryable: false` for permanent business rejections.
- `new List(unit, "rooms", { name, roles, startProcess, output, query, form, browser, itemQuery })`. `startProcess` takes the Process instance. List `form` is `() => details.fields`. For creation and editing see [editable.ts](editable.ts), including errors, returned values and type inference.

## Personal tasks and overrides

Assignment selects who receives the task. Permission determines who can complete it. Set the role **and** `assignee: (_, ctx) => ctx.process.startStep.providerUser.id` and check `getAssignee` with a different reviewer. The starter's generated policy limits the normal role to its own assignments. A separate permit in `cedar/custom.cedar` lets Administrators complete any task.

Use the organisation's policy on privileged access. If a request says that **nobody else may complete** a new personal task, including Administrators, scope the restriction to that task. Example for the personal result in [notices.ts](notices.ts) registered at the root:

```cedar
forbid (
  principal,
  action == PF::Action::"complete",
  resource == PF::Step::"/notices/result"
)
unless {
  context has assignedTo && principal in context.assignedTo
};
```

Use the exact slash-prefixed path from `check-app.ts`. This rule also denies completion without an assignment, so check that the assignee always resolves. Leave unrelated tasks and existing administration permissions intact. When a requirement only mentions delivery, report the existing override and confirm the policy before changing it.

Rebuild with `bun run pfcli build .` after editing Cedar. Run `check-app.ts` to list step paths. For **exclusive completion** in an app that retains the starter's unrelated Todo permissions, add `--personal` and one or more exact paths, quoted separately. For example, after applying the rule above:

```sh
sdk="$(dirname "$(bun -p 'require.resolve("processfocus/AGENTS.md")')")"
bun "$sdk/examples/authoring/references/check-app.ts" --personal '/notices/result'
```

This check uses the compiled policies. It requires the owner role to be able to complete its own assignment, including when the user also has Administrator access. It tries someone else's assignment and an absent assignment with each role, the combined roles and the invitation role sets. It checks that the existing `operations/todo` steps still allow their original roles and the Administrator override. A global change to the starter permit can break Todo even if the personal step works. Scope the new restriction to the intended step.

The checker uses fictional provider users. Separately verify that `getAssignee` returns the requester's ID with different people as author and reviewer. Use real application fixtures for contextual policies, delegations, groups or customised Todo permissions. A policy evaluation error is inconclusive. The ordinary checker reports overrides for review; leave them intact unless the requirements call for exclusive completion.

## Lookup callbacks and search

Use the typed accessor `const field = request.lookups.roomId` on the **Form**. Keep the catalogue and callbacks on the server. For an independent lookup with stored IDs, copy the pair from [room-forms.ts](room-forms.ts) and [bookings.ts](bookings.ts):

```ts
// Browser Struct
roomId: LookupField({ label: "Room", mode: "server" })

// Server Form
const field = request.lookups.roomId
field.setQuery(({ filter }, limit) => Effect.succeed(searchLookupItems(options, filter, limit)))
field.setResolver(id => Effect.succeed(options.find(o => o.value === id) ?? null))
```

`setQuery` returns `void`; call `setResolver` separately. Both callbacks must use the same eligible rows. Validate the submitted ID on the server too.

**Restoring a draft.** Register `setResolver` for exact IDs. Reopen a draft with a selected item outside the first page and check its label. For [dependent lookups](#linked-lookups-on-the-signed-in-dashboard), the resolver also needs the parent values.

- `searchLookupItems` comes from `processfocus/forms`. Pass the full eligible array of `{ value: string, label: string }`. The helper searches labels, ignores case and accents, ranks matches and then limits. An empty query returns the initial choices. Search for a label beyond the initial page. Searching for an opaque ID alone should give no results unless it also occurs in a label.
- `field.dependsOn([parent]).setQuery(({ filter, parentKey }, limit) => ...)` receives the parent value under its real field key. Register each child once. Query the registered Form with two different parents and try changing the parent on a saved draft. Validate each submitted combination independently of suggestion filtering.

## Linked lookups on the signed-in Dashboard

Use [linked.ts](linked.ts) and [linked-forms.ts](linked-forms.ts). Give every child its own `child.dependsOn([parent]).setQuery(({ filter, model }, limit) => ...)` on the Form. `model` here is the parent's field key. The browser disables children without a parent and clears them when it changes. Return an empty array for unknown parents. Filter for eligibility and text before limiting the result. In `validate`, check each submitted child against the submitted parent even if each ID exists on its own.

**Reopening a draft.** Pass a second callback to `child.dependsOn([parent]).setQuery(search, resolveSelection)`. It receives the saved value and the current parent values. Return the matching eligible item or `null`. The signed-in Dashboard uses this callback for default, local and server lookups. Independent `setResolver` callbacks cannot check parents. Keep the stored ID separate from the display label.

**Check the actual Form.** `await run(order.executeLookup("cartridge", filter, 20, { model: "lw" }))` passes the current parent as argument four. With bindings use `order.executeLookupWithState("cartridge", filter, 20, state, ctx, undefined, { model: "lw" })`. Choose a result outside the first 20. Close and reopen the draft; check the visible label, change the parent, and submit the old pair directly to the server decoder. For independent lookups still use `setResolver` and test it by ID.

## Test

Return the actual instances from your factory. In tests, import the registered model. The [test helpers](flow-test.ts) give you `run`, `actor`, `accepts` and `next`. Copy them into `tests/` if you use them. Keep the application independent of the example directory.

- `validateOrganisation(org)` returns an array of issues. `org.processes()`, `org.lists()`, `org.node.findAll().filter(isInvitation)` expose the model. Use `list.startProcess?.path` and `list.startProcess?.startStepPath` with a leading slash. Graph nodes use `step.node.path` without that slash. Compare terminal targets with `Process.END_NODE`. Use `p.props.name` for a Process display name, `list.name` for a List, `list.normalizedPath()` for its slash-prefixed path, and `form.props.role` plus `form.supportingRoles` for task roles. `check-app.ts` prints these paths and the actual `invite.roles` for each invitation without printing email addresses.
- `await run(list.executeQuery({page: 1, limit: 5, filter: "hall", sort: {field: "title", direction: "ASC"}}))` gives `{items, totalCount}`. `filter` and `sort` are optional. Use `executeItemQuery(id)` for details; missing records return `null`. `executeCreate(input)` yields a string ID. `executeUpdate(id, changes)` yields a detail record or `null`. Run `Effect.flip` for expected typed failures.
- `prepareExecutableSubmission(struct, draft, originals)` is synchronous. Check `.errors` and `.values`. Test decoding with `await accepts(step.submissionEffectSchema, values)`. Use `S.decodeUnknownSync(struct)(values)` for known browser input and build the next state from decoded values.
- `ctx.process` needs `executionId`, `startedAt`, `startStep`; `ctx.step` maps prior step IDs to `StepMeta`. Prefer lowercase, hyphenated IDs: `check-cost` becomes `ctx.step.checkCost`. A single word like `checkCost` becomes `checkcost`. Use `actor` for the steps required by the inferred `FlowContext`. With `elseNext`, the output is added to the state but the target does not add a typed entry to `ctx.step`. At a join, use values available on every incoming path. `await run(step.resolveOriginalValues(state, ctx))`, `resolveDefaults(state, ctx)`, `getSummary(state, ctx)` and `getAssignee(state, ctx)` exercise real bindings. A plain `FlowContext` works for `getSummary`. For a summary that calls `ctx.providerUserDisplay.display(id)`, pass a `providerUserDisplay` resolver returning an `Effect` of the display string.
- Static lookup: `await run(step.executeLookup("roomId", filter, limit))` yields `{value, label}[]`; `await run(step.resolveLookupSelection("roomId", id))` yields an item or `null`. For state-bound fields use `executeLookupWithState(field, filter, limit, state, ctx)` and `resolveLookupSelection(field, id, step.getFieldsWithState(state, ctx))`.
- Use `await run(step.execute(await run(step.input(state, ctx))))` for a service-free `NodeStep`. Exercise replay and then feed its output into the downstream Form.
