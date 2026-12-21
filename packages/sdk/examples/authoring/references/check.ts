// Run with Bun. This standalone example creates a throwaway organisation in memory.
import assert from "node:assert/strict"
import { Effect, Schema as S } from "effect"
import { Organisation, Process, Role } from "processfocus"
import {
  prepareExecutableSubmission as prepare,
  validateOrganisation,
} from "processfocus/testing"
import { addBookings } from "./bookings"
import { accepts, actor, next, run } from "./flow-test"
import { addCartridges } from "./linked"
import { cents, positivePrice } from "./money"
import { addNotices } from "./notices"
import { reservation, review } from "./room-forms"

// A browser sends strings. Exercise both the field and its integer units.
const rate = positivePrice("Hourly rate")
const readPrice = S.decodeUnknownSync(rate)
assert.equal(cents(readPrice("0.29")) * 3, 87)
assert.equal(cents(readPrice("12.50")), 1250)
assert.equal(cents(readPrice(".01")), 1)
for (const raw of [
  "0",
  "-1",
  "0.001",
  "1.005",
  "2e2",
  "NaN",
  "70368744177664.01",
  "90071992547410.00",
  // These values survive conversion to integer cents but change on display or in JSON.
  "70368744177664.12",
  "90071992547409.91",
]) {
  assert.equal(await accepts(rate, raw), false, `Unexpected price: ${raw}`)
}

const org = new Organisation({ name: "Studio" })
const staff = new Role(org, "Staff", { name: "Staff" })
const admin = new Role(org, "Coordinator", { name: "Coordinator" })
const { booking, list, request, check, issue, collect } = addBookings(
  org,
  staff,
  admin,
)
assert.deepEqual(validateOrganisation(org), [])
assert.deepEqual(list.roles, [admin])
assert.equal(request.props.role, staff)
assert(request.supportingRoles?.includes(admin))
assert.equal(list.startProcess?.startStepPath, `/${request.node.path}`)
const page = await Effect.runPromise(list.executeQuery({ page: 2, limit: 1 }))
assert.equal(page.totalCount, 23)
assert.equal(page.items[0]?.id, "2")
assert.equal((await Effect.runPromise(list.executeItemQuery("2")))?.code, "L")

const firstPage = await run(request.executeLookup("roomId", "", 20))
assert.equal(firstPage.length, 20)
assert(!firstPage.some((o) => o.value === "2" || o.value === "3"))
// A deep result must be searchable, selectable and restorable by ID. For
// the final display check, close and reopen the draft in the Dashboard.
const jasmine = await run(request.executeLookup("roomId", "jasMINE", 1))
assert.deepEqual(jasmine, [{ value: "3", label: "Jasmine" }])
assert.deepEqual(
  await run(request.resolveLookupSelection("roomId", "3")),
  jasmine[0],
)
assert.deepEqual(await run(request.executeLookup("roomId", "studio-4", 1)), [])
assert.equal(
  (await run(request.resolveLookupSelection("roomId", "1")))?.label,
  "Marigold",
)
assert.equal(await run(request.resolveLookupSelection("roomId", "2")), null)

const small = prepare(
  reservation,
  { roomId: "1", seats: "20", layout: "Old" },
  {},
)
assert.deepEqual(small.values, { roomId: "1", seats: "20" })
assert.equal(S.decodeUnknownSync(reservation)(small.values).seats, 20)
assert.equal(
  prepare(reservation, { roomId: "1", seats: "21" }, {}).errors[0]?.field,
  "layout",
)
assert.equal(
  await accepts(request.submissionEffectSchema, { roomId: "2", seats: "3" }),
  false,
)
assert.equal(
  await accepts(request.submissionEffectSchema, { roomId: "1", seats: "3" }),
  true,
)
assert.equal(
  await accepts(request.submissionEffectSchema, {
    roomId: "1",
    seats: "21",
    layout: "  ",
  }),
  false,
)
assert.equal(
  await accepts(request.submissionEffectSchema, {
    roomId: "1",
    seats: "21",
    layout: "Circle",
  }),
  true,
)
const requester = actor("ari")
const ctx = {
  process: {
    executionId: "job",
    startedAt: requester.completedAt,
    startStep: requester,
  },
  step: { request: requester },
}
const state = { roomId: "1", seats: 20 }
assert.deepEqual(await run(check.getSummary(state, ctx)), {
  Room: "Marigold",
  Seats: "20",
})
const originals = await run(check.resolveOriginalValues(state, ctx))
assert.equal(originals.requestedRoom, "Marigold")
const locked = prepare(
  review,
  { choice: "ok", requestedRoom: "Fake" },
  originals,
)
assert.deepEqual(locked.errors, [])
assert.equal(locked.values.requestedRoom, "Marigold")
assert(!Object.hasOwn(locked.values, "setupInstructions"))
assert.equal(
  (await run(check.resolveDefaults(state, ctx))).setupInstructions,
  "Standard",
)
const large = { ...state, seats: 21, layout: "Circle" }
assert.equal(
  (await run(check.resolveDefaults(large, ctx))).setupInstructions,
  "Circle",
)
const input = await run(issue.input(state, ctx))
const output = await run(issue.execute(input))
assert.deepEqual(output, { reference: "1-job" })
assert.equal(
  await run(collect.getAssignee({ ...state, ...output }, ctx)),
  "ari",
)

