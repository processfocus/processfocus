import ClientPage from "./client"
import { getFrontendManifest } from "@/lib/frontend-manifest-store"

// The authenticated shell can omit this page while checking the session.
export const instant = false

export default function Page() {
  return (
    <ClientPage
      hiddenCatalogPaths={
        getFrontendManifest().processes.hiddenCatalogPaths ?? []
      }
    />
  )
}
