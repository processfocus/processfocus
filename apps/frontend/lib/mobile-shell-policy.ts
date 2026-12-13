import type { TFunction } from "i18next"
import { getPlatformTranslator } from "@/lib/platform-translations"

export type ShellSectionKey =
  | "dashboard"
  | "todos"
  | "processes"
  | "executions"
  | "orgchart"
  | "settings"
  | "authorization"

export interface ShellNavigationItem {
  id: ShellSectionKey
  label: string
  description: string
}

interface ShellPolicyInput {
  t?: TFunction
  isMobile: boolean
  section: ShellNavigationItem | undefined
}

interface ShellHeaderPolicy {
  title: string
  subtitle: string | null
  showWorkspaceLabel: boolean
  showThemeToggle: boolean
  showProfileDetails: boolean
  showRealtimeStatus: boolean
  showGlobalSearch: boolean
  compact: boolean
  showThemeMenu: boolean
}

interface ShellPolicy {
  header: ShellHeaderPolicy
}

export function getShellSectionLabel(
  section: ShellNavigationItem | undefined,
  isMobile: boolean,
  t = getPlatformTranslator({}),
): string {
  if (!section) {
    return "Process Focus"
  }

  if (isMobile && section.id === "dashboard") {
    return t("Home")
  }

  return section.label
}

export function getShellSectionDescription(
  section: Pick<ShellNavigationItem, "id" | "description"> | undefined,
  isMobile: boolean,
  t = getPlatformTranslator({}),
): string {
  if (!section) {
    return t("Operate with clarity")
  }

  if (isMobile && section.id === "dashboard") {
    return t("My to-dos and quick actions")
  }

  return section.description
}

export function isExecutionsPath(pathname: string): boolean {
  return pathname === "/executions" || pathname.startsWith("/executions/")
}

export function shouldPrefetchShellLinks(pathname: string): boolean {
  // Keep in sync with top-level routes in AppSidebar items.
  // New overview routes must be added here to retain prefetching.
  return (
    pathname === "/" ||
    pathname === "/to-dos" ||
    pathname === "/processes" ||
    pathname === "/executions" ||
    pathname === "/org-chart" ||
    pathname === "/settings" ||
    pathname === "/settings/cedar"
  )
}

export function getShellPolicy({
  isMobile,
  section,
  t,
}: ShellPolicyInput): ShellPolicy {
  const title = getShellSectionLabel(section, isMobile, t)
  const subtitle = getShellSectionDescription(section, isMobile, t)

  if (isMobile) {
    return {
      header: {
        title,
        subtitle: null,
        showWorkspaceLabel: false,
        showThemeToggle: false,
        showProfileDetails: false,
        showRealtimeStatus: false,
        showGlobalSearch: false,
        compact: true,
        showThemeMenu: true,
      },
    }
  }

  return {
    header: {
      title,
      subtitle,
      showWorkspaceLabel: true,
      showThemeToggle: true,
      showProfileDetails: true,
      showRealtimeStatus: true,
      showGlobalSearch: true,
      compact: false,
      showThemeMenu: false,
    },
  }
}
