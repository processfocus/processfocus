"use client"

import type { Collection } from "@tanstack/db"
import { createCollection } from "@tanstack/react-db"
import { rxdbCollectionOptions } from "@tanstack/rxdb-db-collection"
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react"
import type { RxCollection } from "rxdb/plugins/core"
import type { RxReplicationState } from "rxdb/plugins/replication"
import type { RxGraphQLReplicationState } from "rxdb/plugins/replication-graphql"
import { getRealtimeRecipientId } from "@pf/auth-session/realtime-recipient"
import type { PullCheckpoint } from "../generated/gql/graphql"
import {
  canInitializeCollectionForScope,
  shouldResetCollectionBinding,
} from "./collection-provider-scope"
import { DatabaseErrorUI } from "./database-error-ui"
import {
  type PullQueryBuilder,
  type PushQueryBuilder,
  type ReplicationConfig,
  type StreamQueryBuilder,
  createReplication,
} from "./replication-factory"
import {
  getReplicationExpiry,
  registerReplication,
  unregisterReplication,
} from "./replication-registry"
import {
  type ProcessFocusDatabase,
  resetAndReloadRxDb,
  useRxDb,
} from "./rxdb-provider"
import { isStorageQuotaError } from "./rxdb-storage"
import { useAuth } from "@/components/auth-provider"
import { useRuntimeConfig } from "@/components/config-provider"
import { getSessionCacheScope } from "@/lib/auth/session-cache-scope"

/**
 * Base type for all RxDB documents - must have id and updatedAt
 */
interface RxDbDocumentBase {
  id: string
  updatedAt: number
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error))

async function removeCachedDocuments<TDoc extends RxDbDocumentBase>(
  collection: RxCollection<TDoc>,
  isCurrent: () => boolean,
): Promise<void> {
  const docs = await collection.find().exec()
  if (!isCurrent()) return
  const { error } = await collection.bulkRemove(docs)
  if (error.length > 0) {
    throw new Error("Unable to remove every cached document", { cause: error })
  }
  // These are pull-only rows. Reclaim tombstones so the old and new working
  // sets do not have to fit in storage at the same time.
  if (isCurrent()) await collection.storageInstance.cleanup(0)
}

const subscribeToHydration = () => () => {}
const getHydratedSnapshot = () => true
const getServerSnapshot = () => false

interface CollectionProviderConfig<TDoc extends RxDbDocumentBase> {
  /**
   * Name of the collection (used for error messages and identifiers)
   */
  name: string

  /** Override when a server-owned collection must restart its pull checkpoint. */
  replicationIdentifier?: string
  streamMode?: "documents" | "resync"

  /**
   * Pull query builder for fetching data from server
   */
  pullQueryBuilder: PullQueryBuilder

  /**
   * Stream query builder for real-time subscriptions (optional - if not provided, uses polling only)
   */
  pullStreamQueryBuilder?: StreamQueryBuilder

  /**
   * Push query builder for sending data to server (optional for read-only collections)
   */
  pushQueryBuilder?: PushQueryBuilder

  /**
   * Field name for soft deletes
   */
  deletedField: string

  /**
   * AppSync Events channel path (e.g., "/rxdb/collection/process")
   */
  appSyncChannel: string

  /**
   * Key to extract pull result from GraphQL response (e.g., "pullProcess")
   */
  pullResultKey: string

  /**
   * Key to extract push result from GraphQL response (e.g., "pushProcess")
   */
  pushResultKey?: string

  /**
   * Function to get the RxDB collection from the database
   */
  getRxCollection: (db: ProcessFocusDatabase) => RxCollection<TDoc>

  /**
   * Optional hook to create TanStack DB indexes before queries subscribe.
   */
  createIndexes?: (collection: Collection<TDoc, string>) => void

  /**
   * One-time local reset key for server-derived fields that old checkpoints
   * cannot refresh unless local docs and replication metadata are cleared.
   */
  resetReplicationOnReadyKey?: string
}

type CollectionState<TDoc extends RxDbDocumentBase> =
  | {
      status: "waiting-for-rxdb" | "initializing"
      promise: Promise<Collection<TDoc, string>>
      resolve: (collection: Collection<TDoc, string>) => void
      reject: (error: Error) => void
    }
  | {
      status: "ready"
      collection: Collection<TDoc, string>
      replicationState:
        | RxReplicationState<TDoc, PullCheckpoint>
        | RxGraphQLReplicationState<TDoc, PullCheckpoint>
      promise: Promise<Collection<TDoc, string>>
    }
  | {
      status: "error"
      error: Error
      promise: Promise<Collection<TDoc, string>>
    }

type PendingCollectionState<TDoc extends RxDbDocumentBase> = Extract<
  CollectionState<TDoc>,
  { status: "waiting-for-rxdb" | "initializing" }
>

