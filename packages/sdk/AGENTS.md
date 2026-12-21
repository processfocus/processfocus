# Process Focus authoring

Use these examples with the installed version of `processfocus`. In an existing
organisation, add the process to the model exported from `src/org.ts`. When
copying examples into your source, match your project's `effect` dependency to
the version in the `package.json` beside this guide so the schemas share
the same types.

## Work on an existing application

Read `src/org.ts`, `src/index.ts` and `package.json`. Use the
[authoring guide](./examples/authoring/README.md) for Lists, Form Rules,
lookups, approvals, automated steps, storage and access checks. Start with
the closest working example and adapt it under `src/`. Register the model
in `src/org.ts` and typecheck it against the installed public API.

Run the in-memory examples from the application root:

```sh
sdk="$(dirname "$(bun -p 'require.resolve("processfocus/AGENTS.md")')")"
bun "$sdk/examples/authoring/references/check.ts"
```

Test the registered model, including both sides of every decision, saved
values and the roles allowed to complete each step. Follow the
[verification steps](./examples/authoring/README.md#verify) for the built app.

## Define an organisation and process

Use `Organisation` for the root model, `OrgUnit` to group work, and `Role` to
assign who can complete a step. Use `Process` to define the workflow, `Form` for
a human step, and `SystemStep` for automated work. Import these from
`processfocus`. Start the flow with `process.start(step)` and terminate each path
with `.end()`. When adding steps, use the `FlowPath` returned by the previous
transition so downstream steps can read the accumulated state.

[Define a delivery request process](./examples/delivery-process.ts).

## Add a Form Rule

Define fields with Effect's `Schema` and field constructors from
`processfocus/forms`. Export the browser-safe schema from its own module and
point the `Form` step's `browser.entrypoint` and `browser.exportName` at it.
Use schema validation for constraints on values and `withFormRules` for field
state that depends on current input, such as conditional visibility or
requiredness. Treat missing or invalid controlling values as unavailable. Keep
protected lookups and contextual defaults in the step's server bindings.

[Make a delivery address required only for delivery](./examples/delivery-form.ts).

## Verify the model and rule

Use `validateOrganisation` from `processfocus/testing` to check process flow
structure. Use `prepareExecutableSubmission` from the same entry point to check
what a Form Rule does to encoded input: inspect the submitted values and
rule errors. Pass `{}` as the original values for a new submission with no
defaults, or supply the encoded original values when testing disabled fields.
Use Effect Schema separately to check decoding and value-level constraints.

[Verify the delivery request](./examples/verify-delivery.ts). To run the worked
example from an organisation root:

```sh
bun "$(dirname "$(bun -p 'require.resolve("processfocus/AGENTS.md")')")/examples/verify-delivery.ts"
```
