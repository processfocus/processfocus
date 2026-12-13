import "server-only"
import {
  JourneyTimeline,
  type TimelineItemData,
} from "@/components/journey-timeline"
import { getSessionWithTokenAndExpiry } from "@/lib/auth/session"
import { withSessionRetry } from "@/lib/auth/with-session-retry"
import { getDashboardIdentity } from "@/lib/dashboard-identity"
import { createServerGraphqlClient } from "@/lib/graphql/server-client"
import { getRecoveryLocales } from "@/lib/org-identity"
import { getPlatformTranslator } from "@/lib/platform-translations"

const graphqlNamePattern = /^[_A-Za-z][_0-9A-Za-z]*$/

function assertGraphqlName(name: string, label: string) {
  if (!graphqlNamePattern.test(name)) {
    throw new Error(`Invalid GraphQL ${label}: ${name}`)
  }
}

async function StatsTimeline({
  queryName,
  renderer,
}: {
  queryName: string
  renderer: string
}) {
  assertGraphqlName(queryName, "stats view query name")

  const session = await getSessionWithTokenAndExpiry()
  const t = getPlatformTranslator(
    session
      ? (await getDashboardIdentity(session.accessToken)).locales
      : await getRecoveryLocales(),
  )
  if (!session) {
    return (
      <div className="rounded-lg bg-red-50 p-4 text-red-700 dark:bg-red-900/20 dark:text-red-400">
        <p className="font-medium">{t("Authentication required")}</p>
        <p className="text-sm">{t("Please sign in to view this data.")}</p>
      </div>
    )
  }

  const client = createServerGraphqlClient(session.accessToken)

  const query = `
    query StatsData {
      ${queryName} {
        items {
          id
          label
          currentStatus
          startDate
          endDate
          segments {
            status
            startDate
            endDate
          }
        }
      }
    }
  `

  try {
    const result = await client.request(query)
    // biome-ignore lint/suspicious/noExplicitAny: Dynamic query result
    const data = (result as any)[queryName] as { items: TimelineItemData[] }

    if (!data || data.items.length === 0) {
      return (
        <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {t("No data available for this view yet.")}
        </div>
      )
    }

    switch (renderer) {
      case "timeline":
        return <JourneyTimeline items={data.items} now={Date.now()} />
      default:
        return (
          <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
            {t("Unknown renderer type: {{renderer}}", { renderer })}
          </div>
        )
    }
  } catch (error) {
    console.error("Stats data fetch failed", error)
    return (
      <div className="rounded-lg bg-red-50 p-4 text-red-700 dark:bg-red-900/20 dark:text-red-400">
        <p className="font-medium">{t("Error loading data")}</p>
        <p className="text-sm">
          {t("Something went wrong loading this view. Please try again later.")}
        </p>
      </div>
    )
  }
}

export const StatsTimelineData = withSessionRetry(StatsTimeline)
