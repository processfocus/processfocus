import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFileSync, realpathSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { type Page, expect } from "@playwright/test"
import { Schema } from "effect"
import { createBdd } from "playwright-bdd"
import { getEffectiveGraphqlEndpoint } from "@pf/frontend-endpoints/port-files"
import { Given, Then, When, appDialog, test } from "./fixtures"

const { After } = createBdd(test)
const demoForms = "src/forms/org-forms.ts"
const demoOrdersList = "src/lists/purchase-orders.ts"

const liveOrg = (state: Map<string, unknown>): string => {
  const org = state.get("liveOrg")
  if (typeof org !== "string") throw new Error("Missing disposable watched org")
  return org
}

const saveAndWaitForGraphql = async (org: string, save: () => void) => {
  const ready = join(org, ".processfocus/local-graphql/ready.json")
  const previous = readFileSync(ready, "utf8")
  save()
  await expect
    .poll(() => readFileSync(ready, "utf8"), {
      message: "GraphQL is ready for the saved organisation",
      timeout: 30_000,
    })
    .not.toBe(previous)
}

Given("I can edit the disposable watched organisation", ({ scenarioState }) => {
  const file = process.env["FRONTEND_E2E_LIVE_ORG_FILE"]
  test.skip(!file, "Requires the suite-owned watched demo organisation")
  if (!file) return
  const org = realpathSync(readFileSync(file, "utf8"))
  if (
    dirname(org) !== realpathSync(dirname(file)) ||
    !basename(org).startsWith("pf-temp-org-demo-")
  ) {
    throw new Error("Expected the suite's disposable demo copy")
  }
  const sources = new Map(
    ["src/org.ts", demoForms, demoOrdersList, "cedar/ci.cedar"].map((file) => {
      const path = join(org, file)
      return [path, readFileSync(path, "utf8")]
    }),
  )
  scenarioState.set("liveOrg", org)
  scenarioState.set("restoreLiveOrg", async () => {
    const edited = [...sources].filter(
      ([path, original]) => readFileSync(path, "utf8") !== original,
    )
    if (edited.length === 0) return
    await saveAndWaitForGraphql(org, () => {
      for (const [path, content] of edited) writeFileSync(path, content)
    })
  })
})

After({ tags: "@live-browser-forms" }, async ({ scenarioState }) => {
  const restore = scenarioState.get("restoreLiveOrg")
  if (typeof restore === "function") await restore()
})

const editSource = (
  org: string,
  file: string,
  edit: (source: string) => string,
) => {
  const path = join(org, file)
  const source = readFileSync(path, "utf8")
  const edited = edit(source)
  expect(edited).not.toBe(source)
  writeFileSync(path, edited)
}

const catalogProbe = `
import { Form, NodeStep, Process } from "@pf/process"
const catalogProbe = new Process(org, "live-catalog-probe", {
  name: "Live Catalog Probe",
  purpose: "Exercise local catalogue updates",
})
catalogProbe
  .start(new Form(catalogProbe, "Start", { role: employee, form: () => ({}) }))
  .next(new NodeStep(catalogProbe, "Finish", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  }))
  .end()
`

const graphql = async <S extends Schema.ConstraintDecoder<unknown>>(
  page: Page,
  query: string,
  data: S,
  variables?: Record<string, unknown>,
) => {
  const cookie = (await page.context().cookies()).find(({ name }) =>
    name.startsWith("access_token"),
  )
  if (!cookie) throw new Error("Missing Dashboard access cookie")
  const response = await page.request.post(getEffectiveGraphqlEndpoint(), {
    headers: { Authorization: `Bearer ${cookie.value}` },
    data: { query, variables },
  })
  const body = Schema.decodeUnknownSync(
    Schema.Struct({
      errors: Schema.optional(Schema.Unknown),
      data: Schema.optional(Schema.Unknown),
    }),
  )(await response.json())
  expect(body.errors).toBeUndefined()
  expect(response.ok()).toBe(true)
  return Schema.decodeUnknownSync(data)(body.data)
}

const executionStatus = Schema.Struct({
  execution: Schema.NullOr(Schema.Struct({ status: Schema.String })),
})

When("I save a catalog test Process", async ({ scenarioState }) => {
  const org = liveOrg(scenarioState)
  await saveAndWaitForGraphql(org, () =>
    editSource(org, "src/org.ts", (source) => source + catalogProbe),
  )
})