function isPendingCollectionState<TDoc extends RxDbDocumentBase>(
  state: CollectionState<TDoc>,
): state is PendingCollectionState<TDoc> {
  return state.status === "waiting-for-rxdb" || state.status === "initializing"
}

export type CollectionStateStatus = CollectionState<RxDbDocumentBase>["status"]

/**
 * Runtime configuration needed for replication
 */
export interface ReplicationRuntimeConfig {
  appSyncEventsHttpEndpoint: string
  graphqlEndpoint: string
  wsEndpoint: string
  /** Effective owner for recreation checks, never the realtime address. */
  userId: string
}

export type InitialSyncState =
  | { status: "loading" }
  | { status: "complete" }
  | { status: "error"; error: Error }

export interface CollectionContextValue<TDoc extends RxDbDocumentBase> {
  /** Server bootstrap and adapter commits, independent of local availability. */
  initialSync: InitialSyncState
  retryInitialSync: () => void
  db: ProcessFocusDatabase | null
  rxCollection: RxCollection<TDoc> | null
  state: CollectionState<TDoc>
  /** Promise that resolves when the collection is ready - use with React's use() hook */
  collectionPromise: Promise<Collection<TDoc, string>>
  /**
   * Recreate replication from scratch - cancels old replication and creates fresh one.
   * Keeps the RxDB collection and TanStack collection intact.
   * Useful when authentication/authorization context changes (e.g., role switch).
   */
  recreateReplication: (
    runtimeConfig: ReplicationRuntimeConfig,
  ) => Promise<void>
}

const isRxDbAlreadyRemovedError = (error: unknown): boolean => {
  // RxDB replication metaInstance.remove() throws a plain Error("removed")
  // after the replication database is already gone. Collection operations use
  // COL21 for the same closed/removed lifecycle state.
  if (error instanceof Error && error.message === "removed") {
    return true
  }

  if (typeof error !== "object" || error === null) {
    return false
  }

  return (error as Record<string, unknown>)["code"] === "COL21"
}

/**
 * Creates a collection provider with all the necessary state management, replication,
 * and Suspense support.
 *
 * @returns An object with Provider component, useCollection hook, and cleanup function
 */
