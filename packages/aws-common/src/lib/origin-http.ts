import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient"
import { Effect, Layer } from "effect"
import {
  Cookies,
  Headers,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
} from "effect/http"
import { Agent } from "undici/index.js"
import {
  type OriginSecretSource,
  originSecretSource,
  originVerifyHeader,
  originVerifyParameterEnv,
} from "./origin-verification"

// The client must time out DNS/TCP/TLS setup without timing out an established
// response. The platform client sets its own header timeout; remove it at dispatch.
export const backendHttpLayer: Layer.Layer<HttpClient.HttpClient> =
  NodeHttpClient.layerUndiciNoDispatcher.pipe(
    Layer.provide(
      Layer.effect(
        NodeHttpClient.Dispatcher,
        Effect.acquireRelease(
          Effect.sync(() => new Agent({ connectTimeout: 5_000 })),
          (agent) => Effect.promise(() => agent.destroy()),
        ).pipe(
          Effect.map((agent) =>
            agent.compose(
              (dispatch) => (options, handler) =>
                dispatch(
                  { ...options, headersTimeout: 0, bodyTimeout: 0 },
                  handler,
                ),
            ),
          ),
        ),
      ),
    ),
  )

/** Exact origins supplied by the AWS entry point; the transport does not follow redirects. */
export function originHttpLayer(
  urls: readonly (string | undefined)[],
  source: OriginSecretSource,
): Layer.Layer<HttpClient.HttpClient, never, HttpClient.HttpClient> {
  const origins = new Set(
    urls.flatMap((url) => {
      const parsed = url && URL.canParse(url) ? new URL(url) : undefined
      return parsed?.protocol === "https:" ? [parsed.origin] : []
    }),
  )
  const isTrusted = (url: string): boolean =>
    URL.canParse(url) && origins.has(new URL(url).origin)

  return Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (client) =>
      client.pipe(
        HttpClient.mapRequestEffect((request) =>
          isTrusted(request.url)
            ? Effect.tryPromise({
                try: source.load,
                catch: () =>
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({
                      request,
                      cause: new Error(
                        "Could not load origin verification secret",
                      ),
                    }),
                  }),
              }).pipe(Effect.as(request))
            : Effect.succeed(request),
        ),
        HttpClient.mapRequest((request) => {
          const current = isTrusted(request.url) ? source.current() : undefined
          return current
            ? HttpClientRequest.setHeader(request, originVerifyHeader, current)
            : HttpClientRequest.removeHeader(request, originVerifyHeader)
        }),
        HttpClient.transformResponse(
          Effect.updateService(Headers.CurrentRedactedNames, (names) => [
            ...names,
            originVerifyHeader,
          ]),
        ),
      ),
    ),
  )
}

export function awsBackendHttpLayer(
  urls: readonly (string | undefined)[],
  parameter = process.env[originVerifyParameterEnv],
): Layer.Layer<HttpClient.HttpClient> {
  return parameter
    ? originHttpLayer(urls, originSecretSource(parameter)).pipe(
        Layer.provide(backendHttpLayer),
      )
    : backendHttpLayer
}

/** Adapt fetch-shaped library hooks without using the global fetch transport. */
export const executeBackendRequest: (
  request: Request,
) => Effect.Effect<
  Response,
  HttpClientError.HttpClientError,
  HttpClient.HttpClient
> = Effect.fnUntraced(function* (request) {
  const client = yield* HttpClient.HttpClient
  const result = yield* HttpClient.withScope(client).execute(
    HttpClientRequest.fromWeb(request),
  )
  const noBody =
    request.method === "HEAD" || [204, 205, 304].includes(result.status)
  const headers = new globalThis.Headers(result.headers)
  headers.delete("set-cookie")
  for (const cookie of Cookies.toSetCookieHeaders(result.cookies)) {
    headers.append("set-cookie", cookie)
  }
  return new Response(noBody ? null : yield* result.arrayBuffer, {
    status: result.status,
    headers,
  })
}, Effect.scoped)
