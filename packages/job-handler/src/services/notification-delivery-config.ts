import {
  type EmailSender,
  NotificationDeliveryConfig,
  type NotificationEmailLayer,
} from "@processfocus/runtime"
import { Layer } from "effect"
import { LoggingEmailSenderLive } from "./notification-delivery-sender"

export const makeNotificationDeliveryConfig = (
  getFrontendBaseUrl: () => string,
  getEnvironment: () => string | undefined = () => process.env["PF_ENV"],
): Layer.Layer<NotificationDeliveryConfig, never, never> =>
  Layer.succeed(NotificationDeliveryConfig, {
    getFrontendBaseUrl,
    getSenderIdentity: () => undefined,
    getEnvironment,
  })

/** Keep the project's other job services, with later layers overriding the email defaults. */
export const makeNotificationJobLayer = <
  Services,
  Error,
  Requirements,
  EmailRequirements extends Layer.Services<NotificationEmailLayer>,
>({
  dependencies,
  defaultConfig,
  customJobLayer,
  notificationEmailLayer,
}: {
  readonly dependencies: Layer.Layer<Services, Error, Requirements>
  readonly defaultConfig: Layer.Layer<NotificationDeliveryConfig, unknown>
  readonly customJobLayer: Layer.Layer<unknown, unknown, unknown> | undefined
  readonly notificationEmailLayer:
    | Layer.Layer<
        Layer.Success<NotificationEmailLayer>,
        unknown,
        EmailRequirements
      >
    | undefined
}): Layer.Layer<
  EmailSender | NotificationDeliveryConfig,
  unknown,
  Requirements | Exclude<EmailRequirements, Services>
> => {
  // CustomJobLayer crosses the dynamic module boundary. Retain its full context
  // at runtime; its additional service tags are not known to either worker.
  const custom = customJobLayer as
    | Layer.Layer<never, unknown, Services>
    | undefined
  return Layer.provide(
    Layer.mergeAll(
      LoggingEmailSenderLive,
      defaultConfig,
      custom ?? Layer.empty,
      notificationEmailLayer ?? Layer.empty,
    ),
    dependencies,
  )
}
