"use client"

import { type UseQueryResult, useQuery } from "@tanstack/react-query"
import { useContext } from "react"
import type { BrowserFormSchema } from "@pf/form/effect-schema-form"
import { DevFormRevision, StaleBrowserFormError } from "@/lib/dev/form-revision"
import { loadBrowserFormDefinition } from "@/lib/frontend-form-loaders"
import { organisationFormRevision } from "@/lib/organisation-form-loaders"

export function useBrowserFormDefinition(
  stepPath: string,
  enabled = true,
): UseQueryResult<BrowserFormSchema> {
  const expectedRevision = useContext(DevFormRevision)
  return useQuery({
    queryKey: [
      "browserFormDefinition",
      stepPath,
      expectedRevision,
      organisationFormRevision,
    ],
    queryFn: async () => {
      // GraphQL readiness and Next Fast Refresh can arrive in either order.
      if (expectedRevision && expectedRevision !== organisationFormRevision)
        throw new StaleBrowserFormError()
      return loadBrowserFormDefinition(stepPath)
    },
    enabled,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  })
}
