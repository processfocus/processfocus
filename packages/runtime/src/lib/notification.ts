import { Context, Data, type Effect, type Layer } from "effect"
import type { HttpClient } from "effect/http"
import type { DocumentStoreService } from "./document-store.js"

export interface StoredEmailAttachment {
  readonly filename: string
  readonly storePrefix: string
  readonly fileId: string
}

export interface EmailMessage {
  readonly to: string
  readonly from: string
  readonly subject: string
  readonly html?: string
  readonly template?: {
    readonly id: string
    readonly variables?: Record<string, string | number>
  }
  readonly attachments?: readonly StoredEmailAttachment[]
  readonly tags?: readonly { readonly name: string; readonly value: string }[]
}

export interface NotificationDeliveryReceipt {
  readonly providerMessageId: string
  readonly providerSentTo: string
}

export interface NotificationSenderIdentity {
  readonly email: string
  readonly name?: string | undefined
}

/**
 * Canonical notification-delivery contracts used by runtime adapters and plugins.
 * Identifiers stay stable so workspace implementations and published plugins
 * resolve the same Effect services.
 */
export class NotificationDeliverySendError extends Data.TaggedError(
  "NotificationDeliverySendError",
)<{
  readonly recipientEmail: string
  readonly message: string
  readonly cause?: unknown
}> {}

export class EmailSender extends Context.Service<
  EmailSender,
  {
    /** The fallback records a log, but cannot deliver email. */
    readonly loggingOnly?: true
    readonly send: (
      message: EmailMessage,
      options?: { readonly idempotencyKey?: string },
    ) => Effect.Effect<
      NotificationDeliveryReceipt | undefined,
      NotificationDeliverySendError,
      never
    >
  }
>()("processfocus/job-handler/EmailSender") {}

export class NotificationDeliveryConfig extends Context.Service<
  NotificationDeliveryConfig,
  {
    readonly getFrontendBaseUrl: () => string
    readonly getSenderIdentity: () => NotificationSenderIdentity | undefined
    readonly getEnvironment: () => string | undefined
  }
>()("processfocus/job-handler/NotificationDeliveryConfig") {}

/** Project runtime export shared by the job worker and GraphQL. */
export type NotificationEmailLayer = Layer.Layer<
  EmailSender | NotificationDeliveryConfig,
  unknown,
  DocumentStoreService | HttpClient.HttpClient
>
