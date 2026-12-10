import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import {
  type Page,
  type Request,
  type WebSocketRoute,
  expect,
} from "@playwright/test"
import { signInWithControlledProvider } from "./controlled-sso"
import { Given, Then, When } from "./fixtures"
import { runSchoolFixtureSql } from "./school-fixture-database"

const listUrl = "/lists/key-register?filter=unassigned&sort=keyType&dir=asc"
const keyCell = (page: Page, label: string) =>
  page.getByRole("cell", { name: label, exact: true })
const isListQuery = (request: Request) =>
  request.method() === "POST" &&
  (request.postData()?.includes("query ListData") ?? false)
const renameKeyWithoutHint = (id: string, label: string) =>
  runSchoolFixtureSql(
    `const [id, label] = args;
     yield* db.unsafe("UPDATE key_register_key SET key_number = ? WHERE id = ?", [label, id]);`,
    [id, label],
  )

Given("two synthetic unassigned Keys", async ({ scenarioState }) => {
  const hostedKey = process.env["SCHOOL_HOSTED_E2E_KEY"]
  if (hostedKey !== undefined) {
    if (
      !/^E2E-[a-zA-Z0-9-]+$/.test(hostedKey) ||
      !process.env["BASE_URL"]?.startsWith("https://") ||
      !process.env["SCHOOL_HOSTED_E2E_VIEWER_STATE"] ||
      !process.env["SCHOOL_HOSTED_E2E_ACTOR_STATE"]
    )
      throw new Error(
        "Hosted School checks require an HTTPS target, a synthetic E2E Key and two signed-in browser states",
      )
    scenarioState.set("key", hostedKey)
    return
  }
  const key = `E2E-${randomUUID()}`
  scenarioState.set("key", key)
  runSchoolFixtureSql(
    `
    const [key] = args;
    const insertKey = "INSERT INTO key_register_key (id, key_number, status, key_type) VALUES (?, ?, 'unassigned', ?)";
    yield* db.unsafe(insertKey, [key, key, "A"]);
    yield* db.unsafe(insertKey, [key + "-spare", key + "-spare", "Z"]);
    `,
    [key],
  )
})

Given("I am watching the unassigned Keys", async ({ page, scenarioState }) => {
  const key = String(scenarioState.get("key"))
  const viewerState = process.env["SCHOOL_HOSTED_E2E_VIEWER_STATE"]
  if (viewerState && process.env["SCHOOL_HOSTED_E2E_KEY"]) {
    const context = page.context()
    const storage: Awaited<ReturnType<typeof context.storageState>> =
      JSON.parse(await readFile(viewerState, "utf8"))
    await context.addCookies(storage.cookies)
    const presence = page.waitForResponse(
      (response) =>
        response.ok() &&
        new URL(response.url()).pathname === "/event" &&
        response.request().postData()?.includes("/presence/todo/") === true,
    )
    page.on("websocket", (socket) => {
      socket.on("framereceived", ({ payload }) => {
        if (
          String(payload).includes("listRefresh") &&
          String(payload).includes("/key-register")
        )
          scenarioState.set("receivedHostedHint", true)
      })
    })
    await page.goto(listUrl)
    expect((await (await presence).json()).failed ?? []).toEqual([])
  } else {
    let listQueries = 0
    page.on("request", (request) => {
      if (isListQuery(request)) listQueries++
    })
    scenarioState.set("listQueryCount", () => listQueries)
    // Observe the outgoing subscription before the other user's write.
    const subscribed = Promise.withResolvers<void>()
    const hint = Promise.withResolvers<void>()
    page.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        if (String(payload).includes("subscription ListRefresh"))
          subscribed.resolve()
      })
      socket.on("framereceived", ({ payload }) => {
        if (String(payload).includes('"listRefresh":true')) hint.resolve()
      })
    })
    scenarioState.set("listHint", hint.promise)
    await signInWithControlledProvider(page, "Continue as test user")
    await page.goto(listUrl)
    await subscribed.promise
  }
  await expect(keyCell(page, key)).toBeVisible()
  await expect(keyCell(page, `${key}-spare`)).toBeVisible()
  scenarioState.set(
    "listDocument",
    await page.evaluate(() => performance.timeOrigin),
  )
})

Given(
  "I have an unsaved edit open for the spare Key",
  async ({ page, scenarioState }) => {
    const key = String(scenarioState.get("key"))
    await keyCell(page, `${key}-spare`).click()
    const draft = page
      .getByRole("dialog")
      .getByRole("textbox", { name: "Key Type", exact: true })
    await draft.fill("Unsaved draft")
    await expect(draft).toBeFocused()
  },
)