export function createCollectionProvider<TDoc extends RxDbDocumentBase>(
  config: CollectionProviderConfig<TDoc>,
) {
  function createPendingState(
    status: "waiting-for-rxdb" | "initializing",
  ): CollectionState<TDoc> {
    let resolve: (collection: Collection<TDoc, string>) => void = () => {}
    let reject: (error: Error) => void = () => {}

    const promise = new Promise<Collection<TDoc, string>>((res, rej) => {
      resolve = res
      reject = rej
    })
    // Session teardown can reject before a Suspense consumer has subscribed.
    void promise.catch(() => {})

    return {
      status,
      promise,
      resolve,
      reject,
    }
  }

  // ==========================================================================
  // Module-level state
  // ==========================================================================
  // These variables live at module scope (not component state) for two reasons:
  // 1. React 18 Strict Mode double-mounts components—module state persists across
  //    unmount/remount so we don't re-initialize or lose WebSocket connections.
  // 2. Replication should stay alive across page navigation within the SPA.
  //
  // This state is reset in three ways:
  // - **Retry (error recovery)**: reloads the page, which reloads the module.
  // - **Logout**: calls cleanup() which manually resets these variables.
  // - **Org switch**: resets the singleton so the next scope gets a fresh collection.
  // - **RxDB remount**: resets when the same org gets a fresh RxDB collection.
  // ==========================================================================

  // Singleton state - survives component unmount/remount
  let persistentState: CollectionState<TDoc> =
    createPendingState("waiting-for-rxdb")

  // Bootstrap observers belong to the current cache/replication generation.
  let initialSync: InitialSyncState = { status: "loading" }
  let disposeInitialSync = () => {}
  let awaitQueryPropagation: () => Promise<void> = async () => {}
  let recreationInProgress: Promise<
    "recreated" | "reloading" | undefined
  > | null = null
  let cacheError: Error | null = null

  function resetInitialSync(): void {
    disposeInitialSync()
    initialSync = { status: "loading" }
  }

  function observeInitialSync(
    replication: RxReplicationState<TDoc, PullCheckpoint>,
  ): void {
    disposeInitialSync()
    if (initialSync.status === "complete") return
    let current = true
    const requireCacheReset = (cause: unknown) => {
      cacheError = isStorageQuotaError(cause)
        ? new Error("Browser storage is full. Free up space and retry.", {
            cause,
          })
        : asError(cause)
      initialSync = { status: "error", error: cacheError }
      disposeInitialSync()
      // RxDB also waits on this queue when cancelling. A failed checkpoint
      // must not prevent closing the replication and clearing the failed cache.
      const state = replication.internalReplicationState
      if (state) state.checkpointQueue = state.checkpointQueue.catch(() => {})
      void replication.cancel().catch((error: unknown) => {
        console.error(`Failed to stop ${config.name} replication:`, error)
      })
      triggerAllUpdates()
    }
    const subscription = replication.error$.subscribe((error) => {
      if (!current) return
      // RxDB emits a raw storage error and can still resolve first-in-sync
      // after a failed downstream write. Require a clean cache on retry.
      if (isStorageQuotaError(error)) {
        requireCacheReset(error)
        return
      }
      // RC_STREAM is recoverable independently of the required HTTP pull.
      if (error.code !== "RC_PULL") return
      initialSync = { status: "error", error: asError(error) }
      triggerAllUpdates()
    })
    disposeInitialSync = () => {
      current = false
      subscription.unsubscribe()
    }
    const propagate = awaitQueryPropagation
    void replication
      .awaitInitialReplication()
      .then(async () => {
        if (!current) return
        // RxDB 17.6.0 first-in-sync does not wait for checkpoint writes.
        try {
          await replication.internalReplicationState?.checkpointQueue
        } catch (error) {
          // Resync chains onto the same rejected queue and cannot recover it.
          if (current) requireCacheReset(error)
          return
        }
        if (!current) return
        await propagate()
        if (!current) return
        initialSync = { status: "complete" }
        disposeInitialSync()
        triggerAllUpdates()
      })
      .catch((error: unknown) => {
        if (!current) return
        if (isStorageQuotaError(error)) {
          requireCacheReset(error)
          return
        }
        initialSync = { status: "error", error: asError(error) }
        triggerAllUpdates()
      })
  }

  // Prevents duplicate initialization starts across Strict Mode mounts.
  let initializationInProgress = false

  // Generation counter - incremented on cleanup() to invalidate in-progress initializations.
  // Any async init that started before cleanup() will detect the mismatch and abort.
  let cleanupGeneration = 0

  // Prevents a one-time reset from starting multiple concurrent recreations.
  let resetReplicationInProgress = false

  // Avoids repeating a completed reset when localStorage markers cannot be
  // written, for example in private browsing or storage-quota failures.
  const completedReplicationResetKeys = new Set<string>()

  // Module-level reference to rxCollection for use by registered recreate function
  let moduleRxCollection: RxCollection<TDoc> | null = null
  let replicationAuthority: ReturnType<typeof useAuth> | null = null
  let activeReplicationConfig: ReplicationConfig<TDoc> | null = null

  // Tracks which org scope the singleton state belongs to.
  let activeScopeKey: string | null = null
  let sessionCacheScope = ""

  // Callbacks to trigger React re-renders when replication is recreated
  const forceUpdateCallbacks = new Set<() => void>()

  function triggerAllUpdates(): void {
    for (const callback of forceUpdateCallbacks) {
      callback()
    }
  }

  /**
   * Module-level recreate function registered with the replication registry.
   * Called when role switches - recreates replication for this collection if active.
   */
  async function registeredRecreateReplication(
    runtimeConfig: ReplicationRuntimeConfig,
  ): Promise<void> {
    if (persistentState.status !== "ready" || !moduleRxCollection) {
      console.log(
        `${config.name} not ready for replication recreation, skipping`,
      )
      return
    }

    await recreateReplication(runtimeConfig, moduleRxCollection)
  }

  const Context = createContext<CollectionContextValue<TDoc> | null>(null)

  /** Check if cleanup() was called since initialization started */
  function isStaleInitialization(startGeneration: number): boolean {
    return startGeneration !== cleanupGeneration
  }

  /**
   * Get or create a promise that resolves when the collection is ready.
   * This promise can be used with React's use() hook for Suspense integration.
   */
  function getCollectionPromise(): Promise<Collection<TDoc, string>> {
    return persistentState.promise
  }

  /**
   * Cleanup function for logout - cancels replication and resets singleton state
   */
  async function cleanup(): Promise<void> {
    cleanupGeneration++
    resetInitialSync()
    const previousState = persistentState
    unregisterReplication(config.name)

    // Invalidate synchronously, before waiting for storage/socket teardown.
    initializationInProgress = false
    resetReplicationInProgress = false
    recreationInProgress = null
    cacheError = null
    moduleRxCollection = null
    replicationAuthority = null
    activeReplicationConfig = null
    activeScopeKey = null
    forceUpdateCallbacks.clear()
    persistentState = createPendingState("waiting-for-rxdb")

    if (previousState.status === "ready") {
      try {
        await Promise.all([
          previousState.replicationState.cancel(),
          // Logout runs while the Dashboard's live queries are still mounted.
          previousState.collection.cleanup({ dependents: true }),
        ])
      } catch (error) {
        console.error(
          `Failed to cancel ${config.name} replication during cleanup:`,
          errorMessage(error),
        )
      }
    }
    // For pending states, don't reject - just abandon the promise. Components
    // using it unmount during logout, so the orphaned promise is GC'd.
  }

  function resetForScopeChange(
    nextScopeKey: string,
    nextRxCollection: RxCollection<TDoc> | null,
  ): Promise<void> | null {
    if (
      !shouldResetCollectionBinding({
        activeCollection: moduleRxCollection,
        activeScopeKey,
        nextCollection: nextRxCollection,
        nextScopeKey,
      })
    ) {
      return null
    }

    unregisterReplication(config.name)

    const previousState = persistentState

    initializationInProgress = false
    cleanupGeneration++
    resetInitialSync()
    recreationInProgress = null
    cacheError = null
    moduleRxCollection = null
    replicationAuthority = null
    activeReplicationConfig = null
    activeScopeKey = null
    persistentState = createPendingState("waiting-for-rxdb")

    if (previousState.status === "ready") {
      return Promise.all([
        previousState.replicationState.cancel(),
        previousState.collection.cleanup({ dependents: true }),
      ])
        .then(() => undefined)
        .catch((error: unknown) => {
          if (isRxDbAlreadyRemovedError(error)) {
            return
          }

          console.error(
            `Failed to cancel ${config.name} replication during collection reset:`,
            errorMessage(error),
          )
        })
    }

    return Promise.resolve()
  }

  /**
   * Recreate replication from scratch.
   * Clears local documents and replication checkpoint, then creates fresh replication.
   * Keeps the RxDB collection schema and TanStack collection intact.
   */
  async function recreateReplication(
    runtimeConfig: ReplicationRuntimeConfig,
    rxCollection: RxCollection<TDoc>,
  ): Promise<void> {
    if (cacheError) throw cacheError
    if (recreationInProgress) {
      await recreationInProgress
      return
    }
    const generation = cleanupGeneration
    let reloading = false
    recreationInProgress = resetReplication(runtimeConfig, rxCollection)
    triggerAllUpdates()
    try {
      reloading = (await recreationInProgress) === "reloading"
    } finally {
      if (!reloading && !isStaleInitialization(generation)) {
        recreationInProgress = null
        triggerAllUpdates()
      }
    }
  }

  async function resetReplication(
    runtimeConfig: ReplicationRuntimeConfig,
    rxCollection: RxCollection<TDoc>,
  ): Promise<"recreated" | "reloading" | undefined> {
    if (persistentState.status !== "ready") {
      console.error(
        `Cannot recreate ${config.name} replication - not in ready state (current: ${persistentState.status})`,
      )
      return
    }

    const { collection, replicationState: oldReplicationState } =
      persistentState
    const authority = replicationAuthority
    const startGeneration = cleanupGeneration
    if (
      !authority ||
      rxCollection !== moduleRxCollection ||
      runtimeConfig.userId !== authority.session.userId
    ) {
      throw new Error("Replication authority is unavailable or changed")
    }
    const isCurrent = () => !isStaleInitialization(startGeneration)

    // Verify credentials before invalidating the current sync or touching the cache.
    const expiresAt = await getReplicationExpiry(
      getSessionCacheScope(authority.session),
      authority.expiresAt,
    )
    if (!isCurrent()) return
    resetInitialSync()
    console.log(`Recreating ${config.name} replication...`)

    try {
      // 1. Clear replication meta instance (checkpoint data) BEFORE cancelling
      // This removes the checkpoint so the next replication starts fresh
      if (oldReplicationState.metaInstance) {
        console.log(`Clearing ${config.name} replication checkpoint...`)
        try {
          await oldReplicationState.metaInstance.remove()
          console.log(`${config.name} replication checkpoint cleared`)
        } catch (error) {
          if (!isRxDbAlreadyRemovedError(error)) {
            throw error
          }
          console.log(
            `${config.name} replication checkpoint was already removed`,
          )
        }
      }

      // 2. Cancel old replication (after meta is cleared)
      console.log(`Cancelling old ${config.name} replication...`)
      try {
        await oldReplicationState.cancel()
      } catch (error) {
        if (!isRxDbAlreadyRemovedError(error)) {
          throw error
        }
        console.log(`${config.name} replication was already removed`)
      }

      // 3. Remove all local documents from the collection
      if (!isCurrent()) return
      // This ensures we don't show stale data from the old role
      console.log(`Removing local ${config.name} documents...`)
      if (config.pushQueryBuilder) {
        // Keep the existing deletion path and retain tombstones for push.
        const allDocs = await rxCollection.find().exec()
        if (!isCurrent()) return
        await rxCollection.bulkRemove(allDocs.map((doc) => doc.primary))
      } else {
        await removeCachedDocuments(rxCollection, isCurrent)
      }
      if (!isCurrent()) return
      await awaitQueryPropagation()
      if (!isCurrent()) return

      const recipientId = await getRealtimeRecipientId(
        authority.session,
        expiresAt,
      )
      if (!isCurrent()) return
      const baseConfig = {
        cacheScope: sessionCacheScope,
        collection: rxCollection,
        pullQueryBuilder: config.pullQueryBuilder,
        deletedField: config.deletedField,
        replicationIdentifier: config.replicationIdentifier ?? config.name,
        streamMode: config.streamMode ?? "documents",
        pullResultKey: config.pullResultKey,
        appSyncChannel: config.appSyncChannel,
        graphqlEndpoint: runtimeConfig.graphqlEndpoint,
        wsEndpoint: runtimeConfig.wsEndpoint,
        httpHost: runtimeConfig.appSyncEventsHttpEndpoint,
        recipientId,
        session: authority.session,
        accessTokenExpiresAt: expiresAt,
        isCurrent,
      }

      const replicationConfig: ReplicationConfig<TDoc> = {
        ...baseConfig,
        ...(config.pullStreamQueryBuilder
          ? { pullStreamQueryBuilder: config.pullStreamQueryBuilder }
          : {}),
        ...(config.pushQueryBuilder && config.pushResultKey
          ? {
              pushQueryBuilder: config.pushQueryBuilder,
              pushResultKey: config.pushResultKey,
            }
          : { pushQueryBuilder: undefined, pushResultKey: undefined }),
      }

      console.log(`Creating new ${config.name} replication...`)
      const newReplicationState = await createReplication(replicationConfig)
      if (!isCurrent()) {
        await newReplicationState.cancel()
        return
      }
      activeReplicationConfig = replicationConfig
      replicationAuthority = { session: authority.session, expiresAt }

      // 6. Update persistent state (keep same collection and promise)
      persistentState = {
        status: "ready",
        collection,
        replicationState: newReplicationState,
        promise: persistentState.promise,
      }

      observeInitialSync(newReplicationState)
      console.log(`${config.name} replication recreated successfully`)
      return "recreated"
    } catch (error) {
      console.error(`Failed to recreate ${config.name} replication:`, error)
      if (!isCurrent()) throw error
      let failure = error
      if (isStorageQuotaError(error)) {
        // A quota failure can occur after RxDB has written tombstones without
        // notifying queries. Discard the scoped cache instead of reusing it.
        try {
          await resetAndReloadRxDb({
            databaseName: rxCollection.database.name,
            userId: getSessionCacheScope(authority.session),
          })
          return "reloading"
        } catch (resetError) {
          failure = resetError
        }
      }
      if (isCurrent()) {
        cacheError = asError(failure)
        initialSync = { status: "error", error: cacheError }
      }
      throw failure
    }
  }

  async function refreshCredentials(
    expiresAt: number,
    cacheScope: string,
  ): Promise<void> {
    if (recreationInProgress) {
      await recreationInProgress.catch(() => {})
    }
    if (cacheError || recreationInProgress) return
    if (isPendingCollectionState(persistentState)) await persistentState.promise
    if (
      persistentState.status !== "ready" ||
      !activeReplicationConfig ||
      !replicationAuthority
    ) {
      throw new Error("Replication is not ready for credential refresh")
    }
    const previousState = persistentState
    const previousConfig = activeReplicationConfig
    const session = replicationAuthority.session
    if (getSessionCacheScope(session) !== cacheScope)
      throw new Error("Replication authority changed")
    if (!previousConfig.httpHost) {
      // Local streams renew together after the barrier, retaining RxDB state.
      replicationAuthority = { session, expiresAt }
      return
    }
    disposeInitialSync()
    const generation = ++cleanupGeneration
    const isCurrent = () => !isStaleInitialization(generation)
    // Invalidate old requests before waiting for socket/storage cancellation.
    await previousState.replicationState.cancel()
    const recipientId = await getRealtimeRecipientId(session, expiresAt)
    if (!isCurrent()) throw new Error("Replication authority changed")
    const nextConfig: ReplicationConfig<TDoc> = {
      ...previousConfig,
      recipientId,
      accessTokenExpiresAt: expiresAt,
      isCurrent,
    }
    const replicationState = await createReplication(nextConfig)
    if (!isCurrent()) {
      await replicationState.cancel()
      throw new Error("Replication authority changed")
    }
    replicationAuthority = { session, expiresAt }
    activeReplicationConfig = nextConfig
    persistentState = { ...previousState, replicationState }
    observeInitialSync(replicationState)
    triggerAllUpdates()
  }

  function Provider({ children }: { children: ReactNode }) {
    const { appSyncEventsHttpEndpoint, graphqlEndpoint, orgId, wsEndpoint } =
      useRuntimeConfig()
    const { state: rxDbState } = useRxDb()
    const { session, expiresAt } = useAuth()
    const cacheScope = getSessionCacheScope(session)
    const scopeKey = JSON.stringify([
      orgId,
      getSessionCacheScope(session),
      "clientId" in session || session.delegation ? session : null,
    ])

    const db = rxDbState.status === "ready" ? rxDbState.db : null
    const rxCollection = db ? config.getRxCollection(db) : null
    // Effective owner for recreation checks; addresses come from the session.
    const userId = session.userId
    const isHydrated = useSyncExternalStore(
      subscribeToHydration,
      getHydratedSnapshot,
      getServerSnapshot,
    )

    const clearAndRetry = async () => {
      if (!db) throw new Error("No database to clear")
      await resetAndReloadRxDb({ databaseName: db.name, userId: cacheScope })
    }

    // Local state to trigger re-renders when singleton changes
    const [, forceUpdate] = useState({})

    // Register forceUpdate callback for registry-triggered recreation
    useEffect(() => {
      const callback = () => forceUpdate({})
      forceUpdateCallbacks.add(callback)
      return () => {
        forceUpdateCallbacks.delete(callback)
      }
    }, [])

    useEffect(() => {
      const cancelPreviousReplication = resetForScopeChange(
        scopeKey,
        rxCollection,
      )

      if (!cancelPreviousReplication) {
        return
      }

      // Flush the reset singleton state into context immediately so consumers stop
      // reading the previous org's ready collection while the new scope initializes.
      forceUpdate({})
    }, [scopeKey, rxCollection])

    useEffect(() => {
      let cancelled = false

      if (!db || !rxCollection) {
        return
      }

      // Atomic check-and-set to prevent race conditions where multiple components
      // could both see status as waiting before either sets initializing
      // Also check initializationInProgress to prevent React 18 Strict Mode double-init
      if (
        !canInitializeCollectionForScope({
          activeScopeKey,
          initializationInProgress,
          nextScopeKey: scopeKey,
          persistentStatus: persistentState.status,
        })
      ) {
        return
      }

      // Type guard: canInitializeCollectionForScope returning true guarantees
      // we're in "waiting-for-rxdb" state, but TypeScript can't infer this.
      if (persistentState.status !== "waiting-for-rxdb") {
        return
      }

      // Mark initialization as in progress BEFORE any async work
      initializationInProgress = true
      activeScopeKey = scopeKey
      sessionCacheScope = cacheScope
      replicationAuthority = { session, expiresAt }
      registerReplication(
        config.name,
        registeredRecreateReplication,
        refreshCredentials,
        () => {
          if (persistentState.status === "ready") {
            persistentState.replicationState.reSync()
          }
        },
      )

      // Capture generation to detect if cleanup was called during initialization
      const startGeneration = cleanupGeneration

      // Preserve the existing promise/resolvers, just change status
      const previousState = persistentState

      // Mark as initializing immediately after the check to minimize race window
      persistentState = {
        ...previousState,
        status: "initializing",
      }

      const baseConfig = {
        collection: rxCollection,
        cacheScope: sessionCacheScope,
        pullQueryBuilder: config.pullQueryBuilder,
        deletedField: config.deletedField,
        replicationIdentifier: config.replicationIdentifier ?? config.name,
        streamMode: config.streamMode ?? "documents",
        pullResultKey: config.pullResultKey,
        appSyncChannel: config.appSyncChannel,
        graphqlEndpoint,
        wsEndpoint,
        httpHost: appSyncEventsHttpEndpoint,
        accessTokenExpiresAt: expiresAt,
        session,
        isCurrent: () => !isStaleInitialization(startGeneration),
      }

      const replicationConfig = {
        ...baseConfig,
        ...(config.pullStreamQueryBuilder
          ? { pullStreamQueryBuilder: config.pullStreamQueryBuilder }
          : {}),
        ...(config.pushQueryBuilder && config.pushResultKey
          ? {
              pushQueryBuilder: config.pushQueryBuilder,
              pushResultKey: config.pushResultKey,
            }
          : { pushQueryBuilder: undefined, pushResultKey: undefined }),
      }

      const initializeReplication = async () => {
        try {
          const cacheScope = getSessionCacheScope(session)
          let effectiveExpiresAt: number
          let recipientId: string | undefined
          do {
            effectiveExpiresAt = await getReplicationExpiry(
              cacheScope,
              expiresAt,
            )
            recipientId = await getRealtimeRecipientId(
              session,
              effectiveExpiresAt,
            )
            if (isStaleInitialization(startGeneration)) return
          } while (
            getReplicationExpiry(cacheScope, expiresAt) !== effectiveExpiresAt
          )
          if (isStaleInitialization(startGeneration)) return
          replicationAuthority = { session, expiresAt: effectiveExpiresAt }
          const resolvedConfig: ReplicationConfig<TDoc> = {
            ...replicationConfig,
            recipientId,
            accessTokenExpiresAt: effectiveExpiresAt,
          }
          const replicationState = await createReplication(resolvedConfig)

          // NOTE: We intentionally do NOT cancel the replication even if the React effect
          // was cancelled (e.g., during React 18 Strict Mode double-mount).
          // Cancelling would close the WebSocket connection. Instead, we let the
          // replication stay alive and proceed to update module state to "ready".
          // The second mount will see status != "waiting-for-rxdb" and skip initialization.

          const options = rxdbCollectionOptions({
            rxCollection,
            startSync: true,
          })
          const pendingCommits = new Set<Promise<unknown>>()
          const collection: Collection<TDoc, string> = createCollection({
            ...options,
            sync: {
              ...options.sync,
              sync: (params) =>
                options.sync.sync({
                  ...params,
                  commit: (signal) => {
                    const receipt = params.commit(signal)
                    if (receipt !== true) {
                      pendingCommits.add(receipt)
                      void receipt.then(
                        () => pendingCommits.delete(receipt),
                        () => pendingCommits.delete(receipt),
                      )
                    }
                    return receipt
                  },
                }),
            },
          })

          if (config.createIndexes) {
            config.createIndexes(collection)
          }

          // If cleanup/retry was called, cancel replication and bail out.
          // Note: initializationInProgress was already reset by cleanup/retry.
          if (isStaleInitialization(startGeneration)) {
            try {
              await replicationState.cancel()
              await collection.cleanup()
            } catch {
              // Ignore - replication may already be cancelled
            }
            return
          }

          // NOTE: We proceed even if the React effect's `cancelled` flag is set
          // (e.g., during React 18 Strict Mode double-mount). The replication is
          // already created and we want to keep it alive. The module state will be
          // updated to "ready" so the second mount will reuse it.
          // However, if cleanup() was called (checked above), we DO abort.

          // Resolve the promise for Suspense integration
          if (isPendingCollectionState(persistentState)) {
            persistentState.resolve(collection)
          } else {
            console.error("Unexpected state during initialization completion")
          }

          persistentState = {
            status: "ready",
            collection,
            replicationState,
            // Keep the same promise instance that is now resolved
            promise: persistentState.promise,
          }

          // Store rxCollection at module level for registry access
          moduleRxCollection = rxCollection
          activeReplicationConfig = resolvedConfig
          awaitQueryPropagation = async () => {
            // RxDB first-in-sync includes persistence and its change events.
            // The adapter can still be buffering its local scan or applying
            // asynchronous TanStack transactions. Await their actual receipts.
            await collection.preload()
            await Promise.all([...pendingCommits])
          }
          observeInitialSync(replicationState)

          initializationInProgress = false

          // Every mounted Provider shares this singleton state. Notify all of
          // them regardless of which instance started initialization.
          triggerAllUpdates()
        } catch (error) {
          // If cleanup/retry was called, bail out (flag already reset by them)
          if (isStaleInitialization(startGeneration)) {
            return
          }

          console.error(
            `Failed to initialize ${config.name} replication:`,
            error,
          )

          const errorObj = asError(error)

          // Reject the promise for Suspense integration
          if (isPendingCollectionState(persistentState)) {
            persistentState.reject(errorObj)
          } else {
            console.error("Unexpected state during initialization failure")
          }

          persistentState = {
            status: "error",
            error: errorObj,
            // Keep the same promise instance that is now rejected
            promise: persistentState.promise,
          }

          initializationInProgress = false

          // Ensure the app-level recovery surface updates even when another
          // Provider instance won the initialization race.
          triggerAllUpdates()
        }
      }

      initializeReplication().catch((error) => {
        if (cancelled || isStaleInitialization(startGeneration)) {
          return
        }

        console.error(
          `Unhandled error in ${config.name} initialization:`,
          error,
        )
        // Fallback error handling in case the async function throws before try block
        const errorObj = asError(error)

        if (isPendingCollectionState(persistentState)) {
          persistentState.reject(errorObj)
        }

        persistentState = {
          status: "error",
          error: errorObj,
          promise: persistentState.promise,
        }

        initializationInProgress = false

        triggerAllUpdates()
      })

      // Cleanup function - sets cancelled flag but does NOT cancel replication
      // The replication persists at module level across unmounts to keep WebSocket alive
      return () => {
        cancelled = true
        // We do NOT cancel the replication or reset state here.
        // The async initialization will complete and store the replication in module state.
        // This ensures WebSocket connections persist across React's double-mount (Strict Mode)
        // and across page navigation.
      }
    }, [
      appSyncEventsHttpEndpoint,
      cacheScope,
      db,
      rxCollection,
      graphqlEndpoint,
      scopeKey,
      wsEndpoint,
      session,
      expiresAt,
    ])

    useEffect(() => {
      if (!config.resetReplicationOnReadyKey || !rxCollection) {
        return
      }

      let cancelled = false

      const resetWhenReady = async () => {
        try {
          await getCollectionPromise()
        } catch (error) {
          console.error(
            `Failed to wait for ${config.name} before replication reset:`,
            error,
          )
          return
        }

        if (
          cancelled ||
          persistentState.status !== "ready" ||
          activeScopeKey !== scopeKey
        ) {
          return
        }

        const storageKey = [
          "pf",
          orgId,
          scopeKey,
          config.name,
          "replication-reset",
          config.resetReplicationOnReadyKey,
        ].join(":")

        if (completedReplicationResetKeys.has(storageKey)) {
          return
        }

        try {
          if (window.localStorage.getItem(storageKey) === "done") {
            completedReplicationResetKeys.add(storageKey)
            return
          }
        } catch (error) {
          console.warn(
            `Unable to read ${config.name} replication reset marker:`,
            errorMessage(error),
          )
        }

        if (resetReplicationInProgress) {
          return
        }

        resetReplicationInProgress = true
        recreateReplication(
          {
            appSyncEventsHttpEndpoint,
            graphqlEndpoint,
            userId,
            wsEndpoint,
          },
          rxCollection,
        )
          .then(() => {
            completedReplicationResetKeys.add(storageKey)
            try {
              window.localStorage.setItem(storageKey, "done")
            } catch (error) {
              console.warn(
                `Unable to write ${config.name} replication reset marker:`,
                errorMessage(error),
              )
            }
          })
          .catch((error) => {
            console.error(`Failed to reset ${config.name} replication:`, error)
          })
          .finally(() => {
            resetReplicationInProgress = false
          })
      }

      resetWhenReady()

      return () => {
        cancelled = true
      }
    }, [
      appSyncEventsHttpEndpoint,
      graphqlEndpoint,
      orgId,
      rxCollection,
      scopeKey,
      userId,
      wsEndpoint,
    ])

    // Memoize recreateReplication to avoid new function reference each render
    // Note: persistentState is module-level so we access it directly in the callback
    const recreateReplicationCallback = useCallback(
      async (runtimeConfig: ReplicationRuntimeConfig) => {
        if (activeScopeKey !== scopeKey) {
          throw new Error("Replication authority changed")
        }
        // Wait for collection to be ready if not yet
        if (persistentState.status !== "ready") {
          console.log(
            `${config.name} not ready (${persistentState.status}), waiting for collection...`,
          )
          try {
            await getCollectionPromise()
            console.log(`${config.name} collection is now ready`)
          } catch (error) {
            console.error(
              `Failed to wait for ${config.name} collection:`,
              error,
            )
            return
          }
        }

        // After awaiting, persistentState should be updated (it's module-level)
        if (persistentState.status !== "ready") {
          console.error(
            `${config.name} still not ready after awaiting - cannot recreate replication`,
          )
          return
        }

        if (!rxCollection) {
          console.error(
            `Cannot recreate ${config.name} replication - rxCollection not available`,
          )
          return
        }
        if (activeScopeKey !== scopeKey) {
          throw new Error("Replication authority changed")
        }
        await recreateReplication(runtimeConfig, rxCollection)
      },
      [rxCollection, scopeKey],
    )

    // Scope resets replace the singleton; never retain its previous context value.
    const contextValue: CollectionContextValue<TDoc> = {
      db,
      rxCollection,
      initialSync,
      retryInitialSync: () => {
        if (activeScopeKey === scopeKey && persistentState.status === "ready") {
          if (initialSync.status === "error") {
            initialSync = { status: "loading" }
            triggerAllUpdates()
          }
          persistentState.replicationState.reSync()
        }
      },
      state: persistentState,
      collectionPromise: getCollectionPromise(),
      recreateReplication: recreateReplicationCallback,
    }

    // Effects cancel old replication after render. Do not publish the previous
    // authority's already-ready singleton during that intervening render.
    if (
      activeScopeKey !== scopeKey ||
      (persistentState.status === "ready" &&
        moduleRxCollection !== rxCollection)
    )
      return null

    const databaseError =
      cacheError ??
      (persistentState.status === "error" ? persistentState.error : null)
    if (recreationInProgress && !databaseError) return null

    return (
      <Context.Provider value={contextValue}>
        {isHydrated ? (
          databaseError ? (
            <DatabaseErrorUI error={databaseError} onRetry={clearAndRetry} />
          ) : (
            children
          )
        ) : null}
      </Context.Provider>
    )
  }

  function useCollection() {
    const context = useContext(Context)
    if (!context) {
      throw new Error(
        `use${config.name}Collection must be used within ${config.name}CollectionProvider`,
      )
    }
    return context
  }

  /**
   * Optional variant that returns null if not within provider.
   * Useful for components that may render outside the provider context.
   */
  function useCollectionOptional(): CollectionContextValue<TDoc> | null {
    return useContext(Context)
  }

  return {
    Provider,
    useCollection,
    useCollectionOptional,
    cleanup,
  }
}
