import { diag } from "@opentelemetry/api"
import { getNumberFromEnv, getStringFromEnv } from "@opentelemetry/core"
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  type BatchSpanProcessorOptions,
  ParentBasedSampler,
  type Sampler,
  TraceIdRatioBasedSampler,
  type TracerProviderOptions,
} from "@opentelemetry/sdk-trace"

function ratioSampler(): Sampler {
  const ratio = getNumberFromEnv("OTEL_TRACES_SAMPLER_ARG")
  if (ratio !== undefined && ratio >= 0 && ratio <= 1) {
    return new TraceIdRatioBasedSampler(ratio)
  }
  diag.warn("Missing or invalid OTEL_TRACES_SAMPLER_ARG; using 1")
  return new TraceIdRatioBasedSampler(1)
}

function samplerFromEnv(): Sampler {
  switch (getStringFromEnv("OTEL_TRACES_SAMPLER")) {
    case "always_off":
      return new AlwaysOffSampler()
    case "always_on":
      return new AlwaysOnSampler()
    case "traceidratio":
      return ratioSampler()
    case "parentbased_always_off":
      return new ParentBasedSampler({ root: new AlwaysOffSampler() })
    case "parentbased_traceidratio":
      return new ParentBasedSampler({ root: ratioSampler() })
    case undefined:
    case "parentbased_always_on":
      return new ParentBasedSampler({ root: new AlwaysOnSampler() })
    default:
      diag.warn("Unknown OTEL_TRACES_SAMPLER; using parentbased_always_on")
      return new ParentBasedSampler({ root: new AlwaysOnSampler() })
  }
}

// SDK 3's standalone providers and processors no longer read these settings.
// Read at registration so each runtime can finish loading its environment first.
export function tracerConfigFromEnv(): Pick<
  TracerProviderOptions,
  "sampler" | "spanLimits"
> {
  return {
    sampler: samplerFromEnv(),
    spanLimits: {
      attributeCountLimit:
        getNumberFromEnv("OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT") ??
        getNumberFromEnv("OTEL_ATTRIBUTE_COUNT_LIMIT") ??
        128,
      attributeValueLengthLimit:
        getNumberFromEnv("OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT") ??
        getNumberFromEnv("OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT") ??
        Infinity,
      eventCountLimit: getNumberFromEnv("OTEL_SPAN_EVENT_COUNT_LIMIT") ?? 128,
      linkCountLimit: getNumberFromEnv("OTEL_SPAN_LINK_COUNT_LIMIT") ?? 128,
      attributePerEventCountLimit:
        getNumberFromEnv("OTEL_SPAN_ATTRIBUTE_PER_EVENT_COUNT_LIMIT") ?? 128,
      attributePerLinkCountLimit:
        getNumberFromEnv("OTEL_SPAN_ATTRIBUTE_PER_LINK_COUNT_LIMIT") ?? 128,
    },
  }
}

export function batchSpanConfigFromEnv(): Omit<
  BatchSpanProcessorOptions,
  "exporter"
> {
  return {
    maxQueueSize: getNumberFromEnv("OTEL_BSP_MAX_QUEUE_SIZE") ?? 2_048,
    maxExportBatchSize:
      getNumberFromEnv("OTEL_BSP_MAX_EXPORT_BATCH_SIZE") ?? 512,
    scheduledDelayMillis: getNumberFromEnv("OTEL_BSP_SCHEDULE_DELAY") ?? 5_000,
    exportTimeoutMillis: getNumberFromEnv("OTEL_BSP_EXPORT_TIMEOUT") ?? 30_000,
  }
}
