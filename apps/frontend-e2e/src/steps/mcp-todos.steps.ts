import { createHash, randomBytes, randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { type Page, expect } from "@playwright/test"
import { Schema } from "effect"
import { getEffectiveGraphqlEndpoint } from "@pf/frontend-endpoints/port-files"
import { dashboardAccount, dashboardRegistrationLink } from "./dashboard-user"
import { Then } from "./fixtures"
import type { PasskeyUser, PasskeyUserOptions } from "./passkey-user"
import { journeyFor } from "./todo-completion.steps"

const random = () => randomBytes(32).toString("base64url")
const Registration = Schema.Struct({ client_id: Schema.String })
const Metadata = Schema.Struct({
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  registration_endpoint: Schema.String,
})
const Tokens = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.String,
  expires_in: Schema.Number,
  scope: Schema.String,
})
const Result = Schema.Struct({
  result: Schema.Struct({
    structuredContent: Schema.Struct({
      hasNextPage: Schema.Boolean,
      nodes: Schema.Array(Schema.Struct({ id: Schema.String })),
    }),
  }),
})
const isPurchaseStartDatabaseError = Schema.is(
  Schema.Struct({
    data: Schema.Null,
    errors: Schema.Tuple([
      Schema.Struct({
        extensions: Schema.Struct({ code: Schema.Literal("DATABASE_ERROR") }),
      }),
    ]),
  }),
)

const policyDeniedMessage = "permission to connect apps"

async function prepareConnection({
  page,
  baseURL,
  choice,
  signIn = "Passkey",
  googleAccount = "Continue as test user",
  clientLabel = "MCP Test",
  retryName,
}: {
  page: Page
  baseURL: string
  choice: "View work" | "View and act"
  signIn?: "Passkey" | "Google"
  googleAccount?: string
  clientLabel?: string
  retryName?: { collision: string; replacement: string }
}) {
  const resource = new URL("/mcp", baseURL)
  const unauthenticated = await fetch(resource)
  expect(unauthenticated.status).toBe(401)
  expect(unauthenticated.headers.get("www-authenticate")).toContain(
    `${resource.origin}/.well-known/oauth-protected-resource/mcp`,
  )
  const {
    authorization_servers: [issuer],
  } = Schema.decodeUnknownSync(
    Schema.Struct({
      authorization_servers: Schema.NonEmptyArray(Schema.String),
    }),
  )(
    await fetch(
      new URL("/.well-known/oauth-protected-resource/mcp", resource),
    ).then((response) => response.json()),
  )
  const metadata = Schema.decodeUnknownSync(Metadata)(
    await fetch(
      new URL("/.well-known/oauth-authorization-server", issuer),
    ).then((response) => response.json()),
  )
  const callback = new URL("http://127.0.0.1:43877/mcp-test-callback")
  const register = async (name: string) => {
    const response = await fetch(metadata.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [callback.href],
        token_endpoint_auth_method: "none",
      }),
    })
    expect(response.status).toBe(201)
    return Schema.decodeUnknownSync(Registration)(await response.json())
      .client_id
  }
  const name = `${clientLabel} ${choice} ${randomBytes(6).toString("hex")}`
  const clientId = await register(name)
  const requestToken = (form: Record<string, string>) =>
    fetch(metadata.token_endpoint, {
      method: "POST",
      body: new URLSearchParams({ client_id: clientId, ...form }),
    })
  const renew = (tokens: typeof Tokens.Type, scope?: string) =>
    requestToken({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      ...(scope ? { scope } : {}),
    })
  const visitConsent = async (
    decide: (browserPage: Page) => Promise<void>,
    browserPage = page,
  ) => {
    const verifier = random()
    const state = random()
    const authorize = new URL(metadata.authorization_endpoint)
    authorize.search = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      redirect_uri: callback.href,
      resource: resource.href,
      state,
    }).toString()
    const isCallback = (url: URL) =>
      url.origin === callback.origin && url.pathname === callback.pathname
    await browserPage.route(isCallback, (route) =>
      route.fulfill({ body: "Connected" }),
    )
    try {
      await browserPage.goto(authorize.href)
      if (
        new URL(browserPage.url()).pathname === "/login" &&
        signIn === "Passkey"
      ) {
        await browserPage
          .getByRole("button", { name: "Sign in with Passkey", exact: true })
          .click()
      } else if (new URL(browserPage.url()).pathname === "/login") {
        await browserPage.getByRole("button", { name: /Google/ }).click()
        await browserPage
          .getByRole("button", { name: googleAccount, exact: true })
          .click()
      }
      const consentHeading = browserPage.getByRole("heading", {
        name: `Connect ${name}?`,
        exact: true,
      })
      await expect(consentHeading).toBeVisible()
      // Other consent pages can still be in the DOM for the same origin.
      await expect(
        consentHeading.locator("..").getByText(`on ${resource.origin}.`),
      ).toBeVisible()
      await decide(browserPage)
      await browserPage.waitForURL(isCallback)
      const returned = new URL(browserPage.url())
      if (returned.searchParams.get("state") !== state)
        throw new Error("Expected the original OAuth state")
      return { returned, verifier }
    } finally {
      await browserPage.unroute(isCallback)
    }
  }
  const authorizeClient = async ({
    browserPage = page,
  }: {
    browserPage?: Page
  } = {}) => {
    const { returned, verifier } = await visitConsent(async (consent) => {
      const access = consent.getByRole("radio", { name: choice, exact: true })
      const allow = consent.getByRole("button", { name: "Allow access" })
      const nameInput = consent.getByLabel("Delegation name (required)")
      await access.check()
      if (retryName) await nameInput.fill(retryName.collision)
      await allow.click()
      if (retryName) {
        await expect(consent.locator("form").getByRole("alert")).toContainText(
          "Choose another name.",
        )
        await expect(nameInput).toHaveValue(retryName.collision)
        await expect(access).toBeChecked()
        await nameInput.fill(retryName.replacement)
        await allow.click()
      }
    }, browserPage)
    const code = returned.searchParams.get("code")
    if (!code) throw new Error("Expected a state-bound OAuth code")
    return {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: callback.href,
      resource: resource.href,
      client_id: clientId,
    }
  }
  return {
    resource,
    name,
    register,
    visitConsent,
    authorizeClient,
    requestToken,
    renew,
  }
}

