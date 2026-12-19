import {
  ResendClientConfig,
  ResendClientLive,
  ResendNotificationEmailSenderLive,
  makeResendConfiguration,
  makeResendDeferredDeliveryConfiguration,
  makeResendDeferredDeliveryFromEnv,
  makeResendServerPlugin,
} from "@processfocus/plugin-resend/runtime"
import {
  XeroInvoiceConfig,
  XeroInvoiceError,
  XeroInvoiceLive,
  makeXeroConfiguration,
} from "@processfocus/plugin-xero/runtime"
import {
  type ConfigurationContract,
  NotificationDeliveryConfig,
  configurationField,
  readConfiguration,
} from "@processfocus/runtime"
import { Config, Effect, Layer, Option } from "effect"
import { Organisation } from "@pf/process"

// Exercise live plugin layers with custom configuration keys in an isolated artifact.
export const org = new Organisation({ name: "Worker Plugins" })

const resendConfiguration = makeResendConfiguration({
  apiKey: "FIXTURE_RESEND_SEND_KEY",
})
const xeroConfiguration = makeXeroConfiguration({
  clientId: "FIXTURE_XERO_CLIENT_ID",
  clientSecret: "FIXTURE_XERO_CLIENT_SECRET",
})
const FixtureResendClientConfigLive = Layer.effect(
  ResendClientConfig,
  readConfiguration(resendConfiguration),
)
const FixtureResendClientLive = Layer.provide(
  ResendClientLive,
  FixtureResendClientConfigLive,
)

const environmentConfig = Config.option(Config.String("PF_ENV"))
const fixtureConfiguration = {
  owner: "fixture",
  target: "organisation",
  rules: [],
  fields: {
    frontendBaseUrl: configurationField(
      "FRONTEND_BASE_URL",
      Config.String("FRONTEND_BASE_URL").pipe(
        Config.withDefault("http://localhost:3000"),
      ),
      { source: "platform" },
    ),
    environment: configurationField("PF_ENV", environmentConfig, {
      source: "platform",
    }),
    senderEmail: configurationField(
      "FIXTURE_NOTIFICATION_SENDER_EMAIL",
      Config.option(Config.String("FIXTURE_NOTIFICATION_SENDER_EMAIL")),
    ),
    senderName: configurationField(
      "FIXTURE_NOTIFICATION_SENDER_NAME",
      Config.option(Config.String("FIXTURE_NOTIFICATION_SENDER_NAME")),
    ),
    websiteOrdersSecret: configurationField(
      "WEBSITE_ORDERS_CLIENT_SECRET",
      Config.String("WEBSITE_ORDERS_CLIENT_SECRET"),
      { secret: true },
    ),
  },
}

export const NotificationEmailLayer = Layer.merge(
  Layer.effect(
    NotificationDeliveryConfig,
    Effect.gen(function* () {
      const fields = fixtureConfiguration.fields
      const frontendBaseUrl = yield* fields.frontendBaseUrl.config
      const environment = yield* fields.environment.config
      const email = Option.getOrUndefined(
        yield* fields.senderEmail.config,
      )?.trim()
      const name = Option.getOrUndefined(
        yield* fields.senderName.config,
      )?.trim()
      return {
        getFrontendBaseUrl: () => frontendBaseUrl,
        getEnvironment: () => Option.getOrUndefined(environment),
        getSenderIdentity: () =>
          email ? { email, ...(name ? { name } : {}) } : undefined,
      }
    }),
  ),
  ResendNotificationEmailSenderLive.pipe(
    Layer.provide(FixtureResendClientLive),
  ),
)

export const CustomJobLayer = Layer.mergeAll(
  Layer.provide(
    XeroInvoiceLive,
    Layer.effect(
      XeroInvoiceConfig,
      readConfiguration(xeroConfiguration).pipe(
        Effect.mapError(
          () =>
            new XeroInvoiceError({
              message:
                "Xero Custom Connection configuration is missing or malformed (FIXTURE_XERO_CLIENT_ID, FIXTURE_XERO_CLIENT_SECRET, XERO_SCOPES)",
              retryable: false,
              code: "deployment",
            }),
        ),
      ),
    ),
  ),
  FixtureResendClientLive,
)

const resendDeliveryConfiguration = makeResendDeferredDeliveryConfiguration(
  Config.URL("FRONTEND_BASE_URL").pipe(
    Config.withDefault(new URL("http://localhost:3000")),
    Config.map(
      (url) => !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
    ),
  ),
)

export const ServerPlugins = [
  makeResendServerPlugin({
    jobLayer: makeResendDeferredDeliveryFromEnv(resendDeliveryConfiguration),
    deliveryConfiguration: resendDeliveryConfiguration,
    configuration: [resendConfiguration],
  }),
]

export const Configuration = {
  version: 1,
  groups: [
    fixtureConfiguration,
    xeroConfiguration,
    ...ServerPlugins.flatMap((plugin) => plugin.configuration),
  ],
} satisfies ConfigurationContract
