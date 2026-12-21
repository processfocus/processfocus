// Server-side example. Put the schemas in the browser-safe room-forms module.
// Construct getStore lazily per runtime worker; see writes.md.
import { Data, Effect, Schema as S } from "effect"
import {
  List,
  ListSortable,
  ListUpdateValidationError,
  ListVisibleInList,
  type OrgUnit,
  type Process,
  type Role,
} from "processfocus"
import { directoryEdit, directoryEntry } from "./room-forms"
import type { openRooms } from "./rooms-store"

// The SDK expects this tag but does not export the create error constructor.
class CreateError extends Data.TaggedError("ListCreateError")<{
  readonly field: string
  readonly message: string
}> {}

export function addDirectory(
  unit: OrgUnit,
  editor: Role,
  getStore: () => ReturnType<typeof openRooms>,
  start?: Process,
) {
  const entrypoint = "src/room-forms.ts"
  return new List(unit, "directory", {
    name: "Room directory",
    roles: [editor],
    ...(start ? { startProcess: start } : {}),
    output: {
      id: S.String.annotate({ [ListVisibleInList]: false }),
      code: S.String.annotate({ title: "Code", [ListSortable]: false }),
      title: S.String.annotate({ title: "Room", [ListSortable]: false }),
    },
    query: ({ filter, page, limit }) =>
      Effect.sync(() => getStore().page(filter ?? "", page, limit)),
    form: () => directoryEdit.fields,
    browser: { entrypoint, exportName: "directoryEdit" },
    itemQuery: (id) => Effect.sync(() => getStore().find(id)),
    // Only the title is editable. Keep every output column in the returned row.
    update: (id, { title }) => {
      const value = title?.trim()
      return value
        ? Effect.sync(() => getStore().rename(id, value))
        : Effect.fail(
            new ListUpdateValidationError({
              field: "title",
              message: "Enter a title",
            }),
          )
    },
    create: {
      form: () => directoryEntry.fields,
      browser: { entrypoint, exportName: "directoryEntry" },
      submit: (input) =>
        Effect.suspend(() => {
          const result = getStore().add(input)
          return result.ok
            ? Effect.succeed(result.id)
            : Effect.fail(
                new CreateError({
                  field: result.field,
                  message: result.message,
                }),
              )
        }),
    },
  })
}