async function connect(options: Parameters<typeof prepareConnection>[0]) {
  const client = await prepareConnection(options)
  return { ...client, exchange: await client.authorizeClient() }
}

const readTokens = async (response: Response) => {
  expect(response.status).toBe(200)
  return Schema.decodeUnknownSync(Tokens)(await response.json())
}

const rpc = (resource: URL, tokens: typeof Tokens.Type, message: object) =>
  fetch(resource, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", ...message }),
  })

const callTool =
  (resource: URL, tokens: typeof Tokens.Type) => (name: string, args: object) =>
    rpc(resource, tokens, {
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    })

async function initializeMcpTransport(
  { resource, name }: Awaited<ReturnType<typeof connect>>,
  tokens: typeof Tokens.Type,
) {
  const send = (message: object) => rpc(resource, tokens, message)
  const initialized = await send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      clientInfo: { name, version: "1" },
      capabilities: {},
    },
  })
  expect(initialized.status).toBe(200)
  expect(await initialized.json()).toMatchObject({
    result: { capabilities: { tools: {} } },
  })
  expect((await send({ method: "notifications/initialized" })).status).toBe(202)
  const listing: unknown = await (
    await send({ id: 2, method: "tools/list" })
  ).json()
  expect(listing).toMatchObject({
    result: {
      tools: expect.arrayContaining([
        expect.objectContaining({ name: "list_my_todos" }),
        expect.objectContaining({ name: "inspect_todo_form" }),
        ...(tokens.scope === "work:read work:act"
          ? [expect.objectContaining({ name: "complete_todo" })]
          : []),
      ]),
    },
  })
  const unknown = await send({
    id: 3,
    method: "tools/call",
    params: { name: "unknown_tool" },
  })
  expect(await unknown.json()).toMatchObject({ result: { isError: true } })
  let id = 3
  const call = async (name: string, args: object = {}) => {
    const response = await send({
      id: ++id,
      method: "tools/call",
      params: { name, arguments: args },
    })
    expect(response.status).toBe(200)
    return response
  }
  return Object.assign(call, { listing })
}

async function initializeMcp(
  client: Awaited<ReturnType<typeof connect>>,
  tokens: typeof Tokens.Type,
): Promise<(name: string, args?: object) => Promise<unknown>> {
  const call = await initializeMcpTransport(client, tokens)
  return async (name, args) => (await call(name, args)).json()
}

export async function connectMcp(options: Parameters<typeof connect>[0]) {
  const call = await connectMcpTransport(options)
  const callJson = async (name: string, args?: object): Promise<unknown> =>
    (await call(name, args)).json()
  return Object.assign(callJson, { listing: call.listing })
}

export async function connectMcpTransport(
  options: Parameters<typeof connect>[0],
) {
  const client = await connect(options)
  const tokens = await readTokens(await client.requestToken(client.exchange))
  expect(tokens.scope).toBe(
    options.choice === "View work" ? "work:read" : "work:read work:act",
  )
  return initializeMcpTransport(client, tokens)
}

async function discover(
  client: Awaited<ReturnType<typeof connect>>,
  tokens: typeof Tokens.Type,
): Promise<string[]> {
  const call = await initializeMcp(client, tokens)
  const ids: string[] = []
  for (let page = 1; ; page++) {
    const result = Schema.decodeUnknownSync(Result)(
      await call("list_my_todos", { page }),
    ).result.structuredContent
    ids.push(...result.nodes.map((todo) => todo.id))
    if (!result.hasNextPage) return ids
  }
}

