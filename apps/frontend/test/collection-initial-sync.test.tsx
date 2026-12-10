import { useLiveQuery } from "@tanstack/react-db"
import { JSDOM } from "jsdom"
import { Suspense, act, use } from "react"
import { createRoot } from "react-dom/client"
import {
  type RxCollection,
  type RxStorage,
  createRxDatabase,
  newRxError,
} from "rxdb"
import { replicateRxCollection } from "rxdb/plugins/replication"
import { getRxStorageMemory } from "rxdb/plugins/storage-memory"
import { getSessionCacheScope } from "../lib/auth/session-cache-scope"
import {
  beginReplicationCredentialRefresh,
  clearReplicationRegistry,
  refreshReplicationCredentials,
} from "../lib/collections/replication-registry"
import { getDashboardLocalStorage } from "../lib/collections/rxdb-storage"
import { expect, mock, test } from "bun:test"

type Doc = { id: string; updatedAt: number; steps?: { name: string }[] }
type Page = { documents: Doc[]; checkpoint: { id: string; updatedAt: number } }
const empty: Page = { documents: [], checkpoint: { id: "", updatedAt: 0 } }
const storageQuota = 100_000
const human = {
  userId: "owner",
  email: "owner@example.test",
  orgUnitId: "org",
  orgUnitPath: "/",
  roles: ["/Administrator"],
}
let session = human
let pullBatchSize = 1
let nextCheckpointError: DOMException | undefined
const pulls: ReturnType<typeof Promise.withResolvers<Page>>[] = []
const checkpoints: (Page["checkpoint"] | undefined)[] = []
const replications: ReturnType<
  typeof replicateRxCollection<Doc, Page["checkpoint"]>
>[] = []
mock.module("@/components/auth-provider", () => ({
  useAuth: () => ({ session, expiresAt: 2_000_000_000 }),
}))
mock.module("@/components/config-provider", () => ({
  useRuntimeConfig: () => ({
    orgId: "org",
    graphqlEndpoint: "https://example.test/graphql",
    wsEndpoint: "",
    appSyncEventsHttpEndpoint: "",
  }),
}))
mock.module("../lib/collections/replication-factory", () => ({
  createReplication: ({ collection }: { collection: RxCollection<Doc> }) => {
    const replication = replicateRxCollection<Doc, Page["checkpoint"]>({
      collection,
      replicationIdentifier: "initial-sync",
      live: true,
      waitForLeadership: false,
      retryTime: 20,
      pull: {
        batchSize: pullBatchSize,
        handler: (checkpoint) => {
          checkpoints.push(checkpoint)
          const pull = Promise.withResolvers<Page>()
          pulls.push(pull)
          return pull.promise
        },
      },
    })
    const checkpointError = nextCheckpointError
    if (checkpointError) {
      const awaitInitialReplication =
        replication.awaitInitialReplication.bind(replication)
      replication.awaitInitialReplication = async () => {
        await awaitInitialReplication()
        const state = replication.internalReplicationState
        if (!state) throw new Error("Replication did not start")
        // Model the checkpoint promise rejecting without an error$ event. RxDB
        // does not await it before resolving the first replication.
        const failed = state.checkpointQueue.then(() => {
          throw checkpointError
        })
        void failed.catch(() => {})
        state.checkpointQueue = failed
      }
    }
    replications.push(replication)
    return replication
  },
}))

const createDatabase = async (
  storage: RxStorage<unknown, unknown> = getRxStorageMemory(),
) => {
  const db = await createRxDatabase<{ execution: RxCollection<Doc> }>({
    name: `initial-sync-${crypto.randomUUID()}`,
    storage,
    multiInstance: false,
  })
  await db.addCollections({
    execution: {
      schema: {
        version: 0,
        primaryKey: "id",
        type: "object",
        properties: {
          id: { type: "string", maxLength: 100 },
          updatedAt: { type: "number" },
          steps: {
            type: "array",
            items: {
              type: "object",
              properties: { name: { type: "string" } },
              required: ["name"],
            },
          },
        },
        required: ["id", "updatedAt"],
      },
    },
  })
  return db
}

