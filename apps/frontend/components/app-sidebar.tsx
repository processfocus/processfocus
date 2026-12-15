"use client"

import type { TFunction } from "i18next"
import {
  LogOut,
  type LucideIcon,
  Network,
  ShieldCheck,
  UserCog,
} from "lucide-react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { Button } from "@pf/shadcn-components"
import { BrowserOnly } from "@/components/browser-only"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  useSidebar,
} from "@/components/ui/sidebar"
import { useIsMobile } from "@/hooks/use-mobile"
import { performClientLogout } from "@/lib/auth/logout"
import {
  type ShellSectionKey,
  getShellSectionDescription,
  getShellSectionLabel,
  isExecutionsPath,
  shouldPrefetchShellLinks,
} from "@/lib/mobile-shell-policy"
import type { OrgIdentity } from "@/lib/types/org-identity"
import { cn } from "@/lib/utils"

// RxDB/TanStack DB collection providers must not run during Lambda SSR.
const ExecutionCountBadge = dynamic(() => import("./execution-count-badge"), {
  ssr: false,
})
const TodoCountBadge = dynamic(() => import("./todo-count-badge"), {
  ssr: false,
})

// Dynamically import SidebarLists with SSR disabled - it uses useQuery for client-side data fetching
const SidebarLists = dynamic(
  () => import("./sidebar-lists").then((mod) => mod.SidebarLists),
  { ssr: false },
)

const SidebarStatsViews = dynamic(
  () => import("./sidebar-stats-views").then((mod) => mod.SidebarStatsViews),
  { ssr: false },
)

interface AppSidebarProps {
  orgIdentity: OrgIdentity | null
  version: string
  showSettings: boolean
  showAuthorization: boolean
}

export function getNavigation(t: TFunction): Array<{
  id: ShellSectionKey
  label: string
  description: string
  url: string
  icon?: LucideIcon
}> {
  return [
    {
      id: "dashboard",
      label: t("Dashboard"),
      description: t("Summary metrics and SLA insights"),
      url: "/",
    },
    {
      id: "todos",
      label: t("My To-Dos"),
      description: t("Tasks that need your attention"),
      url: "/to-dos",
    },
    {
      id: "processes",
      label: t("Processes"),
      description: t("Browse and start business processes"),
      url: "/processes",
    },
    {
      id: "executions",
      label: t("Executions"),
      description: t("Monitor live and historical instances"),
      url: "/executions",
    },
    {
      id: "orgchart",
      label: t("Org Chart"),
      description: t("View organization structure and roles"),
      url: "/org-chart",
      icon: Network,
    },
    {
      id: "settings",
      label: t("Users & Sign-in"),
      description: t(
        "Manage users, invitations, roles, and sign-in providers.",
      ),
      url: "/settings",
      icon: UserCog,
    },
    {
      id: "authorization",
      label: t("Authorisation"),
      description: t("Policies, schema, and access"),
      url: "/settings/cedar",
      icon: ShieldCheck,
    },
  ]
}

// Eligibility only: enabled links use the default shared shell, never full prefetch.
const prefetchByItemId: Partial<Record<ShellSectionKey, boolean>> = {
  todos: true,
  processes: true,
  executions: true,
  settings: false,
  authorization: false,
}

export function AppSidebar({
  orgIdentity,
  version,
  showSettings,
  showAuthorization,
}: AppSidebarProps) {
  const t = usePlatformTranslator()
  const pathname = usePathname()
  const isMobile = useIsMobile()
  const { closeMobileSidebar } = useSidebar()
  const displayName =
    orgIdentity?.acronym ?? orgIdentity?.name ?? "Process Focus"
  const shouldPrefetchLinks = shouldPrefetchShellLinks(pathname)

  const handleLogout = () => performClientLogout()

  const visibleItems = getNavigation(t).filter((item) => {
    if (item.id === "settings") return showSettings
    if (item.id === "authorization") return showAuthorization
    return true
  })

  return (
    <Sidebar variant="sidebar">
      <SidebarHeader>
        <Link href="/" onClick={closeMobileSidebar} prefetch={false}>
          <div className="mb-8 flex items-start gap-3 text-slate-900 dark:text-white">
            <span className="inline-flex h-10 w-13 items-center justify-center rounded-xl bg-blue-600 font-semibold text-white mt-2">
              PF
            </span>
            <div>
              <p className="text-lg font-semibold" data-testid="org-name">
                {displayName}
              </p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {t("Business process control center v{{version}}", { version })}
              </p>
            </div>
          </div>
        </Link>
      </SidebarHeader>
      <SidebarContent className="">
        <SidebarGroup>
          <SidebarGroupContent className="mb-8 text-slate-900">
            <nav className="space-y-1">
              {visibleItems.map((item) => {
                const isActive =
                  pathname === item.url ||
                  (item.id === "settings" &&
                    pathname.startsWith("/settings/") &&
                    !pathname.startsWith("/settings/cedar")) ||
                  (item.id === "executions" && isExecutionsPath(pathname)) ||
                  (item.id === "authorization" &&
                    pathname.startsWith("/settings/cedar/"))
                const Icon = item.icon

                return (
                  <Link
                    key={item.id}
                    href={item.url}
                    onClick={closeMobileSidebar}
                    prefetch={
                      item.id === "authorization" ||
                      (shouldPrefetchLinks &&
                        !isMobile &&
                        prefetchByItemId[item.id] !== false)
                        ? null
                        : false
                    }
                    className={cn(
                      "block w-full rounded-xl border px-4 py-3 text-left transition",
                      isActive
                        ? "border-blue-500 bg-blue-50 text-blue-600 shadow-sm dark:border-blue-400 dark:bg-blue-500/10 dark:text-blue-200"
                        : "border-transparent text-slate-600 hover:border-slate-200 hover:bg-slate-100/70 dark:text-slate-300 dark:hover:border-slate-700 dark:hover:bg-slate-800/60",
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        {Icon && (
                          <Icon
                            aria-hidden="true"
                            className="h-4 w-4 shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold">
                            {getShellSectionLabel(item, isMobile, t)}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {getShellSectionDescription(item, isMobile, t)}
                          </p>
                        </div>
                      </div>
                      {item.id === "executions" && (
                        <BrowserOnly>
                          <ExecutionCountBadge />
                        </BrowserOnly>
                      )}
                      {item.id === "todos" && (
                        <BrowserOnly>
                          <TodoCountBadge />
                        </BrowserOnly>
                      )}
                    </div>
                  </Link>
                )
              })}
              <BrowserOnly
                fallback={
                  <p role="status" className="px-4 py-3 text-sm text-slate-500">
                    {t("Loading navigation…")}
                  </p>
                }
              >
                <SidebarLists />
                <SidebarStatsViews />
              </BrowserOnly>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup />
      </SidebarContent>
      <SidebarFooter className="mb-8">
        <div className="border-t border-slate-200 p-4 dark:border-slate-700">
          <Button
            variant="ghost"
            className="w-full justify-start"
            onClick={handleLogout}
            data-testid="sidebar-logout-button"
          >
            <LogOut className="mr-2 h-4 w-4" />
            {t("Logout")}
          </Button>
        </div>
      </SidebarFooter>
    </Sidebar>
  )
}