assert.equal(next(booking, request.node.path, state), issue.node.path)
assert.equal(next(booking, request.node.path, large), check.node.path)
assert.equal(
  next(booking, check.node.path, { ...large, choice: "ok" }),
  issue.node.path,
)
assert.equal(
  next(booking, check.node.path, { ...large, choice: "back" }),
  Process.END_NODE,
)
assert.equal(
  next(booking, issue.node.path, { ...state, ...output }),
  collect.node.path,
)
// A required checkbox must decode as true. Rule preparation by itself can
// have zero errors for false, so exercise the submission schema too.
assert.equal(
  await accepts(collect.submissionEffectSchema, { confirmed: false }),
  false,
)
assert.equal(
  await accepts(collect.submissionEffectSchema, { confirmed: true }),
  true,
)
assert.equal(next(booking, collect.node.path), Process.END_NODE)

// A directly assigned task after either one or two human decisions.
const reviewer = actor("lee")
const counsel = new Role(org, "Legal", { name: "Legal" })
const chain = addNotices(org, staff, admin, counsel)
assert.deepEqual(validateOrganisation(org), [])
const internal = { headline: "Meeting", audience: "team", editChoice: "yes" }
const external = { ...internal, audience: "public" }
const returned = { ...external, editChoice: "no", editNote: "Fix title" }
const editorContext = { ...ctx, step: { submit: requester, edit: reviewer } }
assert.equal(
  next(chain.process, chain.first.node.path, internal),
  chain.outcome.node.path,
)
assert.equal(
  next(chain.process, chain.first.node.path, returned),
  chain.outcome.node.path,
)
assert.equal(
  next(chain.process, chain.first.node.path, external),
  chain.second.node.path,
)
assert.equal(
  next(chain.process, chain.second.node.path, external),
  chain.outcome.node.path,
)
assert.equal(next(chain.process, chain.outcome.node.path), Process.END_NODE)
const accepted = prepare(
  chain.second.sharedSchema,
  { legalChoice: "yes", legalNote: "Old" },
  {},
)
assert.deepEqual(accepted.values, { legalChoice: "yes" })
assert.equal(
  prepare(chain.second.sharedSchema, { legalChoice: "no" }, {}).errors[0]
    ?.field,
  "legalNote",
)
assert.equal(
  await accepts(chain.second.submissionEffectSchema, {
    legalChoice: "no",
    legalNote: "  ",
  }),
  false,
)
assert.equal(
  await accepts(chain.second.submissionEffectSchema, {
    legalChoice: "no",
    legalNote: "Fix",
  }),
  true,
)
for (const [state, expected] of [
  [internal, "Approved"],
  [returned, "Editor returned: Fix title"],
  [{ ...external, legalChoice: "yes" }, "Approved"],
  [
    { ...external, legalChoice: "no", legalNote: "Check dates" },
    "Legal returned: Check dates",
  ],
] as const) {
  const saved = JSON.parse(JSON.stringify(state))
  assert.equal(
    (await run(chain.outcome.resolveDefaults(saved, editorContext))).verdict,
    expected,
  )
  assert.equal(
    await run(chain.outcome.getAssignee(saved, editorContext)),
    "ari",
  )
}
// Linked pickers: exercise a real form, not just a catalogue helper.
const { order } = addCartridges(org, staff)
assert.deepEqual(validateOrganisation(org), [])
const cartridges = (model: string, filter = "") =>
  run(order.executeLookup("cartridge", filter, 20, { model }))
const initial = await cartridges("lw")
assert.equal(initial.length, 20)
const [last] = await cartridges("lw", "LW Ink 24")
assert(last && last.label === "LW Ink 24")
assert(!initial.some((option) => option.value === last.value))
// Resolve the off-page selection against the current parent.
const resolveCartridge = order
  .lookupOverrides()
  .get("cartridge")?.resolveSelection
assert(resolveCartridge)
assert.equal(
  (await run(resolveCartridge(last.value, { model: "lw" })))?.label,
  last.label,
)
assert.equal(await run(resolveCartridge(last.value, { model: "pp" })), null)
assert.deepEqual(await cartridges("pp", "LW Ink 24"), [])
const selection = { model: "lw", cartridge: last.value }
assert.equal(await accepts(order.submissionEffectSchema, selection), true)
assert.equal(
  await accepts(order.submissionEffectSchema, { ...selection, model: "pp" }),
  false,
)
assert.equal(
  await accepts(order.submissionEffectSchema, {
    ...selection,
    cartridge: "unknown",
  }),
  false,
)
console.log(
  "Examples passed: prices, List, independent and linked lookups, Form Rules, two reviews, assignee and automated step.",
)
