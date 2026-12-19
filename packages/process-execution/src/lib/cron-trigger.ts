import { DateTime, Effect } from "effect"
import { type Organisation, cronTriggers, normalizePath } from "@pf/process"
import {
  buildCronExecutionId,
  getCronBindingFingerprint,
  getCronScheduleFingerprint,
} from "../cron"

const weekdays = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
]

/** Resolve only from the active manifest. The clock supplies no authority or input. */
export const resolveOccurrence = (
  org: Organisation,
  fingerprint: string | undefined,
  scheduledFor: string,
) =>
  Effect.try({
    try: () => {
      const matches = cronTriggers(org).filter(
        ({ entry }) =>
          getCronBindingFingerprint(entry, org.timeZone) === fingerprint,
      )
      const trigger = matches[0]
      if (!fingerprint || !trigger || matches.length !== 1)
        throw new Error("Unknown or ambiguous schedule")

      // EventBridge emits UTC instants. Round-trip to reject calendar overflow.
      const instant = DateTime.makeUnsafe(scheduledFor)
      const eventReference = DateTime.formatIso(instant)
      if (
        scheduledFor !== eventReference &&
        scheduledFor !== eventReference.replace(".000Z", "Z")
      )
        throw new Error("Invalid scheduled instant")
      const { cron, processPath } = trigger.entry
      const local = DateTime.toParts(
        DateTime.setZoneNamedUnsafe(instant, cron.timeZone ?? org.timeZone),
      )
      if (
        local.second !== 0 ||
        local.millisecond !== 0 ||
        (cron.type === "hourly"
          ? local.minute !== cron.minute
          : local.minute !== cron.at.minute || local.hour !== cron.at.hour) ||
        (cron.type === "weekly" && weekdays[local.weekDay] !== cron.weekday) ||
        (cron.type === "monthly" && local.day !== cron.dayOfMonth)
      )
        throw new Error("Instant does not match schedule")
      return {
        // The old bridge keys executions by the manifest entry alone.
        id: buildCronExecutionId(
          eventReference,
          getCronScheduleFingerprint(trigger.entry),
        ),
        triggerId: trigger.triggerId,
        processPath,
        eventReference,
        source: {
          scheduleFingerprint: fingerprint,
          startStepPath: normalizePath(trigger.start.step.node.path),
        },
      }
    },
    catch: () => "binding" as const,
  })
