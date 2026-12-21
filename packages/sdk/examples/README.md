# SDK authoring examples

For runnable Lists, Form Rules, lookups, approvals and storage examples,
see the [application authoring guide](./authoring/README.md).

The source-available Process Focus authoring package for organisations,
processes, forms, authentication configuration, business calendars, frontend
manifests, and plugin declarations.

```ts
import { Organisation, Process } from "processfocus"
import { TextField } from "processfocus/forms"
```

Use `processfocus/testing` for deterministic model and Form Rule validation.
Runtime, persistence, deployment, and cloud policy are intentionally not part
of this package.

## Classify submitted Form values

Set `requireDataClassification: true` on `new Organisation({ name: "Shop", requireDataClassification: true })`
to require Form, System Step and custom table coverage during the build. Import `DataClass` and `Sensitivity`
from `processfocus/forms` or `processfocus/classification`.

```ts
import { DataClass, EmailField, Sensitivity, TextField } from "processfocus/forms"

const fields = {
  order: TextField({ classification: DataClass.BusinessReference }),
  privateAddress: EmailField(), // Email, Personal
  sharedMailbox: EmailField({ sensitivity: Sensitivity.Internal }),
}
```

| Data class                      | Default sensitivity | Other permitted sensitivities |
| ------------------------------- | ------------------- | ----------------------------- |
| BusinessReference               | Internal            | Personal, Confidential        |
| Email                           | Personal            | Internal, Confidential        |
| PersonName, FirstName, LastName | Personal            | Confidential                  |
| RecordId                        | Internal            | Personal, Confidential        |
| FreeText                        | Personal            | Confidential                  |

The build checks submitted fields, including hidden and permission-controlled
fields. A classified field may be optional or nullable, but it must have one
value type after excluding `null` and `undefined`. For example, `string | number`
is ambiguous. The resulting partial policy alone cannot authorise a download.

## Classify System Step outputs

Apply `classifiedAs` to each value schema, including leaves inside structs and
arrays. A deferred step can save a partial result under its declared output
keys at the root of Process state, even for a repeated step. Writing an
undeclared key makes the execution unsafe to export and blocks the masked
download. The download omits plugin tracking under `_internal`.

```ts
import { Schema } from "effect"
import { classifiedAs, DataClass, Sensitivity } from "processfocus/classification"

const output = {
  invoiceNumber: Schema.String.pipe(classifiedAs(DataClass.BusinessReference)),
  customerName: Schema.String.pipe(classifiedAs(DataClass.PersonName)),
  notes: Schema.String.pipe(classifiedAs(DataClass.FreeText, Sensitivity.Confidential)),
}
```

For a repeated System Step, also set `forEach.itemSchema` to the schema of
**one input** returned by `forEach.items`, for example
`Schema.Struct({ sku: Schema.String.pipe(classifiedAs(DataClass.ProductCode)) })`.
Each Todo stores its own input. Completed outputs appear in completion order
under the step key.

## Custom SQLite tables

With `requireDataClassification: true`, register a companion for every table in the
organisation migrations. Use Drizzle property keys, including audit fields:

```ts
import { classifyTable, DataClass, excludeTable } from "processfocus/classification"

const orderClassification = classifyTable(order, {
  id: DataClass.RecordId,
  customerEmail: DataClass.Email,
  createdBy: DataClass.RecordId,
})

const org = new Organisation({
  name: "Shop",
  requireDataClassification: true,
  tableClassifications: [orderClassification, excludeTable(outbox)],
})
```

`excludeTable` keeps the definition and selects no rows. The build replays
the organisation's SQLite migrations in memory and checks physical names,
types and nullability. A Form classification does not cover a table write.
Text columns may specify a length. `RecordId` accepts text or integer identifiers.
For audit timestamps, use `DataClass.CreatedAt` and `DataClass.UpdatedAt` with
Drizzle integer timestamps or the SQLite `REAL` mapping for Effect `DateTime.Utc`.
Use `DataClass.SoftDelete` for boolean deletion markers. Masked downloads
redact audit timestamps but keep deletion markers so deleted rows stay deleted.

Every foreign key on a retained custom table must reference another retained
custom table or the table itself. Excluding the parent blocks the download
even if the child table is empty or all its references are null. For example,
if you exclude orders, also exclude the lines that reference them.
Use matching strategies and mapping domains on both sides of each foreign key.
If a masked reference points to a different parent, the download fails.

Rebuild and redeploy older custom-table manifests with the updated pfcli to
include the table and index definitions required for masked downloads.

## Organisation classes and masking rules

