import { AsyncLocalStorage } from "node:async_hooks"
import {
  DiagLogLevel,
  type DiagLogger,
  context,
  diag,
  propagation,
  trace,
} from "@opentelemetry/api"
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks"
import {
  ExportResultCode,
  W3CTraceContextPropagator,
} from "@opentelemetry/core"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { resourceFromAttributes } from "@opentelemetry/resources"
import {
  BatchSpanProcessor,
  type ReadableSpan,
  type SpanExporter,
  TracerProvider,
} from "@opentelemetry/sdk-trace"
import {
  LAMBDA_TRACE_FLUSH_TIMEOUT_MS,
  otlpSignalUrls,
  registerLambdaTraceFlush,
} from "@pf/aws-common"
import {
  batchSpanConfigFromEnv,
  tracerConfigFromEnv,
} from "@pf/aws-common/trace-config"
import { SERVICE_NAME } from "./constants"
import { resolveOtlpConfig } from "./otlp-config"

/**
 * Register the global OTEL TracerProvider.
 * Must be called once at server startup before any requests are handled.
 *
 * The global TracerProvider is picked up by:
 * - Next.js built-in tracing (page loads, route handling)
 * - @effect/opentelemetry's OtelTracer.layerGlobal (Effect.withSpan)
 */
// Module-level flag won't work across separately bundled chunks that each get
// their own copy. Use a globalThis sentinel instead so the guard survives
// chunk boundaries within the same process.
const OTEL_REGISTERED_KEY = "__pf_otel_registered__" as const

export const readPfScopeFromEnv = (env: NodeJS.ProcessEnv = process.env) => {
  const pfProject = env["PF_PROJECT"] ?? "unknown"
  const pfEnv = env["PF_ENV"] ?? "unknown"
  const pfScope = env["PF_SCOPE"] ?? `pf-${pfProject}-${pfEnv}`

  return {
    pfProject,
    pfEnv,
    pfScope,
  }
}

const createOtelDiagLogger = (): DiagLogger => ({
  error: (...args: unknown[]) => console.warn(...args),
  warn: (...args: unknown[]) => console.warn(...args),
  info: (...args: unknown[]) => console.info(...args),
  debug: (...args: unknown[]) => console.debug(...args),
  verbose: (...args: unknown[]) => console.debug(...args),
})

const formatExportError = (error?: Error) =>
  error ? `${error.name}: ${error.message}` : "unknown"

const createLoggingTraceExporter = (
  delegate: SpanExporter,
  options: {
    readonly tracesUrl: string
    readonly pfProject: string
    readonly pfEnv: string
    readonly pfScope: string
    readonly logEverySuccess: boolean
  },
): SpanExporter => {
  let loggedSuccess = false
  const forceFlush = delegate.forceFlush?.bind(delegate)

  return {
    export: (spans: ReadableSpan[], resultCallback) => {
      delegate.export(spans, (result) => {
        if (result.code === ExportResultCode.SUCCESS) {
          if (options.logEverySuccess || !loggedSuccess) {
            loggedSuccess = true
            console.log(
              `[OTEL] Trace export succeeded: endpoint=${options.tracesUrl} pfProject=${options.pfProject} pfEnv=${options.pfEnv} pfScope=${options.pfScope} spanCount=${spans.length}`,
            )
          }
        } else {
          console.warn(
            `[OTEL] Trace export failed: endpoint=${options.tracesUrl} pfProject=${options.pfProject} pfEnv=${options.pfEnv} pfScope=${options.pfScope} spanCount=${spans.length} error=${formatExportError(result.error)}`,
          )
        }

        resultCallback(result)
      })
    },
    shutdown: () => delegate.shutdown(),
    ...(forceFlush && {
      forceFlush,
    }),
  }
}