// This mounts the same provider/session boundary as collection-session-reset.
// Only the remote pull is controlled; persistence, adapter commits and live
// query subscriptions are real.
test.each([
  "pages",
  "empty",
  "recovery",
  "scope reset",
  "query catch-up",
  "destructive reset",
  "failed recreation preflight",
  "wide repull",
  "tight repull",
  "partial reset",
  "exhausted pull",
  "exhausted checkpoint",
  "denied checkpoint",
])("initial sync: %s", async (scenario) => {
  session = human
  pullBatchSize = 1
  nextCheckpointError = undefined
  pulls.length = 0
  checkpoints.length = 0
  replications.length = 0
  clearReplicationRegistry()
  const checkpointError =
    scenario === "exhausted checkpoint"
      ? new DOMException(
          "The browser quota has been exceeded",
          "QuotaExceededError",
        )
      : scenario === "denied checkpoint"
        ? new DOMException("Storage denied", "SecurityError")
        : undefined
  const recreating =
    checkpointError !== undefined ||
    [
      "destructive reset",
      "failed recreation preflight",
      "wide repull",
      "tight repull",
      "partial reset",
      "exhausted pull",
    ].includes(scenario)
  const dom = new JSDOM("", {
    url: "https://dashboard.example.test",
    storageQuota:
      scenario === "wide repull"
        ? 145_000
        : scenario === "tight repull"
          ? 50_000
          : storageQuota,
  })
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  }
  Reflect.set(globalThis, "window", dom.window)
  Reflect.set(globalThis, "document", dom.window.document)
  Reflect.set(globalThis, "localStorage", dom.window.localStorage)
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  let db = await createDatabase(
    recreating ? getDashboardLocalStorage() : undefined,
  )
  const databases = [db]
  const queryGate = Promise.withResolvers<void>()
  if (scenario === "query catch-up") {
    const query = db.execution.storageInstance.query.bind(
      db.execution.storageInstance,
    )
    db.execution.storageInstance.query = async (prepared) => {
      if (prepared.query.selector._deleted === false) await queryGate.promise
      return query(prepared)
    }
  }
  const resetAndReloadRxDb = mock(
    async (_scope: { databaseName: string; userId: string }) => {
      throw new Error("Browser storage unavailable")
    },
  )
  mock.module("../lib/collections/rxdb-provider", () => ({
    useRxDb: () => ({ state: { status: "ready", db } }),
    resetAndReloadRxDb,
  }))
  const { createCollectionProvider } = await import(
    "../lib/collections/collection-provider-factory"
  )
  const provider = createCollectionProvider({
    name: "InitialSync",
    getRxCollection: () => db.execution,
    pullQueryBuilder: () => ({ query: "", variables: {} }),
    deletedField: "_deleted",
    appSyncChannel: "",
    pullResultKey: "documents",
  })
  let current: ReturnType<typeof provider.useCollection> | undefined
  const renders: Array<{ status: string; ids: string[] }> = []
  function Query() {
    const context = provider.useCollection()
    const collection = use(context.collectionPromise)
    const query = useLiveQuery({ query: (q) => q.from({ doc: collection }) })
    if (query.isReady)
      renders.push({
        status: context.initialSync?.status ?? "complete",
        ids: (query.data ?? []).map((doc) => doc.id),
      })
    return <output>{query.data?.map((doc) => doc.id).join(",")}</output>
  }
  function Consumer() {
    current = provider.useCollection()
    return (
      <Suspense>
        <Query />
      </Suspense>
    )
  }
  const container = document.createElement("div")
  const root = createRoot(container)
  const render = () =>
    act(async () => {
      root.render(
        <provider.Provider>
          <Consumer />
        </provider.Provider>,
      )
    })
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
      })
    expect(check()).toBe(true)
  }
  const resolvePull = async (index: number, page: Page) => {
    await until(() => !!pulls[index])
    await act(async () => {
      pulls[index]?.resolve(page)
    })
  }
  const timeline = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      name: `${index}: ${"Synthetic execution step. ".repeat(5)}`,
    }))
  try {
    if (scenario === "partial reset") {
      // Cache rows with no replication metadata to free during recreation.
      await db.execution.insert({
        id: "first",
        updatedAt: 1,
        steps: timeline(5),
      })
      await db.execution.insert({
        id: "last",
        updatedAt: 2,
        steps: timeline(120),
      })
    }
    await render()
    await until(() => current?.state.status === "ready" && pulls.length === 1)
    expect(current?.initialSync?.status ?? "complete").toBe("loading")
    // Local availability must not wait for the network.
    await current?.collectionPromise
    expect(renders.some((render) => render.status === "complete")).toBe(false)
    if (scenario === "scope reset") {
      const old = replications[0]
      db = await createDatabase()
      databases.push(db)
      session = { ...human, roles: ["/Employee"] }
      await render()
      await until(() => pulls.length === 2)
      await resolvePull(0, {
        documents: [{ id: "previous-role", updatedAt: 1 }],
        checkpoint: { id: "previous-role", updatedAt: 1 },
      })
      await act(async () => {
        old?.subjects.error.next(newRxError("RC_PULL", {}))
      })
      expect(current?.initialSync?.status ?? "complete").toBe("loading")
      expect(container.textContent).not.toContain("previous-role")
      expect(old?.subjects.error.observers).toHaveLength(0)
      await resolvePull(1, {
        documents: [{ id: "current-role", updatedAt: 1 }],
        checkpoint: { id: "current-role", updatedAt: 1 },
      })
      await until(() => container.textContent === "current-role")
      await resolvePull(2, empty)
    } else if (scenario === "query catch-up") {
      await resolvePull(0, empty)
      await replications[0]?.awaitInitialReplication()
      expect(current?.initialSync.status).toBe("loading")
      await act(async () => queryGate.resolve())
    } else if (scenario === "partial reset") {
      await resolvePull(0, empty)
    } else if (scenario === "empty") {
      // A stream failure does not prove a required pull failed.
      await act(async () => {
        replications[0]?.subjects.error.next(newRxError("RC_STREAM", {}))
      })
      expect(current?.initialSync?.status ?? "complete").toBe("loading")
      await resolvePull(0, empty)
    } else {
      let first = 0
      if (scenario === "recovery") {
        await act(async () => {
          pulls[0]?.reject(new Error("offline"))
        })
        await until(() => current?.initialSync.status === "error")
        await act(async () => current?.retryInitialSync())
        expect(current?.initialSync.status).toBe("loading")
        first = 1
      }
      const steps = scenario === "destructive reset" ? timeline(120) : undefined
      await resolvePull(first, {
        documents: [{ id: "first", updatedAt: 1, steps }],
        checkpoint: { id: "first", updatedAt: 1 },
      })
      await until(() => container.textContent === "first")
      expect(current?.initialSync.status).not.toBe("complete")
      await resolvePull(first + 1, {
        documents: [{ id: "last", updatedAt: 2, steps }],
        checkpoint: { id: "last", updatedAt: 2 },
      })
      await until(() => container.textContent?.includes("last") === true)
      expect(current?.initialSync.status).not.toBe("complete")
      await resolvePull(first + 2, empty)
    }
    await until(() => current?.initialSync.status === "complete")
    const expected =
      recreating || ["pages", "recovery"].includes(scenario)
        ? ["first", "last"]
        : scenario === "scope reset"
          ? ["current-role"]
          : []
    expect(
      (await db.execution.find().exec()).map((doc) => doc.id).sort(),
    ).toEqual(expected)
    expect(renders.some((render) => render.status === "complete")).toBe(true)
    expect(
      renders
        .filter((render) => render.status === "complete")
        .every(
          (render) =>
            JSON.stringify(render.ids.sort()) === JSON.stringify(expected),
        ),
    ).toBe(true)
    // Background errors and remounts keep confirmed, usable data.
    await act(async () => {
      replications.at(-1)?.subjects.error.next(newRxError("RC_PULL", {}))
    })
    await render()
    expect(current?.initialSync.status).toBe("complete")
    if (recreating) {
      const nextPull = pulls.length
      const firstResetRender = renders.length
      const recreate = current?.recreateReplication
      if (!recreate) throw new Error("Collection not ready")
      const runtimeConfig = {
        userId: human.userId,
        graphqlEndpoint: "https://example.test/graphql",
        wsEndpoint: "",
        appSyncEventsHttpEndpoint: "",
      }
      if (scenario === "failed recreation preflight") {
        const cacheScope = getSessionCacheScope(human)
        await act(async () => {
          const invalidate = beginReplicationCredentialRefresh(cacheScope)
          const recreation = recreate(runtimeConfig)
          invalidate()
          await expect(recreation).rejects.toThrow("Session refresh failed")
        })
        expect(container.textContent).toBe("first,last")
        await act(async () => {
          await refreshReplicationCredentials(2_000_000_060, cacheScope)
        })
      }
      if (scenario === "partial reset") {
        // Consume remaining space with unrelated storage. The first deletion
        // fits, but the next needs two copies of the larger cached timeline.
        const storage = dom.window.localStorage
        let used = 0
        for (let index = 0; index < storage.length; index++) {
          const key = storage.key(index)
          if (key !== null)
            used += key.length + (storage.getItem(key)?.length ?? 0)
        }
        storage.setItem("unrelated", "x".repeat(storageQuota - 1_000 - used))
        await act(async () => {
          await expect(recreate(runtimeConfig)).rejects.toThrow(
            "Browser storage unavailable",
          )
        })
        expect(resetAndReloadRxDb).toHaveBeenCalledTimes(1)
        expect(pulls).toHaveLength(nextPull)
      } else {
        if (scenario === "wide repull" || scenario === "tight repull")
          pullBatchSize = 100
        nextCheckpointError = checkpointError
        await act(async () => {
          await recreate(runtimeConfig)
        })
        expect(current?.initialSync.status).toBe("loading")
        await until(() => container.textContent === "")
        if (scenario === "wide repull" || scenario === "tight repull") {
          const tight = scenario === "tight repull"
          if (tight) {
            const storage = dom.window.localStorage
            let used = 0
            for (let index = 0; index < storage.length; index++) {
              const key = storage.key(index)
              if (key !== null)
                used += key.length + (storage.getItem(key)?.length ?? 0)
            }
            storage.setItem("unrelated", "x".repeat(50_000 - 32_500 - used))
          }
          const documents = Array.from(
            { length: tight ? 2 : 4 },
            (_, index) => ({
              id: `current-${index}`,
              updatedAt: index + 3,
              steps: timeline(tight ? 50 : 120),
            }),
          )
          await resolvePull(nextPull, {
            documents,
            checkpoint: {
              id: tight ? "current-1" : "current-3",
              updatedAt: tight ? 4 : 6,
            },
          })
          await until(() => current?.initialSync.status === "complete")
          expect(container.textContent).toBe(
            documents.map(({ id }) => id).join(","),
          )
          expect(resetAndReloadRxDb).not.toHaveBeenCalled()
          return
        }
        const pulledId = checkpointError ? "current-execution" : "first"
        await resolvePull(nextPull, {
          documents: [
            {
              id: pulledId,
              updatedAt: 3,
              steps: scenario === "exhausted pull" ? timeline(800) : [],
            },
          ],
          checkpoint: { id: pulledId, updatedAt: 3 },
        })
        expect(checkpoints[nextPull]).toBeUndefined()
        if (checkpointError) await resolvePull(nextPull + 1, empty)
      }
      if (
        scenario === "destructive reset" ||
        scenario === "failed recreation preflight"
      ) {
        await resolvePull(nextPull + 1, empty)
        await until(() => current?.initialSync.status === "complete")
        expect(container.textContent).toBe("first")
        expect(
          (await db.execution.find().exec()).map((doc) => [
            doc.id,
            doc.updatedAt,
          ]),
        ).toEqual([["first", 3]])
        expect(resetAndReloadRxDb).not.toHaveBeenCalled()
        return
      }

      await until(
        () =>
          !!container.querySelector('[role="alert"]') ||
          current?.initialSync.status === "complete",
      )
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        scenario === "partial reset"
          ? "Browser storage unavailable"
          : scenario === "denied checkpoint"
            ? "Storage denied"
            : "Browser storage is full",
      )
      expect(container.querySelector("output")).toBeNull()
      await until(() => replications.at(-1)?.isStopped() === true)
      await act(async () => {
        container.querySelector("button")?.click()
      })
      expect(resetAndReloadRxDb).toHaveBeenCalledTimes(
        scenario === "partial reset" ? 2 : 1,
      )
      expect(resetAndReloadRxDb).toHaveBeenLastCalledWith({
        databaseName: db.name,
        userId: getSessionCacheScope(human),
      })
      expect(container.querySelector("output")).toBeNull()
      expect(container.querySelector("button")?.disabled).toBe(false)
      expect(
        renders
          .slice(firstResetRender)
          .every(
            ({ ids, status }) =>
              status !== "complete" &&
              (ids.length === 0 ||
                (checkpointError &&
                  ids.length === 1 &&
                  ids[0] === "current-execution")),
          ),
      ).toBe(true)
    }
  } finally {
    dom.window.localStorage.removeItem("unrelated")
    queryGate.resolve()
    await act(async () => root.unmount())
    if (checkpointError) {
      const state = replications.at(-1)?.internalReplicationState
      if (state) state.checkpointQueue = state.checkpointQueue.catch(() => {})
    }
    await provider.cleanup()
    for (const pull of pulls) pull.resolve(empty)
    for (const database of databases) await database.remove()
    clearReplicationRegistry()
    Reflect.set(globalThis, "window", previous.window)
    Reflect.set(globalThis, "document", previous.document)
    Reflect.set(globalThis, "localStorage", previous.localStorage)
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
    dom.window.close()
  }
})