Use `defineDataClass` from `processfocus/classification` in a shared Form module.
Declare each namespaced ID once and import the same declaration in the Form
and policy. Two declarations with the same ID are rejected even if their
properties match. The class inherits its standard parent's sensitivity unless
refined. For example:

```ts
import { DataClass, defineDataClass } from "processfocus/classification"

export const studentNumber = defineDataClass({
  id: "school.student-number",
  extends: DataClass.PersonalIdentifier, // Personal
})
```

Use `TextField({ classification: studentNumber })` in the Form. Supply the
policy separately on the organisation to enable Form coverage checks:

```ts
import { Organisation } from "processfocus"
import { Mask, defineMaskingPolicy, mask } from "processfocus/classification"
import { studentNumber } from "./school-form.js"

const maskingPolicy = defineMaskingPolicy([
  mask(studentNumber, Mask.identifier({
    domain: "school.students",
    prefix: "STU-",
    length: 8,
  })),
])
export const org = new Organisation({ name: "School", maskingPolicy })
```

Supplying `maskingPolicy` requires classifications and generates masking policies even if you also set
`requireDataClassification: false`. To disable these checks, omit both options.

A class rule takes precedence over a parent rule, then the platform default.
Use the same mapping domain and format for substitutions that must agree.
An inherited rule cannot weaken a class or field's sensitivity. For example,
a parent `Category` rule using `Mask.keep()` fails the build for a Personal
subclass unless the subclass supplies a compatible rule.

`Category` defaults to Internal. Only Internal categories can use an authored `Mask.keep()` rule.
`HealthInformation` defaults to Sensitive. Sensitive and Confidential text
requires redaction or, for nullable fields, `Mask.null()`. Numbers cannot be
redacted. A numeric category above Internal must be nullable and use
`Mask.null()`.

## Process Triggers

Register a named event source with the `FlowPath` returned by `Process.start`.
For example, given an Organisation `org`, a process `requests` and its `submit`
Form with a `title` field:

```ts
import { ProcessTrigger } from "processfocus"

const start = requests.start(submit)
export const support = new ProcessTrigger(org, {
  type: "inbox",
  name: "support",
  start,
  resolve: ({ eventReference, source }) => retrieveAndMap(eventReference, source),
})
start.end()
```

Use the sole starting Form or System Step of a process in this Organisation.
For a Form, supply encoded submission values, such as `"25"` for a field
using `NumberFromString`. The start command decodes them into process state.
For a System Step, map the event to the initial state consumed by its `input`
function, before the Step produces its output.
Names are case-sensitive and unique within a type. Both parts start with a
letter or digit and may contain ASCII letters, digits, `.`, `_` and `-`.
Keep them stable: changing either creates a different Cedar identity.

After verifying the source, the webhook adapter calls
`WebhookCallbackHost.acceptTriggerEvent(support, { eventReference, source })`
and acknowledges only on success. Use the provider event ID (for Resend,
the email ID) as a non-blank reference of at most 1024 UTF-16 code units.
Keep only short references and display metadata in `source`.

The worker calls your `resolve` function with the original references. Return
an Effect that produces the mapped input, or `null` to filter the event.
Fail with `"transient"` for bounded retries, or `"mapping"` or `"unavailable"`
for operator intervention. Operators with execution view and restart access
can retry a failed attempt with the current mapping and policy. Only mapped input reaches
the process. The runtime checks the live registration, authorizes the start
and applies normal submission and activation checks. The execution records
the trigger ID and event reference in its audit attribution. Metrics count
the start as automated.

For this example the Organisation generates a Cedar `complete` permit for
`PF::Trigger::"inbox:support"` on the exact starting `PF::Step`, only when
`resource.startsProcess` is true and `context` has no `todoId`. It grants no
access to existing Todos. To block starts, add a custom policy:

```cedar
forbid (
  principal == PF::Trigger::"inbox:support",
  action == PF::Action::"complete",
  resource
);
```

Reloading the local Organisation or rebuilding the hosted bundle replaces
the generated permits. Removing a registration removes its grant.

### Scheduled starts

Set `cron` on a Process with one starting System Step. For example,
`cron: { type: "daily", at: { hour: 8, minute: 0 } }` registers a daily
start. Process Focus reserves the trigger type `cron` and derives the name
with `encodeURIComponent` on the full process path. For `/operations/sync`,
the principal is `PF::Trigger::"cron:%2Foperations%2Fsync"`. It receives
the same start-only permit as the trigger above.

Manual GraphQL starts run as the caller and require their own `complete`
permission on the starting Step. Before upgrading, migrate any cron field
permits and forbids to Step policies and rebuild the organisation. See
[scheduled start policies](https://processfocus.com/docs/reference/authorisation/cedar-policies/#scheduled-starts).
