"use client"

import { createContext } from "react"

/** Browser form revision advertised by the running local GraphQL server. */
export const DevFormRevision = createContext<string | undefined>(undefined)

export class StaleBrowserFormError extends Error {
  constructor() {
    // Keep this diagnostic in sync with the English key in StaleBrowserFormRecovery.
    super("This form has changed. Reload the page to open the current version.")
  }
}