Then(
  "MCP renewal and disconnect leave the other client and Dashboard session working",
  async ({ page, baseURL, scenarioState, passkeyUser }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const todo = journeyFor(scenarioState).todoId
    const first = await connect({ page, baseURL, choice: "View work" })
    const { resource, exchange, register, requestToken, renew } = first
    const otherClient = await register("Other MCP client")
    expect(
      (
        await requestToken({
          ...exchange,
          redirect_uri: `${exchange.redirect_uri}?retry=1`,
        })
      ).status,
    ).toBe(400)
    expect(
      (await requestToken({ ...exchange, client_id: otherClient })).status,
    ).toBe(403)
    expect(
      (
        await requestToken({
          ...exchange,
          resource: new URL("/other/mcp", baseURL).href,
        })
      ).status,
    ).toBe(400)
    expect(
      (await requestToken({ ...exchange, code_verifier: random() })).status,
    ).toBe(400)
    const tokens = await readTokens(await requestToken(exchange))
    expect((await requestToken(exchange)).status).toBe(400)
    expect(
      (
        await requestToken({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: otherClient,
        })
      ).status,
    ).toBe(403)
    expect((await renew(tokens, "work:read work:act")).status).toBe(400)
    const renewed = await readTokens(await renew(tokens))
    expect(renewed.scope).toBe("work:read")
    const graphql = async (query: string, variables?: object) => {
      const response = await fetch(getEffectiveGraphqlEndpoint(), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${renewed.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
      })
      return response.json()
    }
    expect(await graphql("{ delegatedSession }")).toMatchObject({
      data: {
        delegatedSession: { delegation: { name: first.name, viewOnly: true } },
      },
    })
    expect(await graphql("{ settingsUserCount }")).toMatchObject({
      errors: [
        expect.objectContaining({
          extensions: expect.objectContaining({ code: "NotAuthorized" }),
        }),
      ],
    })
    expect(
      await graphql(
        "mutation($id: ID!) { completeTodoFromChat(todoId: $id, answers: {check: true}) { executionId } }",
        { id: todo },
      ),
    ).toMatchObject({
      errors: [
        expect.objectContaining({
          extensions: expect.objectContaining({ code: "NotAuthorized" }),
        }),
      ],
    })
    expect(await discover(first, renewed)).toContain(todo)
    const read = callTool(resource, renewed)
    expect(
      await (await read("inspect_todo_form", { todoId: todo })).json(),
    ).toMatchObject({
      result: {
        structuredContent: {
          fields: expect.arrayContaining([
            expect.objectContaining({
              name: "check",
              label: "I approve",
              required: true,
            }),
          ]),
          errors: expect.arrayContaining([
            expect.objectContaining({ field: "check" }),
          ]),
        },
      },
    })
    expect(
      await (
        await read("complete_todo", {
          todoId: todo,
          confirmed: true,
          answers: { check: true },
        })
      ).json(),
    ).toMatchObject({
      result: {
        isError: true,
        content: [{ text: "Unknown tool." }],
      },
    })
    expect(await discover(first, renewed)).toContain(todo)

    const otherUser = await signInPersona(
      passkeyUser,
      baseURL,
      "employee-2@example.com",
      true,
    )
    const otherExchange = await first.authorizeClient({
      browserPage: otherUser.page,
    })
    const otherTokens = await readTokens(await requestToken(otherExchange))
    expect(await discover(first, otherTokens)).not.toContain(todo)
    const otherActingClient = await connect({
      page: otherUser.page,
      baseURL,
      choice: "View and act",
    })
    const otherActing = callTool(
      otherActingClient.resource,
      await readTokens(
        await otherActingClient.requestToken(otherActingClient.exchange),
      ),
    )
    for (const name of ["inspect_todo_form", "complete_todo"]) {
      expect(
        await (
          await otherActing(name, {
            todoId: todo,
            answers: { check: true },
            ...(name === "complete_todo" ? { confirmed: true } : {}),
          })
        ).json(),
      ).toMatchObject({
        result: {
          isError: true,
          content: [{ text: expect.stringContaining("did not authorize") }],
        },
      })
    }

    const second = await connect({
      page,
      baseURL,
      choice: "View and act",
      retryName: {
        collision: first.name,
        replacement: `${first.name} (second)`,
      },
    })
    const secondTokens = await readTokens(
      await second.requestToken(second.exchange),
    )
    const retired = await page.request.get("/connected-apps", {
      maxRedirects: 0,
    })
    expect(retired.status()).toBe(404)
    await page.goto("/")
    await page.getByTestId("header-profile-button").click()
    await page.getByRole("menuitem", { name: "Act on behalf" }).click()
    await expect(page).toHaveURL(new URL("/act-on-behalf", baseURL).href)
    const row = (name: string) =>
      page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name, exact: true }) })
    await expect(
      row(first.name).getByText("View work", { exact: true }),
    ).toBeVisible()
    await expect(
      page.getByText(otherActingClient.name, { exact: true }),
    ).toHaveCount(0)
    await row(first.name)
      .getByRole("button", { name: "Revoke", exact: true })
      .click()
    await row(first.name)
      .getByRole("button", { name: "Confirm revocation" })
      .click()
    await expect(
      row(first.name).getByText("Revoked", { exact: true }),
    ).toBeVisible()
    await expect(
      row(`${first.name} (second)`).getByText("Active", { exact: true }),
    ).toBeVisible()
    const list = { id: 1, method: "tools/list" }
    expect((await rpc(resource, tokens, list)).status).toBe(401)
    expect((await rpc(resource, renewed, list)).status).toBe(401)
    expect(await (await renew(renewed)).json()).toMatchObject({
      error: "invalid_grant",
    })
    const otherRenewed = await readTokens(await renew(otherTokens))
    expect((await rpc(resource, otherRenewed, list)).status).toBe(200)
    expect(await discover(second, secondTokens)).toContain(todo)
    const reconnected = await readTokens(
      await requestToken(await first.authorizeClient()),
    )
    expect(await discover(first, reconnected)).toContain(todo)
    expect((await rpc(resource, renewed, list)).status).toBe(401)
    await page.goto("/processes")
    await expect(
      page.getByRole("heading", { name: "Processes", exact: true }),
    ).toBeVisible()
  },
)

