# @processfocus/plugin-resend-inbox

Start a process for each email in a customer-managed [Resend Inbox](https://resend.com/docs/guides/inboxes/create-inboxes).
The sender needs no Process Focus login. No sending plugin or sending settings are required.

1. Verify your domain in Resend, create an Inbox and copy its ID. Enable receiving
   with the MX record Resend supplies, or forward your existing address to the
   Inbox's forwarding address if you keep your current MX records.
2. Install `@processfocus/plugin-resend-inbox` alongside `processfocus`,
   `@processfocus/runtime` and `effect`. Register one plugin for the Organisation.
   For a process `tickets` with a starting Form `submit` that takes a text `title`:

```ts
import { resendInboxes } from "@processfocus/plugin-resend-inbox"

const mail = resendInboxes(org)
const start = tickets.start(submit)
mail.inbox({
  name: "support",
  inboxId: "replace-with-inbox-id",
  start,
  map: email => ({ title: email.subject ?? "No subject" }),
})
start.end()
export const ServerPlugins = [mail]
export const Configuration = { version: 1, groups: mail.configuration } as const
```

3. Subscribe `https://<dashboard-domain>/webhooks/resend-inbox` to
   `inbox.email.received` in Resend. Store its signing secret as
   `RESEND_INBOX_WEBHOOK_SECRET` and a Resend key with permission to retrieve
   thread emails as `RESEND_INBOX_API_KEY`. Use `pfcli config set --secret`
   for each hosted value and redeploy. Merge the groups into your existing
   `Configuration` if you already have one.

Call `mail.inbox` again with a different name and Inbox ID for each additional
mailbox. Keep names stable: Cedar checks `PF::Trigger::"resend-inbox:support"`
for the example above. Sender and content are untrusted data. Only the signed
Inbox ID routes mail. Replays use the email ID; each reply with a new ID
starts separately.

All senders are allowed by default. Add `addresses: ["ada@example.org"]` or
`domains: ["example.net"]` to accept exact, case-insensitive matches from
either list. Add `predicate: email => Boolean(email.text)` to filter further
before mapping. Exclusions are logged and omitted from Executions. The worker
retrieves the thread email asynchronously. Only mapped input and origin metadata
are retained; attachments are not downloaded. Keep the message in Resend for
retries. Check Executions for retrieval or mapping errors and retry after fixing them.

## Local fixtures

In a local Organisation use `fixtureInboxes` instead of `resendInboxes`, with
the same bindings. Set `RESEND_INBOX_WEBHOOK_SECRET` to a local signing secret
(e.g. `openssl rand -base64 32`) in both the local runtime and your script.
No API key, Resend account or public endpoint is needed.

```ts
import { fixtureInboxes, fixtureRequest } from "@processfocus/plugin-resend-inbox/testing"

const message = {
  inboxId: "replace-with-inbox-id", threadId: "thread-1", id: "email-1",
  direction: "inbound", from: "Ada <ada@example.org>", to: ["support@example.com"],
  cc: [], reply_to: [], subject: "Help", received_at: "2026-08-05T14:03:11Z",
  text: "Please call me", html: null,
} as const
const mail = fixtureInboxes(org, [message])

// In a separate script using that same fixture and your local webhook origin:
const secret = process.env["RESEND_INBOX_WEBHOOK_SECRET"]
if (!secret) throw new Error("Set a local signing secret")
await fetch(fixtureRequest("http://localhost:4000", message, secret))
```

The request is signed as usual. The worker reads fixture data by Inbox,
thread and email ID, then uses the same filters, mapping, Cedar and execution path.