When(
  "another user assigns one of the Keys through a Key Request",
  async ({ browser, baseURL, scenarioState }) => {
    const key = String(scenarioState.get("key"))
    if (!baseURL) throw new Error("Expected a disposable School Dashboard URL")
    const storageState = process.env["SCHOOL_HOSTED_E2E_KEY"]
      ? process.env["SCHOOL_HOSTED_E2E_ACTOR_STATE"]
      : undefined
    const context = await browser.newContext({
      baseURL,
      ...(storageState ? { storageState } : {}),
    })
    try {
      const actor = await context.newPage()
      const reason = `${key} ${randomUUID()}`
      if (!storageState)
        await signInWithControlledProvider(actor, "Continue as other user")
      await actor.goto("/processes/start/key-request/Request")
      await actor
        .getByRole("textbox", { name: "Reason", exact: true })
        .fill(reason)
      await actor.getByRole("button", { name: "Submit", exact: true }).click()
      await expect(actor).toHaveURL(/\/executions\/|\/processes$/, {
        timeout: 15_000,
      })
      await actor.goto("/to-dos")
      const task = actor.locator("article").filter({ hasText: reason })
      await task.getByRole("link", { name: "View", exact: true }).click()
      await actor
        .getByRole("combobox", { name: "Unassigned key", exact: true })
        .fill(key)
      await actor
        .getByRole("option", { name: new RegExp(`${key}(?!-spare)`) })
        .click()
      const [completion] = await Promise.all([
        actor.waitForResponse(
          (response) =>
            response
              .request()
              .postData()
              ?.includes("completeKeyRequestCheckSuitableKey") === true,
        ),
        actor.getByRole("button", { name: "Done", exact: true }).click(),
      ])
      expect(completion.ok()).toBe(true)
      expect(
        (await completion.json()).data?.completeKeyRequestCheckSuitableKey,
      ).toHaveProperty("executionId")
      await expect(
        actor.getByRole("button", { name: "Done", exact: true }),
      ).toHaveCount(0)
    } finally {
      await context.close()
    }
  },
)

Then(
  "the hint leaves the unsaved edit and focus alone until I close it",
  async ({ page, scenarioState }) => {
    await scenarioState.get("listHint")
    const nextQuery = page.waitForRequest(isListQuery, { timeout: 2_000 })
    await expect(nextQuery).rejects.toThrow("Timeout")
    const queryCount = scenarioState.get("listQueryCount")
    if (typeof queryCount !== "function")
      throw new Error("Missing List query observer")
    expect(queryCount()).toBe(0)
    const dialog = page.getByRole("dialog")
    const draft = dialog.getByRole("textbox", { name: "Key Type", exact: true })
    await expect(draft).toHaveValue("Unsaved draft")
    await expect(draft).toBeFocused()
    await dialog.getByRole("button", { name: "Close", exact: true }).click()
  },
)

Then(
  "only the still unassigned Key remains without navigation",
  async ({ page, scenarioState }) => {
    const key = String(scenarioState.get("key"))
    if (process.env["SCHOOL_HOSTED_E2E_KEY"])
      await expect
        .poll(() => scenarioState.get("receivedHostedHint"), {
          message: "The viewer received the Key Register hint through AppSync",
          timeout: 15_000,
        })
        .toBe(true)
    await expect(keyCell(page, `${key}-spare`)).toBeVisible()
    await expect(keyCell(page, key)).toHaveCount(0)
    await expect(page).toHaveURL(listUrl)
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(
      scenarioState.get("listDocument"),
    )
  },
)

Then(
  "closing the editor catches up even without a hint",
  async ({ page, scenarioState }) => {
    const key = String(scenarioState.get("key"))
    const updated = `${key}-renamed`
    const queryCount = scenarioState.get("listQueryCount")
    if (typeof queryCount !== "function")
      throw new Error("Missing List query observer")
    const before = queryCount()

    // Write through the disposable database fixture, outside managed hint delivery.
    renameKeyWithoutHint(`${key}-spare`, updated)
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Close", exact: true })
      .click()
    await expect(keyCell(page, updated)).toBeVisible()
    await expect(page).toHaveURL(listUrl)
    expect(queryCount()).toBe(before + 1)
  },
)