async function registerOtelOnce(): Promise<void> {
  const isLambda = !!process.env["AWS_LAMBDA_FUNCTION_NAME"]
  const config = isLambda ? await resolveOtlpConfig() : undefined
  const { pfProject, pfEnv, pfScope } = readPfScopeFromEnv()
  if (isLambda && !config) return
  const grafanaToken = isLambda ? undefined : process.env["GRAFANA_TOKEN"]
  const otlpEndpoint = isLambda ? undefined : process.env["OTLP_ENDPOINT"]

  // Enable OTEL diagnostic logging in Lambda so export errors are visible
  if (isLambda) {
    diag.setLogger(createOtelDiagLogger(), DiagLogLevel.WARN)
  }

  console.log(
    `[OTEL] Initializing: endpoint=${config?.tracesUrl ?? otlpEndpoint ?? "(local collector)"}, hasToken=${!!config || !!grafanaToken}, pfProject=${pfProject}, pfEnv=${pfEnv}, pfScope=${pfScope}`,
  )

  let tracesUrl: string
  let headers: Record<string, string> | undefined

  if (config) {
    tracesUrl = config.tracesUrl
    headers = config.headers
  } else if (otlpEndpoint) {
    tracesUrl = otlpSignalUrls(otlpEndpoint).tracesUrl
    if (grafanaToken) {
      headers = { Authorization: `Basic ${grafanaToken}` }
    }
  } else {
    // Local development — use the local collector or a custom URL.
    tracesUrl =
      process.env["OTLP_TRACES_URL"] ?? "http://localhost:4318/v1/traces"
  }

  const resource = resourceFromAttributes({
    "service.name": SERVICE_NAME,
    "pf.project": pfProject,
    "pf.env": pfEnv,
    "pf.scope": pfScope,
  })

  const exporterConfig = headers
    ? { url: tracesUrl, headers }
    : { url: tracesUrl }

  const traceExporter = new OTLPTraceExporter({
    ...exporterConfig,
    // Give the processor time to settle after the exporter's own timeout.
    ...(isLambda && { timeoutMillis: LAMBDA_TRACE_FLUSH_TIMEOUT_MS - 1_000 }),
  })

  // Keep OTLP export out of Next's render/prerender path. SimpleSpanProcessor
  // exports synchronously on span end, and the OTLP exporter touches timers and
  // current time, which Next 16 can treat as a prerender bailout and surface as
  // a 500. Losing a serverless span is better than failing the page render.
  const spanProcessor = new BatchSpanProcessor({
    ...batchSpanConfigFromEnv(),
    exporter: createLoggingTraceExporter(traceExporter, {
      tracesUrl,
      pfProject,
      pfEnv,
      pfScope,
      logEverySuccess: isLambda,
    }),
    // Lambda uses a shorter delay and a fixed flush budget before freeze.
    ...(isLambda && {
      scheduledDelayMillis: 1_000,
      exportTimeoutMillis: LAMBDA_TRACE_FLUSH_TIMEOUT_MS,
    }),
  })

  // A batch timer inherits the context of the span that scheduled it. Run
  // queueing in the startup context so OTLP retry clocks cannot interrupt a
  // Next.js prerender. The SDK still suppresses tracing around each export.
  spanProcessor.onEnd = AsyncLocalStorage.bind(
    spanProcessor.onEnd.bind(spanProcessor),
  )

  const tracerProvider = new TracerProvider({
    ...tracerConfigFromEnv(),
    resource,
    spanProcessors: [spanProcessor],
  })
  trace.setGlobalTracerProvider(tracerProvider)

  if (isLambda) {
    registerLambdaTraceFlush(async () => {
      try {
        await spanProcessor.forceFlush()
      } finally {
        // The processor flushes queued spans; the exporter also waits for
        // batches a scheduled flush has already taken off the queue.
        await traceExporter.forceFlush()
      }
    })
  }

  console.log(
    `[OTEL] TracerProvider registered: processor=Batch, tracesUrl=${tracesUrl}`,
  )

  // Enable context propagation for connecting spans across async boundaries
  const contextManager = new AsyncLocalStorageContextManager()
  contextManager.enable()
  context.setGlobalContextManager(contextManager)

  // Enable W3C trace context propagation for distributed tracing
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
}

export function registerOtel(): Promise<void> {
  const globals = globalThis as Record<string, unknown>
  const existingRegistration = globals[OTEL_REGISTERED_KEY]
  if (existingRegistration instanceof Promise) {
    return existingRegistration.then(() => undefined)
  }

  const registration = registerOtelOnce()
  globals[OTEL_REGISTERED_KEY] = registration
  return registration
}