Then(
  "an acting MCP client completes that approval only after confirmation and recovers a lost reply",
  async ({ page, baseURL, scenarioState }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const { todoId } = journeyFor(scenarioState)
    const client = await connect({ page, baseURL, choice: "View and act" })
    const tokens = await readTokens(await client.requestToken(client.exchange))
    const act = callTool(client.resource, tokens)
    const submit = { todoId, confirmed: true, answers: { check: true } }
    expect(
      await (
        await act("complete_todo", { todoId, answers: submit.answers })
      ).json(),
    ).toMatchObject({
      result: {
        isError: true,
        content: [{ text: expect.stringContaining("explicit confirmation") }],
      },
    })

    const invalid = { todoId, confirmed: true, answers: { check: false } }
    expect(await (await act("complete_todo", invalid)).json()).toMatchObject({
      result: {
        isError: true,
        structuredContent: {
          status: "rejected",
          errors: expect.arrayContaining([
            expect.objectContaining({ field: "check" }),
          ]),
        },
      },
    })
    expect(await discover(client, tokens)).toContain(todoId)

    const lostReply = await act("complete_todo", submit)
    expect(lostReply.status).toBe(200)
    await lostReply.body?.cancel()
    expect(await discover(client, tokens)).not.toContain(todoId)
    expect(await (await act("complete_todo", invalid)).json()).toMatchObject({
      result: {
        isError: true,
        content: [{ text: expect.stringContaining("could not confirm") }],
      },
    })
    const recovered = await (await act("complete_todo", submit)).json()
    const receipt = Schema.decodeUnknownSync(
      Schema.Struct({
        result: Schema.Struct({
          structuredContent: Schema.Struct({
            status: Schema.Literal("completed"),
            executionUrl: Schema.String,
            executionId: Schema.String,
          }),
        }),
      }),
    )(recovered).result.structuredContent
    expect(new URL(receipt.executionUrl).pathname).toBe(
      `/executions/${receipt.executionId}`,
    )
    await page.goto("/to-dos")
  },
)

Then(
  "the SSO user can connect and renew a Delegation with its own lifetime",
  async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const client = await connect({
      page,
      baseURL,
      choice: "View and act",
      signIn: "Google",
    })
    const initial = await readTokens(await client.requestToken(client.exchange))
    expect(initial.expires_in).toBeGreaterThan(60)
    const renewed = await readTokens(await client.renew(initial))
    const list = { id: 1, method: "tools/list" }
    expect((await rpc(client.resource, renewed, list)).status).toBe(200)
    expect(renewed.scope).toBe(initial.scope)
  },
)

Then(
  "I can deny a blocked MCP request with its original state",
  async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const client = await prepareConnection({
      page,
      baseURL,
      choice: "View and act",
    })
    const { returned } = await client.visitConsent(denyBlockedConsent)
    expect(returned.searchParams.get("error")).toBe("access_denied")
    expect(returned.searchParams.has("code")).toBe(false)
  },
)

async function denyBlockedConsent(consent: Page) {
  await expect(consent.locator("form").getByRole("alert")).toContainText(
    policyDeniedMessage,
  )
  await expect(
    consent.getByRole("button", { name: "Allow access" }),
  ).toBeDisabled()
  await consent.getByLabel("Delegation name (required)").fill("")
  await consent.getByRole("button", { name: "Deny", exact: true }).click()
}

Then(
  "the cloud Backend reports the policy and ownership denials",
  async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const client = await prepareConnection({
      page,
      baseURL,
      choice: "View and act",
      signIn: "Google",
      googleAccount: "Continue as other user",
    })
    const { returned } = await client.visitConsent(denyBlockedConsent)
    expect(returned.searchParams.get("error")).toBe("access_denied")
    expect(returned.searchParams.has("code")).toBe(false)

    const bearer = (await page.context().cookies(baseURL)).find(
      ({ name }) => name === `access_token_${new URL(baseURL).port}`,
    )?.value
    if (!bearer) throw new Error("Controlled SSO session required")
    for (const reason of ["policy_denied", "owner_denied"] as const) {
      const endpoint = new URL("/delegations", getEffectiveGraphqlEndpoint())
      if (reason === "owner_denied")
        endpoint.searchParams.set("ownerUserId", "missing-owner")
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "private-connection-name",
          lifetimeDays: 7,
        }),
      })
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({
        error: "issuance_denied",
        reason,
      })
      expect(response.headers.get("x-request-id")).toMatch(/^[a-f0-9-]{36}$/)
    }
  },
)