Then(
  "watched refreshes coalesce and catch up without losing the List view",
  async ({ page, scenarioState }) => {
    const key = String(scenarioState.get("key"))
    const url = `/lists/key-register?filter=${key}&sort=keyType&dir=asc&limit=1`
    let subscription: { socket: WebSocketRoute; id: string } | undefined
    // Keep the real local connection; deliver controlled bursts to the List's
    // subscription independently of write and network timing.
    await page.routeWebSocket(/\/graphql(?:\?.*)?$/, (socket) => {
      const server = socket.connectToServer()
      socket.onMessage((message) => {
        if (String(message).includes("subscription ListRefresh")) {
          const payload: unknown = JSON.parse(String(message))
          if (
            typeof payload === "object" &&
            payload &&
            "id" in payload &&
            typeof payload.id === "string"
          ) {
            subscription = { socket, id: payload.id }
          }
        }
        server.send(message)
      })
    })
    const sendHint = () => {
      if (!subscription) throw new Error("List subscription not started")
      subscription.socket.send(
        JSON.stringify({
          id: subscription.id,
          type: "next",
          payload: { data: { listRefresh: true } },
        }),
      )
    }
    const setVisibility = (hidden: boolean) =>
      page.evaluate((value) => {
        Object.defineProperties(document, {
          hidden: { configurable: true, value },
          visibilityState: {
            configurable: true,
            value: value ? "hidden" : "visible",
          },
        })
        document.dispatchEvent(new Event("visibilitychange"))
      }, hidden)

    await signInWithControlledProvider(page, "Continue as test user")
    await page.goto(`${url}&page=2`)
    await expect(keyCell(page, `${key}-spare`)).toBeVisible()
    await expect.poll(() => subscription?.id).toBeTruthy()
    const sort = page.getByRole("button", { name: /^Key Type/ })
    await sort.focus()

    let requests = 0
    const holdListQuery = () => ({
      response: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
    })
    const firstQuery = holdListQuery()
    let nextHeldQuery: ReturnType<typeof holdListQuery> | undefined = firstQuery
    await page.route("**/graphql", async (route) => {
      if (!isListQuery(route.request())) return route.continue()
      requests++
      const held = nextHeldQuery
      if (!held) return route.continue()
      nextHeldQuery = undefined
      const response = await route.fetch()
      held.response.resolve()
      await held.release.promise
      await route.fulfill({ response })
    })
    const burst = setInterval(sendHint, 40)
    try {
      // A continuous burst must make progress before the hints stop.
      await expect.poll(() => requests).toBe(1)
      clearInterval(burst)
      await firstQuery.response.promise
      await expect(keyCell(page, `${key}-spare`)).toBeVisible()
      await expect(sort).toBeFocused()
      await expect(page).toHaveURL(`${url}&page=2`)

      renameKeyWithoutHint(`${key}-spare`, `outside-filter-${randomUUID()}`)
      for (let hint = 0; hint < 5; hint++) sendHint()
      // The late hints wait for the held query instead of starting parallel work.
      const overlap = page.waitForRequest(isListQuery, { timeout: 2_000 })
      await expect(overlap).rejects.toThrow("Timeout")
      expect(requests).toBe(1)
    } finally {
      clearInterval(burst)
      firstQuery.release.resolve()
    }
    await expect(keyCell(page, key)).toBeVisible()
    await expect(page).toHaveURL(`${url}&page=1`)
    await expect(sort).toBeFocused()
    expect(requests).toBe(2)

    await setVisibility(true)
    renameKeyWithoutHint(key, `${key}-visible`)
    sendHint()
    const hiddenQuery = page.waitForRequest(isListQuery, { timeout: 2_000 })
    await expect(hiddenQuery).rejects.toThrow("Timeout")
    expect(requests).toBe(2)
    await setVisibility(false)
    await expect(keyCell(page, `${key}-visible`)).toBeVisible()
    expect(requests).toBe(3)

    renameKeyWithoutHint(key, `${key}-focused`)
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await expect(keyCell(page, `${key}-focused`)).toBeVisible()
    expect(requests).toBe(4)

    renameKeyWithoutHint(key, `${key}-reconnected`)
    if (!subscription) throw new Error("List subscription not started")
    subscription.socket.close({ code: 1012 })
    await expect(keyCell(page, `${key}-reconnected`)).toBeVisible({
      timeout: 12_000,
    })
    expect(requests).toBe(5)
    await expect(page).toHaveURL(`${url}&page=1`)
    await expect(sort).toBeFocused()

    renameKeyWithoutHint(key, `${key}-manual`)
    await page
      .getByRole("button", { name: "Refresh list", exact: true })
      .click()
    await expect(keyCell(page, `${key}-manual`)).toBeVisible()
    await expect(page).toHaveURL(`${url}&page=1`)

    renameKeyWithoutHint(`${key}-spare`, `${key}-spare`)
    await page.goto(`${url}&page=1`)
    await expect(keyCell(page, `${key}-manual`)).toBeVisible()
    await page.getByRole("button", { name: "Next", exact: true }).click()
    await expect(keyCell(page, `${key}-spare`)).toBeVisible()
    await expect(page).toHaveURL(`${url}&page=2`)
    const pageTwoQuery = holdListQuery()
    nextHeldQuery = pageTwoQuery
    try {
      sendHint()
      await pageTwoQuery.response.promise
      renameKeyWithoutHint(key, `${key}-after-back`)
      await page.goBack()
      await expect(page).toHaveURL(`${url}&page=1`)
      await expect(keyCell(page, `${key}-manual`)).toBeVisible()
    } finally {
      pageTwoQuery.release.resolve()
    }
    await expect(keyCell(page, `${key}-after-back`)).toBeVisible()
    await expect(page).toHaveURL(`${url}&page=1`)
  },
)