When(
  "I complete an execution of the catalog test Process",
  async ({ page, scenarioState }) => {
    const data = await graphql(
      page,
      "mutation { startLiveCatalogProbe { executionId } }",
      Schema.Struct({
        startLiveCatalogProbe: Schema.Struct({ executionId: Schema.String }),
      }),
    )
    const id = data.startLiveCatalogProbe.executionId
    expect(id).toBeTruthy()
    scenarioState.set("catalogProbeExecutionId", id)
    await expect
      .poll(
        () =>
          graphql(
            page,
            "query($id: ID!) { execution(id: $id) { status } }",
            executionStatus,
            { id },
          ),
        { timeout: 20_000 },
      )
      .toEqual({ execution: { status: "Completed" } })
  },
)

When(
  "I remove the catalog test Process while the catalog is open",
  async ({ page, scenarioState }) => {
    const org = liveOrg(scenarioState)
    scenarioState.set(
      "catalogTimeOrigin",
      await page.evaluate(() => performance.timeOrigin),
    )
    await saveAndWaitForGraphql(org, () =>
      editSource(org, "src/org.ts", (source) =>
        source.replace(catalogProbe, ""),
      ),
    )
  },
)

Then(
  "the open catalog and GraphQL should omit the removed Process",
  async ({ page, scenarioState }) => {
    const data = await graphql(
      page,
      '{ processes(processPath: "/live-catalog-probe") { nodes { path } } }',
      Schema.Struct({
        processes: Schema.Struct({
          nodes: Schema.Array(Schema.Struct({ path: Schema.String })),
        }),
      }),
    )
    expect(data.processes.nodes).toEqual([])
    await expect(
      page.getByRole("heading", { name: "Live Catalog Probe", exact: true }),
    ).toHaveCount(0, { timeout: 15_000 })
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(
      scenarioState.get("catalogTimeOrigin"),
    )
  },
)

Then(
  "the completed execution of the removed Process should still be available",
  async ({ page, scenarioState }) => {
    expect(
      await graphql(
        page,
        "query($id: ID!) { execution(id: $id) { status } }",
        executionStatus,
        { id: scenarioState.get("catalogProbeExecutionId") },
      ),
    ).toEqual({ execution: { status: "Completed" } })
  },
)

const brokenCatalogProbe = "const brokenCatalogProbe ="

When("I save a syntax error in the organisation", ({ scenarioState }) => {
  editSource(
    liveOrg(scenarioState),
    "src/org.ts",
    (source) => `${source}\n${brokenCatalogProbe}\n`,
  )
})

Then("the Dashboard should show the failed import", async ({ page }) => {
  await expect(
    page.getByText("Organisation import failed", { exact: true }),
  ).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/Unexpected end of file/i)).toBeVisible()
})

When("I correct the organisation save", async ({ page, scenarioState }) => {
  const org = liveOrg(scenarioState)
  scenarioState.set(
    "catalogTimeOrigin",
    await page.evaluate(() => performance.timeOrigin),
  )
  await saveAndWaitForGraphql(org, () =>
    editSource(org, "src/org.ts", (source) =>
      source
        .replace(brokenCatalogProbe, "")
        .replace('"live-catalog-probe"', '"recovered-catalog-probe"')
        .replace("Live Catalog Probe", "Recovered Catalog Probe"),
    ),
  )
})

Then("the Dashboard should clear the failed import", async ({ page }) => {
  await expect(
    page.getByText("Organisation import failed", { exact: true }),
  ).toHaveCount(0, { timeout: 15_000 })
})

When(
  "I save a new form-first process and a List create form",
  ({ scenarioState }) => {
    const org = liveOrg(scenarioState)
    editSource(
      org,
      demoForms,
      (source) => `${source}
export const liveRequest = ES.Struct({
  subject: ES.String.annotate({ title: "Live subject" }),
})

export const liveOrderCreate = ES.Struct({
  item: ES.String.annotate({ title: "Order item" }),
  price: ES.NumberFromString.annotate({ title: "Price" }),
})
`,
    )
    editSource(
      org,
      "cedar/ci.cedar",
      (source) => `${source}
permit (
    principal == PF::ProviderUser::"ci@example.com",
    action in [PF::Action::"create", PF::Action::"update"],
    resource == PF::List::"/purchase-orders"
);
`,
    )
    editSource(org, demoOrdersList, (source) =>
      source
        .replace(
          'import { purchaseOrdersForm } from "../forms/org-forms"',
          'import { liveOrderCreate, purchaseOrdersForm } from "../forms/org-forms"',
        )
        .replace(
          "    form: () => purchaseOrdersForm.fields,",
          `    create: {
      form: () => liveOrderCreate.fields,
      browser: { entrypoint: "${demoForms}", exportName: "liveOrderCreate" },
      submit: (input) => Effect.gen(function* () {
        const ops = yield* DemoOperations
        return yield* ops.createPurchaseOrder(input)
      }).pipe(Effect.orDie),
    },
    form: () => purchaseOrdersForm.fields,`,
        ),
    )
    editSource(
      org,
      "src/org.ts",
      (source) => `${source}
import { Form, Process } from "@pf/process"
import { liveRequest } from "./forms/org-forms"

const liveProcess = new Process(org, "live-form-request", {
  name: "Live Form Request",
  purpose: "Exercise form changes in the running Dashboard",
})
const liveRequestForm = {
  purpose: "Capture details of a live request",
  form: liveRequest,
  browser: { entrypoint: "${demoForms}", exportName: "liveRequest" },
  role: employee,
}
liveProcess
  .start(new Form(liveProcess, "Request", liveRequestForm))
  .next(new Form(liveProcess, "Review live request", liveRequestForm))
  .end()
`,
    )
  },
)