Then(
  "a cloud Backend customer can use and revoke an MCP connection",
  async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const first = await connect({
      page,
      baseURL,
      choice: "View work",
      signIn: "Google",
    })
    const actingName = `${first.name} (acting)`
    const client = await connect({
      page,
      baseURL,
      choice: "View and act",
      retryName: { collision: first.name, replacement: actingName },
    })
    const tokens = await readTokens(await client.requestToken(client.exchange))
    expect(tokens.scope).toBe("work:read work:act")
    const call = await initializeMcp(client, tokens)
    expect(await call("list_my_todos", { page: 1 })).toMatchObject({
      result: { structuredContent: { nodes: [] } },
    })

    await page.goto("/act-on-behalf")
    const row = page.getByRole("article").filter({
      has: page.getByRole("heading", { name: actingName, exact: true }),
    })
    await expect(row.getByText("Active", { exact: true })).toBeVisible()
    await row.getByRole("button", { name: "Revoke", exact: true }).click()
    await row.getByRole("button", { name: "Confirm revocation" }).click()
    await expect(row.getByText("Revoked", { exact: true })).toBeVisible()
    expect(
      (await rpc(client.resource, tokens, { id: 1, method: "tools/list" }))
        .status,
    ).toBe(401)
  },
)

async function signInPersona(
  passkeyUser: (
    options: Omit<PasskeyUserOptions, "workerIndex">,
  ) => Promise<PasskeyUser>,
  baseURL: string,
  email: string,
  provisionOnly = false,
): Promise<PasskeyUser> {
  const account = dashboardAccount(baseURL, email)
  const user = await passkeyUser({
    baseURL,
    graphqlEndpoint: getEffectiveGraphqlEndpoint(),
    account: account.account,
    saveCredentials: account.save,
    invite: dashboardRegistrationLink,
    provisionOnly,
  })
  account.save(await user.virtualCredentials())
  return user
}

async function startPurchase(user: PasskeyUser): Promise<string> {
  const executionId = `pex-${randomUUID()}`
  const item = `MCP progress ${randomUUID()}`
  const start = () =>
    user.graphql(
      `
      mutation($item: String!, $executionId: ID!) {
        startFinancePurchaseRequest(
          input: {item: $item, value: "750"}, executionId: $executionId
        ) { executionId }
      }
    `,
      { item, executionId },
    )
  let result = await start()
  // Retry database failures in fixture setup with the same execution ID.
  for (const backoff of [100, 200, 400]) {
    if (!isPurchaseStartDatabaseError(result)) break
    await delay(backoff)
    result = await start()
  }
  expect(result).toMatchObject({
    data: { startFinancePurchaseRequest: { executionId } },
  })
  return executionId
}

Then(
  "only MCP delegations with Process State permission can read stored state",
  async ({ passkeyUser, baseURL }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const employee = await signInPersona(
      passkeyUser,
      baseURL,
      "employee@example.com",
    )
    const admin = await signInPersona(
      passkeyUser,
      baseURL,
      "mcp-abandon-admin@example.com",
    )
    const executionId = await startPurchase(employee)
    const missingId = `pex-${randomUUID()}`
    const read = await connectMcp({
      page: admin.page,
      baseURL,
      choice: "View work",
    })
    const act = await connectMcp({
      page: admin.page,
      baseURL,
      choice: "View and act",
    })
    for (const client of [read, act]) {
      expect(client.listing).toMatchObject({
        result: {
          tools: expect.arrayContaining([
            expect.objectContaining({
              name: "get_process_state",
              annotations: { readOnlyHint: true },
              inputSchema: expect.objectContaining({
                required: ["executionId"],
              }),
            }),
          ]),
        },
      })
    }

    const {
      data: { processStateForExecution: processState },
    } = Schema.decodeUnknownSync(
      Schema.Struct({
        data: Schema.Struct({ processStateForExecution: Schema.Unknown }),
      }),
    )(
      await admin.graphql(
        `query($executionId: ID!) { processStateForExecution(executionId: $executionId) }`,
        { executionId },
      ),
    )
    expect(processState).toMatchObject({ item: expect.any(String), value: 750 })
    const outcome = Schema.decodeUnknownSync(
      Schema.Struct({ result: Schema.Unknown }),
    )
    const state = async (id: string) =>
      outcome(await read("get_process_state", { executionId: id })).result
    expect(await state(executionId)).toEqual(
      expect.objectContaining({
        structuredContent: { executionId, processState },
      }),
    )

    const emptyId = `pex-${randomUUID()}`
    expect(
      await admin.graphql(
        `mutation($executionId: ID!) { startOperationsHelloSystemStart(executionId: $executionId) { executionId } }`,
        { executionId: emptyId },
      ),
    ).toMatchObject({
      data: { startOperationsHelloSystemStart: { executionId: emptyId } },
    })
    await expect
      .poll(() => state(emptyId))
      .toEqual(
        expect.objectContaining({
          structuredContent: { executionId: emptyId, processState: {} },
        }),
      )
    expect(await state(missingId)).toMatchObject({
      structuredContent: { executionId: missingId, status: "unavailable" },
    })
    for (const args of [{}, { executionId: "" }]) {
      expect(outcome(await read("get_process_state", args)).result).toEqual({
        isError: true,
        content: [{ type: "text", text: "Invalid tool arguments." }],
      })
    }

    const viewer = await connectMcp({
      page: employee.page,
      baseURL,
      choice: "View work",
    })
    const detail = outcome(
      await viewer("get_execution", { id: executionId }),
    ).result
    expect(detail).toMatchObject({ structuredContent: { id: executionId } })
    expect(detail).not.toHaveProperty("structuredContent.processState")
    const denied = outcome(
      await viewer("get_process_state", { executionId }),
    ).result
    expect(denied).toEqual({
      isError: true,
      content: [
        { type: "text", text: expect.stringContaining("Process State") },
      ],
    })
    expect(
      outcome(await viewer("get_process_state", { executionId: missingId }))
        .result,
    ).toEqual(denied)
  },
)

