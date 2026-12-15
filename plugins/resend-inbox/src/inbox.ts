import { createHmac, timingSafeEqual } from "node:crypto"
import {
  type ConfigurationGroup,
  SERVER_PLUGIN_HOST_INTERFACE_VERSION,
  type ServerPluginRegistration,
  WebhookCallbackHost,
  type WebhookDescriptor,
  configurationField,
  configurationSecret,
  readConfiguration,
} from "@processfocus/runtime"
import { DateTime, Effect, Redacted, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { type Organisation, ProcessTrigger } from "@pf/process"

const owner = "email.resend-inbox"
const secret = (key: string) =>
  configurationField(key, configurationSecret(key), { secret: true })
const webhook = {
  owner,
  target: "webhook",
  fields: { secret: secret("RESEND_INBOX_WEBHOOK_SECRET") },
  rules: [],
} satisfies ConfigurationGroup
const worker = {
  owner,
  target: "job-worker",
  fields: { apiKey: secret("RESEND_INBOX_API_KEY") },
  rules: [],
} satisfies ConfigurationGroup

const id = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,1024}$/))
const metadata = {
  from: Schema.String,
  subject: Schema.NullOr(Schema.String),
  received_at: Schema.String,
}
const email = Schema.Struct({
  id,
  direction: Schema.Literal("inbound"),
  ...metadata,
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  reply_to: Schema.Array(Schema.String),
  text: Schema.NullOr(Schema.String),
  html: Schema.NullOr(Schema.String),
})
export type InboxEmail = typeof email.Type & {
  readonly inboxId: string
  readonly threadId: string
}

/**
 * Connects one Resend Inbox to a process. Each matching email starts a
 * separate execution, including replies in the same thread. Redelivery of
 * the same email ID does not start another execution.
 *
 * @typeParam T - The starting form's input, inferred from `start`.
 */
export interface InboxBinding<T extends object> {
  /**
   * A unique, stable name for this trigger within the organisation.
   * For example, `"security"` gives Cedar the principal
   * `PF::Trigger::"resend-inbox:security"`. Renaming it changes that identity.
   */
  readonly name: string

  /**
   * Copy the Inbox ID from **Settings → General** in the Resend Inbox.
   * Use the ID rather than the email address or forwarding address.
   *
   * Resend sends `inbox.email.received` events for every Inbox on your team
   * to the same webhook. The plugin matches the Inbox ID in the signed event
   * to a binding. For example, security reports and support tickets can share
   * one webhook and still start different processes.
   *
   * The ID grants no access to the mailbox, so you can put it directly in
   * your process definition. Update it if you recreate the Inbox.
   */
  readonly inboxId: string

  /**
   * The path returned by `process.start(form)`, before calling `.next()` or
   * `.end()`. Pass that same path here and use it to build the rest of the
   * process. Its form determines which fields `map` must return.
   */
  readonly start: ProcessTrigger<T>["start"]

  /**
   * Accept exact sender addresses, ignoring case. For example,
   * `["alex@example.org"]` matches `Alex <alex@example.org>`.
   *
   * Omit both `addresses` and `domains` to accept all senders. If you supply
   * either list, the From address must match at least one entry in either
   * list. This filters mail but does not authenticate the sender.
   */
  readonly addresses?: readonly string[]

  /**
   * Accept senders from these exact domains, ignoring case. For example,
   * `["example.org"]` accepts `alex@example.org` but not `alex@eu.example.org`.
   * A sender listed in `addresses` also qualifies, even on another domain.
   */
  readonly domains?: readonly string[]

  /**
   * Apply an additional filter after the sender checks. Return `false` to
   * skip the email without calling `map` or starting a process. For example,
   * `email => Boolean(email.text)` excludes messages with no plain-text body.
   */
  readonly predicate?: (message: InboxEmail) => boolean

  /**
   * Convert the retrieved email into starting form values. For example,
   * `email => ({ title: email.subject ?? "(No subject)" })` supplies a
   * required title even when the sender omits the subject.
   *
   * Mapped values become process data. If the body should stay in Resend,
   * map `email.threadId` and `email.id` so responders can find the original.
   */
  readonly map: (message: InboxEmail) => NoInfer<T>
}
export interface InboxPlugin extends ServerPluginRegistration {
  readonly configuration: readonly ConfigurationGroup[]
  readonly inbox: <T extends object>(
    binding: InboxBinding<T>,
  ) => ProcessTrigger<T>
}

type Reference = {
  readonly inboxId: string
  readonly threadId: string
  readonly emailId: string
}
type Retrieve = (
  ref: Reference,
) => Effect.Effect<typeof email.Type, "transient" | "unavailable">
const retrieve: Retrieve = ({ inboxId, threadId, emailId }) =>
  Effect.gen(function* () {
    const { apiKey } = yield* readConfiguration(worker).pipe(
      Effect.mapError(() => "unavailable" as const),
    )
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.get(
      `https://api.resend.com/inboxes/${inboxId}/threads/${threadId}/emails/${emailId}`,
    ).pipe(HttpClientRequest.bearerToken(apiKey))
    const response = yield* client
      .execute(request)
      .pipe(Effect.mapError(() => "transient" as const))
    if (
      response.status === 429 ||
      response.status === 408 ||
      response.status >= 500
    )
      return yield* Effect.fail("transient" as const)
    if (response.status !== 200)
      return yield* Effect.fail("unavailable" as const)
    return yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(email)),
      Effect.mapError(() => "unavailable" as const),
    )
  }).pipe(Effect.provide(FetchHttpClient.layer))

