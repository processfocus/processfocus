import { createHmac, randomUUID } from "node:crypto"
import { ConfigProvider, Effect } from "effect"
import { FetchHttpClient } from "effect/http"
import { testTriggerPlugin } from "../../../runtime/local/src/test-support/trigger-runtime"
import { type InboxEmail, resendInboxes } from "../src"
import { fixtureInboxes, fixtureRequest } from "../src/testing"
import { expect } from "bun:test"

const key = Buffer.from("test-inbound-secret")
const secret = `whsec_${key.toString("base64")}`
const origin = "https://test"
const message: InboxEmail = {
  inboxId: "support",
  threadId: "thread",
  id: "first",
  direction: "inbound",
  from: "Ada <ada@example.org>",
  to: ["other@example.com"],
  cc: [],
  reply_to: [],
  subject: "Help",
  received_at: "2026-08-01T11:30:00Z",
  text: "private body",
  html: null,
}
const messages: InboxEmail[] = [
  message,
  { ...message, id: "blocked", from: "ada@other.org" },
  { ...message, id: "ignored", subject: "Ignore" },
  { ...message, id: "reply", from: "Bob <bob@allowed.org>" },
  { ...message, id: "failed", text: null },
  { ...message, id: "predicate-failed", subject: null },
  { ...message, id: "open", inboxId: "other", from: "anyone@unknown.net" },
]
function signed(
  mail: InboxEmail,
  {
    type = "inbox.email.received",
    delivery = randomUUID(),
    timestamp = Math.floor(Date.now() / 1000),
  }: { type?: string; delivery?: string; timestamp?: number } = {},
) {
  const body = JSON.stringify(
    {
      type,
      data: {
        inbox_id: mail.inboxId,
        thread_id: mail.threadId,
        email_id: mail.id,
        email: {
          from: mail.from,
          to: mail.to,
          subject: mail.subject,
          received_at: mail.received_at,
        },
      },
    },
    null,
    2,
  )
  const signature = createHmac("sha256", key)
    .update(`${delivery}.${timestamp}.${body}`)
    .digest("base64")
  return new Request(`${origin}/webhooks/resend-inbox`, {
    method: "POST",
    body,
    headers: {
      "svix-id": delivery,
      "svix-timestamp": String(timestamp),
      "svix-signature": `v1,${signature}`,
      to: "other@example.com",
      "x-inbox-id": "other",
    },
  })
}

for (const local of [false, true]) {
  testTriggerPlugin(
    local ? "local inbox fixtures" : "signed Resend Inbox deliveries",
    ({ org, start }) => {
      const plugin = local ? fixtureInboxes(org, messages) : resendInboxes(org)
      const map = ({ text, subject }: InboxEmail) => {
        if (!text) throw new Error("private mapping error")
        return {
          email: "agent@example.org",
          title: `${subject}: ${text.length}`,
        }
      }
      plugin.inbox({
        name: "desk",
        inboxId: "support",
        start,
        addresses: ["ADA@example.org"],
        domains: ["allowed.org"],
        predicate: (m) => {
          if (m.subject === null) throw new Error("private predicate error")
          return m.subject !== "Ignore"
        },
        map,
      })
      plugin.inbox({ name: "general", inboxId: "other", start, map })
      expect(() =>
        plugin.inbox({ name: "duplicate", inboxId: "support", start, map }),
      ).toThrow(/duplicate/)
      return plugin
    },
    ({ post, deliver, page, state, recover }) => {
      const requests: string[] = []
      let unavailable = !local
      const remote = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const req = new Request(input, init)
          requests.push(req.url)
          if (
            req.method !== "GET" ||
            req.headers.get("authorization") !== "Bearer re_test"
          )
            return new Response(null, { status: 401 })
          if (unavailable) return new Response(null, { status: 503 })
          const mail = messages.find(
            (m) =>
              req.url ===
              `https://api.resend.com/inboxes/${m.inboxId}/threads/${m.threadId}/emails/${m.id}`,
          )
          return mail
            ? Response.json({ ...mail, attachments: [{ id: "attachment" }] })
            : new Response(null, { status: 404 })
        },
        { preconnect: fetch.preconnect },
      )
      const request = (mail: InboxEmail) =>
        local ? fixtureRequest(origin, mail, secret) : signed(mail)
      return Effect.gen(function* () {
        const original = signed(message)
        expect(
          (yield* post(
            new Request(original.url, {
              method: "POST",
              headers: original.headers,
              body: "{}",
            }),
          )).status,
        ).toBe(401)
        // Sign the conflicting and expired values so a bad MAC cannot mask a missing guard.
        for (const headers of [
          { delivery: "first-id, second-id" },
          { timestamp: Math.floor(Date.now() / 1000) - 600 },
        ]) {
          expect((yield* post(signed(message, headers))).status).toBe(401)
        }
        expect(
          (yield* post(signed({ ...message, inboxId: "unknown" }))).status,
        ).toBe(204)
        expect(
          (yield* post(signed(message, { type: "email.received" }))).status,
        ).toBe(204)
        expect((yield* page).triggerStarts).toEqual([])
        // During key rotation, the current signature need not be first.
        const rotating = request(message)
        rotating.headers.set(
          "svix-signature",
          `v1,${Buffer.alloc(32).toString("base64")} ${rotating.headers.get("svix-signature")}`,
        )
        expect((yield* post(rotating)).status).toBe(202)
        expect((yield* post(request(message))).status).toBe(202)
        expect(requests).toEqual([])
        const initial = yield* page
        expect(initial.triggerStarts).toMatchObject([
          {
            eventReference: "first",
            triggerId: "resend-inbox:desk",
            status: "Pending",
          },
        ])
        expect(initial.triggerStarts[0]).toHaveProperty("source", {
          inboxId: "support",
          threadId: "thread",
          from: message.from,
          subject: "Help",
          receivedAt: message.received_at,
        })
        const id = initial.triggerStarts[0]!.id
        yield* deliver
        if (!local) {
          expect((yield* page).triggerStarts).toMatchObject([
            { id, status: "Retrying" },
          ])
          unavailable = false
          expect(yield* recover).toBe(1)
          yield* deliver
        }
        expect(yield* state(id)).toMatchObject({ title: "Help: 12" })
        for (const mail of messages.slice(1)) {
          expect((yield* post(request(mail))).status).toBe(202)
          yield* deliver
        }
        const history = yield* page
        expect(history.nodes).toHaveLength(3)
        expect(history.triggerStarts).toHaveLength(5)
        expect(history.triggerStarts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              eventReference: "first",
              executionId: id,
              status: "Started",
            }),
            expect.objectContaining({
              eventReference: "reply",
              triggerId: "resend-inbox:desk",
              status: "Started",
            }),
            expect.objectContaining({
              eventReference: "open",
              triggerId: "resend-inbox:general",
              status: "Started",
            }),
            expect.objectContaining({
              eventReference: "failed",
              status: "Failed",
              error: expect.stringContaining("mapping"),
            }),
            expect.objectContaining({
              eventReference: "predicate-failed",
              status: "Failed",
              executionId: null,
              error: expect.stringContaining("mapping"),
            }),
          ]),
        )
        expect(requests).toHaveLength(local ? 0 : messages.length + 1)
      }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, remote),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({
            RESEND_INBOX_WEBHOOK_SECRET: secret,
            ...(!local && { RESEND_INBOX_API_KEY: "re_test" }),
          }),
        ),
      )
    },
  )
}
