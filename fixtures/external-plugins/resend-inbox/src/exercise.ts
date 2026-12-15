import { resendInboxes } from "@processfocus/plugin-resend-inbox"
import { fixtureInboxes } from "@processfocus/plugin-resend-inbox/testing"
import { parseServerPluginRegistrations } from "@processfocus/runtime"
import { Effect } from "effect"
import { Form, OrgUnit, Organisation, Process, Role } from "processfocus"
import { TextField } from "processfocus/forms"

const org = new Organisation({ name: "Support" })
const unit = new OrgUnit(org, "Support", { name: "Support" })
const role = new Role(unit, "Agent", { name: "Agent" })
const tickets = new Process(unit, "Tickets", {
  name: "Tickets",
  purpose: "Handle support requests",
})
const start = tickets.start(
  new Form(tickets, "Submit", { role, form: () => ({ title: TextField() }) }),
)
start.end()
const plugin = resendInboxes(org)
plugin.inbox({
  name: "support",
  inboxId: "mailbox",
  start,
  map: (message) => ({ title: message.subject ?? "" }),
})
export function incompatibleMapping() {
  plugin.inbox({
    name: "wrong",
    inboxId: "other",
    start,
    // @ts-expect-error The start form needs a string title.
    map: () => ({ title: 42 }),
  })
}
await Effect.runPromise(parseServerPluginRegistrations([plugin]))
await Effect.runPromise(
  parseServerPluginRegistrations([fixtureInboxes(org, [])]),
)
