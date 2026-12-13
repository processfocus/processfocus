import "server-only"

import { Layer, ManagedRuntime } from "effect"
import {
  awsBackendHttpLayer,
  backendHttpLayer,
  executeBackendRequest,
  originHttpLayer,
} from "@pf/aws-common/origin-http"

// The hosted build controller reads SSM on behalf of the credential-free
// frontend sandbox. In Lambda the role reads SSM directly.
const buildSecret = process.env["PF_ORIGIN_VERIFY_BUILD_SECRET"]
const endpoints = [process.env["GRAPHQL_ENDPOINT"], process.env["JWKS_URI"]]
const http = ManagedRuntime.make(
  buildSecret
    ? originHttpLayer(endpoints, {
        load: async () => ({ current: buildSecret }),
        current: () => buildSecret,
      }).pipe(Layer.provide(backendHttpLayer))
    : awsBackendHttpLayer(endpoints),
)

export function requestBackend(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init)
  return http.runPromise(executeBackendRequest(request), {
    signal: request.signal,
  })
}