When(
  "I save edits to the shared process and List forms",
  async ({ scenarioState }) => {
    const org = liveOrg(scenarioState)
    await saveAndWaitForGraphql(org, () => {
      editSource(org, demoForms, (source) =>
        source
          .replace('title: "Order item"', 'title: "New order item"')
          .replace('title: "Item"', 'title: "Edit order item"')
          .replace(
            'subject: ES.String.annotate({ title: "Live subject" }),',
            `subject: ES.String.annotate({ title: "Live subject" }),
  detail: ES.String.annotate({ title: "Live detail" }),`,
          ),
      )
    })
  },
)

const field = (page: Page, name: string) =>
  page.getByLabel(name, { exact: true })

When(
  "I fill the form field {string} with {string}",
  async ({ page }, name: string, value: string) => {
    await field(page, name).fill(value, { timeout: 30_000 })
  },
)

Then("I should see the form field {string}", async ({ page }, name: string) => {
  await expect(field(page, name)).toBeVisible({ timeout: 30_000 })
})

When("I visit the purchase orders list", async ({ page }) => {
  await page.goto("/lists/purchase-orders", { waitUntil: "domcontentloaded" })
})

const orderCell = (page: Page, item: string) =>
  page.getByRole("cell", { name: item, exact: true })

When(
  "I create a purchase order using {string} with value {string}",
  async ({ page }, label: string, value: string) => {
    const dialog = page.getByRole("dialog", { name: "Create Purchase Orders" })
    const create = page.getByRole("button", { name: "Create record" })
    // The server-rendered button is visible before the List hydrates.
    await expect(async () => {
      if (!(await dialog.isVisible())) await create.click({ timeout: 2_000 })
      await expect(dialog).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 30_000 })
    await dialog
      .getByLabel(label, { exact: true })
      .fill(value, { timeout: 30_000 })
    await dialog.getByLabel("Price", { exact: true }).fill("12.50")
    await dialog.getByRole("button", { name: "Create", exact: true }).click()
    await expect(dialog).toBeHidden({ timeout: 15_000 })
    await expect(orderCell(page, value)).toBeVisible({ timeout: 30_000 })
  },
)

When(
  "I open the purchase order for {string}",
  async ({ page }, item: string) => {
    await orderCell(page, item).click()
  },
)

When("I save the edited purchase order", async ({ page }) => {
  await appDialog(page)
    .getByRole("button", { name: "Save", exact: true })
    .click()
})

Then(
  "I should see {string} in the purchase orders list",
  async ({ page }, item: string) => {
    await expect(orderCell(page, item)).toBeVisible({ timeout: 30_000 })
  },
)

const triggerProbe = `
import { Form, NodeStep, Process, ProcessTrigger } from "@pf/process"
const probe = new Process(finance, "trigger-probe", {
  name: "Trigger Probe", purpose: "Recover failed starts",
})
const probeStart = probe.start(new Form(probe, "Start", { role: employee, form: () => ({}) }))
probeStart.next(new NodeStep(probe, "Finish", {
  input: () => Effect.succeed({}), output: {}, execute: () => Effect.succeed({}),
})).end()
new ProcessTrigger(org, {
  type: "fixture", name: "orders", start: probeStart,
  resolve: () => Effect.fail("mapping" as const),
})
`

