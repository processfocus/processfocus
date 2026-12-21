import { Schema } from "effect"
import { object, string } from "valibot"
import { it } from "@pf/bun-test"
import { DummyProvider } from "../src/provider/dummy.js"
import { createSubjects } from "../src/subject.js"
import { type TestApp, createIssuer, createTestAppFromIssuer } from "./test-utils.js"
import { beforeAll, expect } from "bun:test"

const subjects = createSubjects({
  user: object({
    userID: string(),
  }),
})

let auth: TestApp
beforeAll(async () => {
  auth = await createTestAppFromIssuer(
    createIssuer({
      subjects,
      clients: [{
        id: "test-client",
        redirectUris: ["http://localhost/api/auth/callback"],
      }],
      providers: { dummy: DummyProvider() },
      success: (ctx) => ctx.subject("user", { userID: "123" }),
    }),
  )
})

it.prop(
  "a localhost wildcard accepts different ports only on the registered callback path",
  [Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))],
  async ([port]) => {
    const authorize = (path: string) => {
      const params = new URLSearchParams({
        client_id: "test-client",
        redirect_uri: `http://localhost:${port}${path}`,
        response_type: "code",
        code_challenge: "challenge",
        code_challenge_method: "S256",
      })
      return auth.request(`/oauth/authorize?${params}`)
    }
    const allowed = await authorize("/api/auth/callback")
    expect(allowed.status).toBe(302)
    expect(allowed.headers.get("location")).toBe("/oauth/dummy/authorize")

    const denied = await authorize("/different/path")
    expect(denied.status).toBe(400)
    expect(denied.headers.get("location")).toBeNull()
    expect(await denied.json()).toMatchObject({ error: "unauthorized_client" })
  },
)
