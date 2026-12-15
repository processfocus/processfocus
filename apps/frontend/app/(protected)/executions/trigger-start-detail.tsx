import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { TFunction } from "i18next"
import { useRouter } from "next/navigation"
import { DateTimeDisplay } from "@pf/shadcn-components/date-time-display"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { useGraphqlClient } from "@/lib/graphql/client-provider"
import {
  type TriggerStart,
  retryTriggerStartMutation,
} from "@/lib/graphql/execution-queries"

export function triggerStatusLabel(status: string, t: TFunction) {
  switch (status) {
    case "Pending":
      return t("Pending")
    case "Retrying":
      return t("Retrying")
    case "Failed":
      return t("Failed")
    case "Started":
      return t("Started")
    default:
      return status
  }
}

export function TriggerStartDetail({ start }: { start: TriggerStart }) {
  const t = usePlatformTranslator()
  const client = useGraphqlClient()
  const queries = useQueryClient()
  const router = useRouter()
  const retry = useMutation({
    mutationFn: async () => {
      const result = await client.request(retryTriggerStartMutation, {
        id: start.id,
      })
      if (!result.retryTriggerStart) throw new Error("Retry unavailable")
    },
    onSuccess: () => {
      // Follow the same ID as it moves out of the Failed filter.
      router.replace(`/executions/${encodeURIComponent(start.id)}?filter=all`, {
        scroll: false,
      })
    },
    onSettled: () =>
      queries.invalidateQueries({ queryKey: ["executionTriggerStarts"] }),
  })

  return (
    <section className="space-y-3 rounded-xl border p-4 text-sm wrap-anywhere">
      <h3 className="font-semibold">
        {t("Trigger start")}: {start.triggerId} ·{" "}
        {triggerStatusLabel(start.status, t)}
      </h3>
      <p>
        {t("Accepted")}{" "}
        <DateTimeDisplay kind="timestamp" value={start.acceptedAt} />
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt>{t("Event reference")}</dt>
        <dd>{start.eventReference}</dd>
        {Object.entries(start.source).map(([key, value]) => (
          <div key={key} className="contents">
            <dt>{key}</dt>
            <dd>
              <bdi>{value}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      {start.history.length > 0 && (
        <>
          <h4 className="font-semibold">{t("Attempt history")}</h4>
          <ol className="space-y-1">
            {start.history.map(({ at, status, error, attemptNumber }) => (
              <li key={attemptNumber}>
                <DateTimeDisplay kind="timestamp" value={at} /> ·{" "}
                {triggerStatusLabel(status, t)} {error}
              </li>
            ))}
          </ol>
        </>
      )}
      {start.error && start.error !== start.history.at(-1)?.error && (
        <p>{start.error}</p>
      )}
      {start.nextAttemptAt && (
        <p>
          {t("Next attempt")}{" "}
          <DateTimeDisplay kind="timestamp" value={start.nextAttemptAt} />
        </p>
      )}
      {start.status === "Failed" && start.canRetry && (
        <>
          <button
            type="button"
            className="cursor-pointer rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white disabled:opacity-50"
            disabled={retry.isPending}
            onClick={() => retry.mutate()}
          >
            {t("Retry trigger start")}
          </button>
          {retry.isError && (
            <p role="alert">
              {t(
                "Could not retry this trigger start. Check your access and try again.",
              )}
            </p>
          )}
        </>
      )}
    </section>
  )
}