Given("a trigger event has an invalid mapping", async ({ scenarioState }) => {
  const org = liveOrg(scenarioState)
  await saveAndWaitForGraphql(org, () => {
    editSource(
      org,
      "cedar/ci.cedar",
      (source) =>
        source +
        `
permit (principal in PF::Role::"/finance/Manager",
  action in [PF::Action::"view", PF::Action::"restart"],
  resource in PF::Process::"/finance/trigger-probe");
`,
    )
    editSource(org, "src/org.ts", (source) => source + triggerProbe)
  })
  // Seed only a due event. The local recovery worker performs both attempts.
  const id = `pex-${randomUUID()}`
  const details = {
    triggerId: "fixture:orders",
    eventReference: id,
    processPath: "/finance/trigger-probe",
    source: {
      subject: "<b>Order</b>",
      sender: "orders@example.org",
      thread: "thread-42",
    },
    status: "Pending",
    acceptedAt: new Date().toISOString(),
    lastAttemptAt: null,
    retryCount: 0,
    transientFailures: 0,
    queuedRevision: 0,
    error: null,
    history: [],
  }
  execFileSync(
    "bun",
    [
      "-e",
      `
    import { Effect } from "effect"
    import { SqlClient } from "effect/sql/SqlClient"
    import { makeTursoLive } from "./packages/layer-turso-local/src/index.ts"
    await Effect.runPromise(Effect.gen(function* () {
      const db = yield* SqlClient
      yield* db.unsafe("INSERT INTO pf_trigger_start_attempt (id,attempt_details,attempt_revision,next_attempt_at) VALUES (?,?,0,julianday('now'))", process.argv.slice(1))
    }).pipe(Effect.provide(makeTursoLive({ busy_timeout: 5000 }))))
  `,
      id,
      JSON.stringify(details),
    ],
    {
      cwd: resolve(__dirname, "../../../.."),
      env: { ...process.env, SQLITE_DATABASE_PATH: join(org, "db/pf.db") },
    },
  )
  scenarioState.set("triggerId", id)
})

Given("execution replication is delayed", async ({ page, scenarioState }) => {
  const gate = Promise.withResolvers<void>()
  const eventId = String(scenarioState.get("triggerId"))
  scenarioState.set("releaseExecutionReplication", gate.resolve)
  await page.route("**/graphql", async (route) => {
    if (!route.request().postData()?.includes("pullExecution("))
      return route.continue()
    const response = await route.fetch()
    if ((await response.text()).includes(eventId)) await gate.promise
    await route.fulfill({ response })
  })
  await page.routeWebSocket(/\/graphql(?:\?.*)?$/, (socket) => {
    const server = socket.connectToServer()
    server.onMessage(async (message) => {
      if (String(message).includes(eventId)) await gate.promise
      socket.send(message)
    })
  })
})

Then("I can investigate the failed trigger start", async ({ page }) => {
  await page
    .getByRole("button", { name: /fixture:orders.*Failed/ })
    .click({ timeout: 45000 })
  await expect(page.getByText("<b>Order</b>", { exact: true })).toBeVisible()
  await expect(
    page.getByText("Check the mapping", { exact: false }),
  ).toBeVisible()
})

When("I correct the trigger mapping", async ({ scenarioState }) => {
  const org = liveOrg(scenarioState)
  await saveAndWaitForGraphql(org, () =>
    editSource(org, "src/org.ts", (source) =>
      source.replace('Effect.fail("mapping" as const)', "Effect.succeed({})"),
    ),
  )
})

When("I retry the trigger start", async ({ page }) => {
  await page.getByRole("button", { name: "Retry trigger start" }).click()
})

Then(
  "the started trigger stays visible until replication catches up",
  async ({ page, scenarioState }) => {
    const release = scenarioState.get("releaseExecutionReplication")
    if (typeof release !== "function")
      throw new Error("Missing replication gate")
    try {
      await expect(
        page.getByRole("button", { name: /fixture:orders.*Started/ }),
      ).toBeVisible({ timeout: 30000 })
      await expect(
        page.getByText("<b>Order</b>", { exact: true }),
      ).toBeVisible()
    } finally {
      release()
    }
  },
)

Then(
  "one completed execution shows the original trigger history",
  async ({ page, scenarioState }) => {
    const rows = page.locator("article").filter({ hasText: "fixture:orders" })
    await expect(rows.getByText("Completed", { exact: true })).toBeVisible({
      timeout: 45000,
    })
    await expect(rows).toHaveCount(1)
    await expect(
      rows.getByRole("heading", { name: "Trigger Probe" }),
    ).toBeVisible()
    await expect(
      page.getByText(String(scenarioState.get("triggerId")), { exact: true }),
    ).toBeVisible()
    const history = page.getByRole("listitem")
    await expect(
      history
        .filter({ hasText: "Failed" })
        .filter({ hasText: "Check the mapping" }),
    ).toBeVisible()
    await expect(history.filter({ hasText: "· Started" })).toBeVisible()
    await expect(
      page.getByRole("button", { name: "Retry trigger start" }),
    ).toHaveCount(0)
  },
)