function allowed<T extends object>(
  { addresses, domains }: InboxBinding<T>,
  from: string,
): boolean {
  if (!addresses && !domains) return true
  const sender = from.trim().toLowerCase()
  const address = /^[^<>]*<([^<>]+)>$/.exec(sender)?.[1] ?? sender
  const domain = /^[^\s@<>,]+@([^\s@<>,]+)$/.exec(address)?.[1]
  return (
    !!domain &&
    (!!addresses?.some((a) => a.trim().toLowerCase() === address) ||
      !!domains?.some((d) => d.trim().toLowerCase() === domain))
  )
}

function verified(
  headers: Headers,
  body: ArrayBuffer,
  signingKey: string,
  now: number,
): boolean {
  const delivery = headers.get("svix-id")
  const timestamp = headers.get("svix-timestamp")
  const signatures = headers.get("svix-signature")
  if (
    !delivery ||
    delivery.includes(",") ||
    !timestamp ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(now - Number(timestamp)) > 300 ||
    !signatures
  )
    return false
  const key = Buffer.from(signingKey.replace(/^whsec_/, ""), "base64")
  if (!key.length) return false
  const expected = createHmac("sha256", key)
    .update(`${delivery}.${timestamp}.`)
    .update(new Uint8Array(body))
    .digest("base64")
  const signed = Buffer.from(`v1,${expected}`)
  return signatures.split(/\s+/).some((value) => {
    const candidate = Buffer.from(value)
    return (
      signed.length === candidate.length && timingSafeEqual(signed, candidate)
    )
  })
}

const event = Schema.Struct({
  inbox_id: id,
  thread_id: id,
  email_id: id,
  email: Schema.optional(Schema.Struct(metadata)),
})
const envelope = Schema.fromJsonString(
  Schema.Struct({ type: Schema.String, data: Schema.Unknown }),
)
const response = (status: number) => new Response(null, { status })
const unavailable = (reason: string) =>
  Effect.logError("Resend Inbox webhook unavailable", { reason }).pipe(
    Effect.as(response(503)),
  )

function inboxWebhook(
  bindings: ReadonlyMap<string, ProcessTrigger<object>>,
): WebhookDescriptor {
  return {
    path: "/webhooks/resend-inbox",
    handle: (request) =>
      Effect.gen(function* () {
        if (request.method !== "POST") return response(405)
        const { secret } = yield* readConfiguration(webhook)
        const raw = yield* Effect.tryPromise(() => request.arrayBuffer())
        if (
          !verified(
            request.headers,
            raw,
            Redacted.value(secret),
            Math.floor(DateTime.toEpochMillis(yield* DateTime.now) / 1000),
          )
        )
          return response(401)
        const payload = yield* Schema.decodeUnknownEffect(envelope)(
          new TextDecoder().decode(raw),
        )
        if (payload.type !== "inbox.email.received") return response(204)
        const data = yield* Schema.decodeUnknownEffect(event)(payload.data)
        const registration = bindings.get(data.inbox_id)
        if (!registration) return response(204)
        const host = yield* WebhookCallbackHost
        if (!host.acceptTriggerEvent)
          return yield* unavailable("Missing trigger intake callback")
        yield* host.acceptTriggerEvent(registration, {
          eventReference: data.email_id,
          source: {
            inboxId: data.inbox_id,
            threadId: data.thread_id,
            ...(data.email && {
              from: data.email.from.slice(0, 1024),
              receivedAt: data.email.received_at,
              ...(data.email.subject !== null && {
                subject: data.email.subject.slice(0, 1024),
              }),
            }),
          },
        })
        return response(202)
      }).pipe(
        Effect.catchTag("SchemaError", () => Effect.succeed(response(400))),
        // Callback causes can contain sensitive data. Log only the failure category.
        Effect.catch((error) =>
          unavailable(
            error._tag === "ConfigurationError"
              ? "Missing or invalid RESEND_INBOX_WEBHOOK_SECRET"
              : error._tag,
          ),
        ),
      ),
  }
}

export function inboxPlugin(org: Organisation, local?: Retrieve): InboxPlugin {
  const bindings = new Map<string, ProcessTrigger<object>>()
  return {
    identity: owner,
    hostInterfaceVersion: SERVER_PLUGIN_HOST_INTERFACE_VERSION,
    configuration: local ? [webhook] : [webhook, worker],
    inbox<T extends object>(binding: InboxBinding<T>) {
      const { inboxId, name, start } = binding
      if (!Schema.is(id)(inboxId) || bindings.has(inboxId))
        throw new Error(`Invalid or duplicate Resend Inbox ID: ${inboxId}`)
      const trigger = new ProcessTrigger<T>(org, {
        type: "resend-inbox",
        name,
        start,
        resolve: ({ source, eventReference }) =>
          Effect.gen(function* () {
            const threadId = source["threadId"]
            if (source["inboxId"] !== inboxId || !threadId)
              return yield* Effect.fail("unavailable" as const)
            const message = yield* (local ?? retrieve)({
              inboxId,
              threadId,
              emailId: eventReference,
            })
            if (message.id !== eventReference)
              return yield* Effect.fail("unavailable" as const)
            const input = { ...message, inboxId, threadId }
            if (
              !allowed(binding, message.from) ||
              (binding.predicate && !binding.predicate(input))
            ) {
              yield* Effect.logInfo("Excluded Resend Inbox email", {
                name,
                inboxId,
                emailId: eventReference,
              })
              return null
            }
            return binding.map(input)
          }),
      })
      bindings.set(inboxId, trigger)
      return trigger
    },
    webhooks: [inboxWebhook(bindings)],
  }
}