Then(
  "an acting Administrator MCP client can abandon a purchase Execution but view-only and Employee clients cannot",
  async ({ passkeyUser, baseURL }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const employee = await signInPersona(
      passkeyUser,
      baseURL,
      "employee@example.com",
    )
    const admin = await signInPersona(
      passkeyUser,
      baseURL,
      "mcp-abandon-admin@example.com",
    )
    const executionId = await startPurchase(employee)
    const args = {
      executionId,
      reason: "Purchase no longer needed",
      confirmed: true,
    }
    const abandonTool = expect.objectContaining({ name: "abandon_execution" })

    for (const client of [
      await connectMcp({
        page: employee.page,
        baseURL,
        choice: "View and act",
      }),
      await connectMcp({ page: admin.page, baseURL, choice: "View work" }),
    ]) {
      expect(client.listing).toMatchObject({
        result: { tools: expect.not.arrayContaining([abandonTool]) },
      })
      expect(await client("abandon_execution", args)).toMatchObject({
        result: {
          isError: true,
          content: [{ type: "text", text: "Unknown tool." }],
        },
      })
    }
    const acting = await connectMcp({
      page: admin.page,
      baseURL,
      choice: "View and act",
    })
    expect(acting.listing).toMatchObject({
      result: { tools: expect.arrayContaining([abandonTool]) },
    })
    await expect
      .poll(() => acting("get_execution", { id: executionId }))
      .toMatchObject({
        result: {
          structuredContent: {
            status: "Running",
            canAbandon: true,
            currentSteps: expect.arrayContaining([
              expect.objectContaining({
                name: "Approve purchase request",
                status: "Waiting",
              }),
            ]),
          },
        },
      })
    expect(await acting("abandon_execution", args)).toMatchObject({
      result: {
        structuredContent: {
          status: "abandoned",
          executionId,
          reason: args.reason,
          executionUrl: new URL(`/executions/${executionId}`, baseURL).href,
        },
      },
    })
    expect(await acting("get_execution", { id: executionId })).toMatchObject({
      result: { structuredContent: { status: "Abandoned", canAbandon: false } },
    })
    expect(
      await acting("list_executions", {
        processPath: "/finance/purchase-request",
        status: "Abandoned",
      }),
    ).toMatchObject({
      result: {
        structuredContent: {
          nodes: expect.arrayContaining([
            expect.objectContaining({ id: executionId }),
          ]),
        },
      },
    })
  },
)

