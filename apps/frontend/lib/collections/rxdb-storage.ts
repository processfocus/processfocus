import type { RxStorage } from "rxdb/plugins/core"
import { getRxStorageLocalstorage } from "rxdb/plugins/storage-localstorage"

export const isStorageQuotaError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "name" in error &&
  error.name === "QuotaExceededError"

export function getDashboardLocalStorage(): RxStorage<unknown, unknown> {
  const storage = getRxStorageLocalstorage()
  const createStorageInstance: typeof storage.createStorageInstance = async (
    params,
  ) => {
    const instance = await storage.createStorageInstance(params)
    if (params.collectionName !== "execution") return instance

    const bulkWrite = instance.bulkWrite.bind(instance)
    instance.bulkWrite = async (rows, context) => {
      if (rows.length <= 1) return bulkWrite(rows, context)
      // RxDB can combine pull pages, and localStorage has no reliable free-space
      // estimate. Publish at most one row per notification, keeping pull paging
      // unchanged. A failed notification cannot be retried after the row write.
      const errors: Awaited<ReturnType<typeof bulkWrite>>["error"] = []
      for (const row of rows) {
        const result = await bulkWrite([row], context)
        errors.push(...result.error)
      }
      return { error: errors }
    }
    return instance
  }
  return {
    name: storage.name,
    rxdbVersion: storage.rxdbVersion,
    createStorageInstance,
  }
}
