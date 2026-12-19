import { AsyncLocalStorage } from "node:async_hooks"
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm"
import { context, propagation, trace } from "@opentelemetry/api"
import { ExportResultCode } from "@opentelemetry/core"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { afterEach, expect, test, vi } from "vitest"
import { resolveOtlpConfig } from "../lib/telemetry/otlp-config"
import { registerOtel } from "../lib/telemetry/register-otel"

const originalEnv = new Map<string, string | undefined>()
function setEnv(key: string, value: string): void {
  if (!originalEnv.has(key)) originalEnv.set(key, process.env[key])
  process.env[key] = value
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  originalEnv.clear()
})

test("scheduled trace exports do not inherit the prerender that ended the span", async () => {
  setEnv("AWS_LAMBDA_FUNCTION_NAME", "")
  setEnv("OTEL_BSP_SCHEDULE_DELAY", "5")
  const render = new AsyncLocalStorage<string>()
  const exported = Promise.withResolvers<string | undefined>()
  vi.spyOn(OTLPTraceExporter.prototype, "export").mockImplementation(
    (spans, done) => {
      if (spans.some((span) => span.name === "consent"))
        exported.resolve(render.getStore())
      done({ code: ExportResultCode.SUCCESS })
    },
  )
  const globals = globalThis as Record<string, unknown>
  const key = "__pf_otel_registered__"
  const previous = globals[key]
  delete globals[key]
  try {
    await registerOtel()
    render.run("prerender", () => {
      trace.getTracer("dashboard").startSpan("consent").end()
    })
    expect(await exported.promise).toBeUndefined()
  } finally {
    trace.disable()
    context.disable()
    propagation.disable()
    if (previous === undefined) delete globals[key]
    else globals[key] = previous
  }
})

test("frontend startup reads the current endpoint and matching credential, ignoring direct overrides", async () => {
  setEnv("AWS_LAMBDA_FUNCTION_NAME", "frontend")
  setEnv("OTLP_ENDPOINT_SSM_PARAMETER", "/otel/endpoint")
  setEnv("GRAFANA_TOKEN_SSM_PARAMETER", "/otel/grafana-token")
  setEnv("OTLP_ENDPOINT", "https://ignored.example")
  setEnv("GRAFANA_TOKEN", "ignored")
  let base = "https://receiver.example/first"
  const send = vi
    .spyOn(SSMClient.prototype, "send")
    .mockImplementation(async (command) => {
      if (!(command instanceof GetParameterCommand))
        throw new Error("Unexpected SSM command")
      return {
        Parameter: {
          Value: command.input.Name === "/otel/endpoint" ? base : "credential",
        },
      }
    })
  const first = await resolveOtlpConfig()
  base = "https://receiver.example/second"
  const second = await resolveOtlpConfig()
  expect(first?.tracesUrl).toBe("https://receiver.example/first/v1/traces")
  expect(second?.tracesUrl).toBe("https://receiver.example/second/v1/traces")
  expect(second?.headers).toEqual({ Authorization: "Basic credential" })
  expect(send).toHaveBeenCalledTimes(4)
})

test("unreadable endpoint leaves frontend available and registration is retained until a fresh startup", async () => {
  setEnv("AWS_LAMBDA_FUNCTION_NAME", "frontend")
  setEnv("OTLP_ENDPOINT_SSM_PARAMETER", "/otel/endpoint")
  setEnv("GRAFANA_TOKEN_SSM_PARAMETER", "/otel/grafana-token")
  setEnv("OTLP_ENDPOINT", "https://ignored.example")
  setEnv("GRAFANA_TOKEN", "ignored")
  const send = vi
    .spyOn(SSMClient.prototype, "send")
    .mockRejectedValue(new Error("secret"))
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  const globals = globalThis as Record<string, unknown>
  const key = "__pf_otel_registered__"
  const original = globals[key]
  delete globals[key]
  try {
    await Promise.all([registerOtel(), registerOtel()])
    await registerOtel()
    expect(send).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Export disabled"),
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret")
    delete globals[key]
    await registerOtel()
    expect(send).toHaveBeenCalledTimes(4)
  } finally {
    if (original === undefined) delete globals[key]
    else globals[key] = original
  }
})