Then(
  "read-only MCP clients can page and inspect only their visible purchase Executions",
  async ({ passkeyUser, baseURL }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const signIn = (email: string) => signInPersona(passkeyUser, baseURL, email)
    const owner = await signIn("employee@example.com")
    const other = await signIn("employee-2@example.com")
    const manager = await signInPersona(
      passkeyUser,
      baseURL,
      "finance-manager@example.com",
      true,
    )
    const first = await startPurchase(owner)
    const hidden = await startPurchase(other)
    const last = await startPurchase(owner)
    const filter = {
      processPath: "/finance/purchase-request",
      status: "Running",
    }

    {
      const call = await connectMcp({
        page: owner.page,
        baseURL,
        choice: "View work",
      })
      const list = async (args: object) =>
        Schema.decodeUnknownSync(Result)(await call("list_executions", args))
          .result.structuredContent
      expect(await list({ ...filter, page: 1, limit: 1 })).toEqual({
        nodes: [{ id: last }],
        hasNextPage: true,
      })
      expect((await list({ ...filter, page: 2, limit: 1 })).nodes).toEqual([
        { id: first },
      ])
      expect(
        (await list({ ...filter, status: "Completed" })).nodes,
      ).not.toContainEqual({ id: last })
      expect(
        (await list({ ...filter, processPath: "/hr/on-boarding" })).nodes,
      ).not.toContainEqual({ id: last })
      const outcome = Schema.decodeUnknownSync(
        Schema.Struct({ result: Schema.Record(Schema.String, Schema.Unknown) }),
      )
      const denied = outcome(await call("get_execution", { id: hidden })).result
      expect(denied).toMatchObject({ isError: true })
      expect(denied).toEqual(
        outcome(await call("get_execution", { id: randomUUID() })).result,
      )
      const detail = () => call("get_execution", { id: last })
      await expect.poll(detail).toMatchObject({
        result: {
          structuredContent: {
            id: last,
            status: "Running",
            currentSteps: [
              expect.objectContaining({
                name: "Approve purchase request",
                status: "Waiting",
              }),
            ],
            link: new URL(`/executions/${last}`, baseURL).href,
          },
        },
      })
      const todos = Schema.decodeUnknownSync(
        Schema.Struct({
          result: Schema.Struct({
            structuredContent: Schema.Struct({
              nodes: Schema.Array(
                Schema.Struct({ processExecutionId: Schema.String }),
              ),
            }),
          }),
        }),
      )(await call("list_my_todos"))
      expect(todos.result.structuredContent.nodes).not.toContainEqual({
        processExecutionId: last,
      })
      expect(
        await owner.graphql(
          `query($id: ID!) { execution(id: $id) { canAbandonExecution canRestartExecution } }`,
          { id: last },
        ),
      ).toMatchObject({
        data: {
          execution: {
            canAbandonExecution: false,
            canRestartExecution: false,
          },
        },
      })
    }

    {
      const call = await connectMcp({
        page: manager.page,
        baseURL,
        choice: "View work",
      })
      dashboardAccount(baseURL, manager.email).save(
        await manager.virtualCredentials(),
      )
      const detail = () => call("get_execution", { id: hidden })
      await expect.poll(detail).toMatchObject({
        result: {
          structuredContent: {
            id: hidden,
            status: "Running",
            timeline: expect.arrayContaining([
              expect.objectContaining({
                name: "Submit purchase request",
                status: "Completed",
                completedAt: expect.any(String),
              }),
              expect.objectContaining({
                name: "Approve purchase request",
                status: "Waiting",
                startedAt: expect.any(String),
              }),
            ]),
          },
        },
      })
      expect(await call("list_executions", filter)).toMatchObject({
        result: {
          structuredContent: {
            nodes: expect.arrayContaining([
              expect.objectContaining({ id: hidden }),
            ]),
          },
        },
      })
    }
  },
)

Then(
  "a read-only MCP client reports the parallel onboarding Steps without an estimate",
  async ({ page, baseURL, scenarioState }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const id = Schema.decodeUnknownSync(Schema.String)(
      scenarioState.get("withoutWaitingExecution"),
    )
    const call = await connectMcp({
      page,
      baseURL,
      choice: "View work",
    })
    const detail = () => call("get_execution", { id })
    const result = Schema.Struct({
      result: Schema.Struct({
        structuredContent: Schema.Record(Schema.String, Schema.Unknown),
      }),
    })
    await expect.poll(detail).toMatchObject({
      result: {
        structuredContent: {
          id,
          currentSteps: expect.arrayContaining([
            expect.objectContaining({
              name: "Assign a desk/office",
              status: "Waiting",
            }),
            expect.objectContaining({
              name: "Assign ID badge",
              status: "Waiting",
            }),
          ]),
        },
      },
    })
    expect(
      Schema.decodeUnknownSync(result)(await detail()).result.structuredContent,
    ).not.toHaveProperty("estimatedCompletionAt")
  },
)

async function connectProcessTools(options: Parameters<typeof connect>[0]) {
  return connectMcpTransport({
    ...options,
    clientLabel: "MCP Process Start Test",
  })
}

