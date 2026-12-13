import { Schema as ES, Effect } from "effect"
import { List, type Organisation, type Role } from "@pf/process"
import { DemoOperations } from "../schema"

export function registerProcessCatalogBrowsing(
  org: Organisation,
  employee: Role,
): void {
  new List(org, "process-catalog-browsing", {
    name: "Process Catalog Browsing",
    purpose: "Browse imported process metadata without edits",
    roles: [employee],
    output: {
      id: ES.String.annotate({ title: "ID" }),
      name: ES.String.annotate({ title: "Name" }),
      path: ES.String.annotate({ title: "Path" }),
    },
    query: (ctx) =>
      Effect.gen(function* () {
        const ops = yield* DemoOperations
        return yield* ops.queryProcessCatalog(ctx)
      }).pipe(Effect.orDie),
  })
}
