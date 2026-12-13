import type { TFunction } from "i18next"
export const AUTHORIZATION_TABS = [
  { id: "access", label: (t: TFunction) => t("Access") },
  { id: "explorer", label: (t: TFunction) => t("Explorer") },
  { id: "policies", label: (t: TFunction) => t("Policies") },
  { id: "schema", label: (t: TFunction) => t("Schema") },
] as const

export type AuthorizationTabId = (typeof AUTHORIZATION_TABS)[number]["id"]

export const parseAuthorizationTab = (
  segment: string | undefined,
): AuthorizationTabId | null => {
  if (segment === undefined) return "access"
  const match = AUTHORIZATION_TABS.find((tab) => tab.id === segment)
  return match?.id ?? null
}

export const authorizationTabHref = (tab: AuthorizationTabId): string =>
  `/settings/cedar/${tab}`
