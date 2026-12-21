// Register with addCartridges(operations, employee). Adapt the browser path
// if you put the modules in subdirectories. Keep the catalogue server-side.
import { Effect } from "effect"
import { Form, type OrgUnit, Process, type Role } from "processfocus"
import { searchLookupItems } from "processfocus/forms"
import { cartridgeRequest } from "./linked-forms"

const models = [
  { value: "lw", label: "Linewriter" },
  { value: "pp", label: "Paperpress" },
]

// These published product codes are unique, stable and safe to display.
// Internal database IDs can be looked up after validating the combination.
const products = models.flatMap(({ value }) =>
  Array.from({ length: 24 }, (_, i) => {
    const code = `${value.toUpperCase()} Ink ${String(i + 1).padStart(2, "0")}`
    return { model: value, code }
  }),
)

export function addCartridges(unit: OrgUnit, staff: Role) {
  const process = new Process(unit, "ink", {
    name: "Request ink",
    purpose: "Choose supplies for an office printer",
  })
  const order = new Form(process, "order", {
    name: "Select a cartridge",
    role: staff,
    form: cartridgeRequest,
    browser: {
      entrypoint: "src/linked-forms.ts",
      exportName: "cartridgeRequest",
    },
    // Picker dependencies reset the UI. Direct submissions need the same check.
    validate: ({ model, cartridge }) =>
      Effect.succeed(
        products.some((p) => p.model === model && p.code === cartridge)
          ? undefined
          : "Select a cartridge for this printer",
      ),
  })
  const { model, cartridge } = order.lookups
  model.setQuery(({ filter }, limit) =>
    Effect.succeed(searchLookupItems(models, filter, limit)),
  )
  model.setResolver((id) =>
    Effect.succeed(models.find((item) => item.value === id) ?? null),
  )

  // The callback key is the parent's field name. Register each dependent
  // lookup separately. Apply eligibility and search before the limit.
  const eligible = (model: string) =>
    products
      .filter((p) => p.model === model)
      .map((p) => ({ value: p.code, label: p.code }))
  cartridge.dependsOn([model]).setQuery(
    ({ filter, model }, limit) =>
      Effect.succeed(searchLookupItems(eligible(model), filter, limit)),
    (value, { model }) =>
      Effect.succeed(
        eligible(model).find((item) => item.value === value) ?? null,
      ),
  )
  process.start(order).end()
  return { process, order }
}
