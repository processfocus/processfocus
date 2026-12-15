import { createHmac, randomUUID } from "node:crypto"
import { DateTime, Effect } from "effect"
import type { Organisation } from "@pf/process"
import { type InboxEmail, type InboxPlugin, inboxPlugin } from "./inbox"

export function fixtureInboxes(
  org: Organisation,
  messages: readonly InboxEmail[],
): InboxPlugin {
  return inboxPlugin(org, ({ inboxId, threadId, emailId }) => {
    const message = messages.find(
      (m) =>
        m.inboxId === inboxId && m.threadId === threadId && m.id === emailId,
    )
    return message
      ? Effect.succeed(message)
      : Effect.fail("unavailable" as const)
  })
}

export function fixtureRequest(
  origin: string,
  message: InboxEmail,
  secret: string,
): Request {
  const { inboxId, threadId, id, from, subject, received_at } = message
  const body = JSON.stringify({
    type: "inbox.email.received",
    data: {
      inbox_id: inboxId,
      thread_id: threadId,
      email_id: id,
      email: { from, subject, received_at },
    },
  })
  const delivery = randomUUID()
  const timestamp = String(
    Math.floor(DateTime.toEpochMillis(DateTime.nowUnsafe()) / 1000),
  )
  const signature = createHmac(
    "sha256",
    Buffer.from(secret.replace(/^whsec_/, ""), "base64"),
  )
    .update(`${delivery}.${timestamp}.${body}`)
    .digest("base64")
  return new Request(new URL("/webhooks/resend-inbox", origin), {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "svix-id": delivery,
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${signature}`,
    },
  })
}
