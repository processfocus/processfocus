# Clearing text from a draft in 0.4.0

A Form Rule that hides a field removes its value **from the submission**. That is enough when the request concerns the record, a downstream task or routing. Test `prepareExecutableSubmission(...).values` and the resulting task. The Dashboard keeps the unsent draft, so a person can switch back and recover their earlier text.

If the user explicitly wants the text **blank when they switch back**, test that interaction as well. Use this optional example for a checkbox controlling one text field. Its renderer clears the text on an intentional uncheck. Keep the rule and server validation. A browser action cannot establish deletion from backups, older revisions or other open tabs.

## Example: bring a guest

In a disposable app using the pinned 0.4.0 starter and aligned Effect, add direct dependencies for the optional plugin:

```sh
bun add --exact constructs@10.8.1 react@19.3.1
bun add -d --exact @types/react@19.3.4
```

Add `"jsx": "react-jsx"` under `compilerOptions` in the strict `tsconfig.json`. Include `src/**/*.tsx`. Keep the renderer out of the server module and the server imports out of the browser.

### `src/guest-form.ts`

```ts
import { Schema as S } from "effect"
import { BooleanField, FormComponentPluginType, TextFieldFrom, withFormRules } from "processfocus/forms"

export const toggle = "guest-toggle"
export const guestForm = withFormRules(S.Struct({
  meeting: TextFieldFrom(S.Trim.check(S.isNonEmpty()), { label: "Meeting" }),
  bringGuest: BooleanField({ label: "Bring a guest", default: false })
    .annotate({ [FormComponentPluginType]: { module: toggle, type: toggle } }),
  guestName: S.optional(TextFieldFrom(S.Trim, { label: "Guest name" })),
}), v => ({
  guestName: { hidden: !v.bringGuest, required: v.bringGuest === true },
}))
```

### `src/guest-toggle.tsx`

Use the host's `AppField` for both controls. The text field keeps its normal renderer. The checkbox updates the same draft the Dashboard will save. The hint explains the consequence before anyone loses text.

```tsx
import { useId } from "react"
import type { FrontendPluginField, FrontendPluginForm, OrganisationFrontendPlugin } from "processfocus/plugin"
import { toggle } from "./guest-form"

function GuestToggle({ form, field }: { form: FrontendPluginForm; field: FrontendPluginField }) {
  const id = useId()
  return <form.AppField name={field.field}>{box =>
    <form.AppField name="guestName">{guest =>
      <div hidden={field.hidden}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <input type="checkbox" id={id} name={field.field}
            disabled={field.disabled || field.readonly} checked={box.state.value === true}
            aria-describedby={id + "-hint"} onBlur={box.handleBlur}
            onChange={event => {
              const checked = event.currentTarget.checked
              if (!checked) guest.handleChange("")
              box.handleChange(checked)
            }} />
          <label htmlFor={id} style={{ display: "grid", alignItems: "center", minHeight: "3rem" }}>
            {field.label}
          </label>
        </div>
        <small id={id + "-hint"}>Unchecking removes the guest name from this draft.</small>
      </div>
    }</form.AppField>
  }</form.AppField>
}

export const shouldActivate = () => true
export const plugin: OrganisationFrontendPlugin = {
  id: toggle,
  activate(host) {
    host.formRenderers.register({
      type: toggle,
      renderer: (form, field) => <GuestToggle form={form} field={field} />,
    })
  },
}
```

### `src/guests.ts`

```ts
import { Construct } from "constructs"
import { Effect } from "effect"
import { Form, Process, type OrgUnit, type Role } from "processfocus"
import type {
  OrganisationBrowserPluginArtifactProvider, OrganisationBrowserPluginBuildInput,
  OrganisationFrontendPluginManifestProvider,
} from "processfocus/plugin"
import { guestForm, toggle } from "./guest-form"

export class GuestRenderer extends Construct
  implements OrganisationFrontendPluginManifestProvider, OrganisationBrowserPluginArtifactProvider {
  readonly isFrontendClientPluginManifestProvider = true
  readonly isBrowserPluginArtifactProvider = true
  readonly frontendManifestPluginCategory = "formComponents"
  buildFrontendClientPluginManifest() {
    return { module: toggle, type: toggle, config: {} }
  }
  buildBrowserPluginArtifact(): OrganisationBrowserPluginBuildInput {
    return {
      identity: toggle, category: "formComponents", hostInterfaceVersion: 1,
      entrypoint: "./src/guest-toggle.tsx",
    }
  }
}

export function addGuestPass(unit: OrgUnit, employee: Role) {
  const pass = new Process(unit, "guest-pass", { name: "Guest pass", purpose: "Register attendance" })
  const register = new Form(pass, "register", {
    name: "Register attendance", role: employee, form: guestForm,
    browser: { entrypoint: "src/guest-form.ts", exportName: "guestForm" },
    validate: ({ bringGuest, guestName }) => Effect.succeed(
      bringGuest && !guestName ? "Enter the guest name"
        : !bringGuest && guestName ? "Remove the guest name" : undefined,
    ),
  })
  pass.start(register).end()
  return register
}
```

### `src/org.ts`

Add the import and register these instances after the roles and unit exist:

```ts
import { GuestRenderer, addGuestPass } from "./guests"

new GuestRenderer(org, "guest-renderer")
export const guestPass = addGuestPass(operations, employee)
```

## Verify the actual draft

Run strict TypeScript and the CLI build, then `check-app.ts`. In an [isolated preview](local-preview.md) start Guest pass, enter the meeting, select **Bring a guest** and enter a guest name. Uncheck, close and reopen the draft. Select the checkbox again. The name must be blank. Try submitting with an empty name; it must block. Enter a new name and complete the request.

Adapt the **field name**, renderer identity and event to the real requirement. Keep a unique renderer identity and use it in all three modules. For numeric input, clearing on every keystroke can destroy text while someone changes `21` to `22`. Decide when an edit is committed and test intermediate input, switching back and reopening the draft.