Then(
  "MCP can inspect, start and recover an authorised Process without duplicating it",
  async ({ page, passkeyUser, baseURL }) => {
    if (!baseURL) throw new Error("Dashboard URL required")
    const view = await connectProcessTools({
      page,
      baseURL,
      choice: "View work",
    })
    const read = async (
      call: Awaited<ReturnType<typeof connectProcessTools>>,
      name: string,
      args: object,
    ) => (await call(name, args)).json()
    const catalog = Schema.decodeUnknownSync(
      Schema.Struct({
        result: Schema.Struct({
          structuredContent: Schema.Struct({
            nodes: Schema.Array(
              Schema.Struct({ path: Schema.String, name: Schema.String }),
            ),
            hasNextPage: Schema.Boolean,
          }),
        }),
      }),
    )(await read(view, "list_startable_processes", {})).result.structuredContent
    expect(catalog.hasNextPage).toBe(false)
    const processPath = catalog.nodes.find(
      (node) => node.name === "Start Request Demo",
    )?.path
    expect(processPath).toBeDefined()
    expect(catalog.nodes.map((node) => node.name)).not.toContain(
      "Hello System Start",
    )

    const form = async (input: object) =>
      read(view, "get_process_start_form", { processPath, input })
    await expect(form({})).resolves.toMatchObject({
      result: {
        structuredContent: {
          defaultValues: { kind: "standard" },
          fields: [
            expect.objectContaining({
              path: ["kind"],
              label: "Request type",
              choices: expect.arrayContaining([
                { value: "exception", label: "Exception request" },
              ]),
            }),
          ],
          errors: [],
        },
      },
    })
    await expect(form({ kind: "exception" })).resolves.toMatchObject({
      result: {
        structuredContent: {
          fields: expect.arrayContaining([
            expect.objectContaining({ path: ["reason"], required: true }),
          ]),
          errors: [expect.objectContaining({ field: "reason" })],
        },
      },
    })

    const executionId = `pex-${randomUUID()}`
    const submission = {
      processPath,
      executionId,
      input: { kind: "exception", reason: "MCP journey" },
    }
    await expect(
      read(view, "start_process", { ...submission, confirmed: true }),
    ).resolves.toMatchObject({
      result: { isError: true },
    })
    const act = await connectProcessTools({
      page,
      baseURL,
      choice: "View and act",
    })
    await expect(read(act, "start_process", submission)).resolves.toMatchObject(
      { result: { isError: true } },
    )
    await expect(
      read(act, "start_process", { ...submission, input: {}, confirmed: true }),
    ).resolves.toMatchObject({
      result: {
        structuredContent: {
          status: "confirmation_required",
          defaultValues: { kind: "standard" },
          unconfirmedDefaults: ["kind"],
        },
      },
    })
    const forbiddenPath = "/operations/hello-system-start"
    await expect(
      read(act, "start_process", {
        ...submission,
        processPath: forbiddenPath,
        input: {},
        confirmed: true,
      }),
    ).resolves.toMatchObject({
      result: { isError: true },
    })
    await expect(
      read(act, "start_process", {
        ...submission,
        input: { kind: "exception" },
        confirmed: true,
      }),
    ).resolves.toMatchObject({
      result: {
        structuredContent: {
          status: "invalid",
          errors: [expect.objectContaining({ field: "reason" })],
        },
      },
    })
    for (const kind of ["region", "optional-region"]) {
      await expect(
        read(act, "start_process", {
          ...submission,
          input: { kind },
          confirmed: true,
        }),
      ).resolves.toMatchObject({
        result: {
          structuredContent: {
            status: "dashboard_required",
            dashboardUrl: `${baseURL}/processes/start${processPath}/Request`,
          },
        },
      })
    }
    await expect(
      read(act, "start_process", {
        ...submission,
        input: { kind: "items" },
        confirmed: true,
      }),
    ).resolves.toMatchObject({
      result: {
        structuredContent: {
          status: "dashboard_required",
          dashboardUrl: `${baseURL}/processes/start${processPath}/Request`,
        },
      },
    })
    await expect(
      read(act, "start_process", {
        ...submission,
        input: { kind: "attachment" },
        confirmed: true,
      }),
    ).resolves.toMatchObject({
      result: { structuredContent: { status: "dashboard_required" } },
    })
    await expect(
      read(act, "start_process", {
        ...submission,
        input: { kind: "attachment", attachment: "invented-file-id" },
        confirmed: true,
      }),
    ).resolves.toMatchObject({
      result: {
        structuredContent: {
          status: "dashboard_required",
          dashboardUrl: `${baseURL}/processes/start${processPath}/Request`,
        },
      },
    })

    const executions = async () => {
      const response = await page.request.post(getEffectiveGraphqlEndpoint(), {
        headers: { Origin: new URL(baseURL).origin },
        data: {
          query:
            "query($path: String!) { executions(processPath: $path) { nodes { id } hasNextPage } }",
          variables: { path: processPath },
        },
      })
      const result = await response.json()
      expect(result).not.toHaveProperty("errors")
      return Schema.decodeUnknownSync(
        Schema.Struct({
          data: Schema.Struct({
            executions: Schema.Struct({
              nodes: Schema.Array(Schema.Struct({ id: Schema.String })),
              hasNextPage: Schema.Boolean,
            }),
          }),
        }),
      )(result).data.executions
    }
    const other = await passkeyUser({
      baseURL,
      graphqlEndpoint: getEffectiveGraphqlEndpoint(),
      account: { kind: "register", email: "mcp-start-peer@example.com" },
      invite: dashboardRegistrationLink,
    })
    const otherAct = await connectProcessTools({
      page: other.page,
      baseURL,
      choice: "View and act",
    })
    expect(await executions()).toMatchObject({ nodes: [], hasNextPage: false })

    // The transport receives headers but drops the body without giving the
    // client the tool result. The client kept the ID and answers before POST.
    const lost = await act("start_process", { ...submission, confirmed: true })
    expect(lost.ok).toBe(true)
    await lost.body?.cancel()
    expect(await executions()).toEqual({
      nodes: [{ id: executionId }],
      hasNextPage: false,
    })

    await expect(
      read(act, "recover_process_start", {
        ...submission,
        input: { kind: "exception", reason: "Different answers" },
      }),
    ).resolves.toMatchObject({
      result: { structuredContent: { status: "unknown" } },
    })
    await expect(
      read(otherAct, "recover_process_start", submission),
    ).resolves.toMatchObject({
      result: { structuredContent: { status: "unknown" } },
    })
    await expect(
      read(act, "recover_process_start", {
        ...submission,
        processPath: processPath?.replace(/^\//, ""),
      }),
    ).resolves.toMatchObject({
      result: {
        structuredContent: {
          status: "started",
          executionId,
          executionUrl: `${baseURL}/executions/${executionId}`,
        },
      },
    })
    expect(await executions()).toEqual({
      nodes: [{ id: executionId }],
      hasNextPage: false,
    })
  },
)
