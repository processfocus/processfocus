import { Effect, Schema as S } from "effect"
import {
  Form,
  List,
  ListSortable,
  ListVisibleInList,
  NodeStep,
  type OrgUnit,
  Process,
  type Role,
} from "processfocus"
import { searchLookupItems } from "processfocus/forms"
import { receipt, reservation, review, roomDetails } from "./room-forms"

const rooms = [
  { id: "1", code: "M", title: "Marigold", open: true },
  { id: "2", code: "L", title: "Lilac", open: false },
  // Put Jasmine beyond the first 20 suggestions so the draft test needs
  // the resolver. These IDs stay independent of the display text.
  ...Array.from({ length: 20 }, (_, i) => ({
    id: `studio-${i + 1}`,
    code: `S${i + 1}`,
    title: `Studio ${i + 1}`,
    open: true,
  })),
  { id: "3", code: "J", title: "Jasmine", open: true },
]
const options = rooms
  .filter((r) => r.open)
  .map((r) => ({ value: r.id, label: r.title }))
const option = (id: string) => options.find((o) => o.value === id)
const entrypoint = "src/room-forms.ts"

export function addBookings(unit: OrgUnit, staff: Role, coordinator: Role) {
  const booking = new Process(unit, "booking", {
    name: "Book a room",
    purpose: "Arrange a meeting room",
  })
  const request = new Form(booking, "request", {
    name: "Request a room",
    role: staff,
    supportingRoles: [coordinator],
    form: reservation,
    browser: { entrypoint, exportName: "reservation" },
    validate: ({ roomId, seats, layout }) => {
      if (!option(roomId)) return Effect.succeed("Room unavailable")
      if (seats > 20 && !layout)
        return Effect.succeed("Enter setup instructions")
      return Effect.succeed(undefined)
    },
  })
  request.lookups.roomId.setQuery(({ filter }, limit) =>
    Effect.succeed(searchLookupItems(options, filter, limit)),
  )
  request.lookups.roomId.setResolver((id) => Effect.succeed(option(id) ?? null))

  const requested = booking.start(request)
  const check = new Form(requested, "review", {
    name: "Review",
    role: coordinator,
    form: review,
    browser: { entrypoint, exportName: "review" },
    summary: (s) => ({
      Room: option(s.roomId)?.label ?? s.roomId,
      Seats: String(s.seats),
    }),
    bindings: (s) => ({
      requestedRoom: { default: option(s.roomId)?.label ?? s.roomId },
      setupInstructions: { default: s.layout ?? "Standard" },
    }),
  })
  // Both paths reach this same step. Type it from their common state.
  const issue = new NodeStep(requested, "issue", {
    name: "Issue reference",
    input: (s, ctx) =>
      Effect.succeed({ room: s.roomId, operation: ctx.process.executionId }),
    output: { reference: S.String },
    execute: ({ room, operation }) =>
      Effect.succeed({ reference: `${room}-${operation}` }),
  })
  const reviewed = requested.next(check, {
    condition: { fn: (s) => s.seats > 20, text: "Large group" },
  })
  const issued = requested.elseNext(issue, { text: "Standard booking" })
  reviewed.next(issue, {
    condition: { fn: (s) => s.choice === "ok", text: "Accepted" },
  })
  reviewed.elseEnd()
  // Define all outgoing edges of the shared step just once.
  const collect = new Form(issued, "collect", {
    name: "Collect reference",
    role: staff,
    form: receipt,
    supportingRoles: [coordinator],
    assignee: (_, ctx) => ctx.process.startStep.providerUser.id,
    browser: { entrypoint, exportName: "receipt" },
    bindings: (s) => ({ referenceText: { default: s.reference } }),
  })
  issued.end(collect)

  const list = new List(unit, "rooms", {
    name: "Rooms",
    roles: [coordinator],
    startProcess: booking,
    output: {
      id: S.String.annotate({ [ListVisibleInList]: false }),
      title: S.String.annotate({ title: "Room", [ListSortable]: false }),
    },
    query: ({ filter, page, limit }) =>
      Effect.sync(() => {
        const needle = filter?.trim().toLowerCase() ?? ""
        const found = rooms.filter((r) =>
          r.title.toLowerCase().includes(needle),
        )
        const offset = (page - 1) * limit
        return {
          items: found.slice(offset, offset + limit),
          totalCount: found.length,
        }
      }),
    form: () => roomDetails.fields,
    browser: { entrypoint, exportName: "roomDetails" },
    itemQuery: (id) =>
      Effect.sync(() => rooms.find((r) => r.id === id) ?? null),
  })
  return { booking, request, check, issue, collect, list }
}
