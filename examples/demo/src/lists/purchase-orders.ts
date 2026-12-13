import { Schema as ES, Effect } from "effect"
import { List, type Organisation, type Process, type Role } from "@pf/process"
import { purchaseOrdersForm } from "../forms/org-forms"
import { DemoOperations } from "../schema"

export function registerPurchaseOrders(
  org: Organisation,
  employee: Role,
  purchaseRequest: Process,
): void {
  new List(org, "purchase-orders", {
    name: "Purchase Orders",
    purpose: "View all purchase orders",
    roles: [employee],
    startProcess: purchaseRequest,
    output: {
      id: ES.String.annotate({ title: "ID" }),
      item: ES.String.annotate({ title: "Item" }),
      price: ES.Number.annotate({ title: "Price" }),
    },
    query: (ctx) =>
      Effect.gen(function* () {
        const ops = yield* DemoOperations
        return yield* ops.queryPurchaseOrders(ctx)
      }).pipe(Effect.orDie),
    form: () => purchaseOrdersForm.fields,
    browser: {
      entrypoint: "src/forms/org-forms.ts",
      exportName: "purchaseOrdersForm",
    },
    itemQuery: (id) =>
      Effect.gen(function* () {
        const ops = yield* DemoOperations
        return yield* ops.queryPurchaseOrderById(id)
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            yield* Effect.logError("Item query failed", { error })
            return null
          }),
        ),
      ),
    update: (id, input) =>
      Effect.gen(function* () {
        const ops = yield* DemoOperations
        return yield* ops.updatePurchaseOrder(id, {
          item: input.item,
          price: input.price,
        })
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            yield* Effect.logError("Update failed", { error })
            return null
          }),
        ),
      ),
  })
}
