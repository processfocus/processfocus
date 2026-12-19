import { createHash } from "node:crypto"
import type { CronEntryMetadata } from "@pf/process"

export const SCHEDULER_CLIENT_ID = "scheduler"
export const SCHEDULE_FINGERPRINT_PATTERN = /^[0-9a-fA-F]{64}$/

/** Hash the parsed deploy manifest entry, including its canonical key order. */
export const getCronScheduleFingerprint = (entry: CronEntryMetadata): string =>
  createHash("sha256").update(JSON.stringify(entry)).digest("hex")

/** Trusted intake must also bind the zone stored outside the legacy AWS entry. */
export const getCronBindingFingerprint = (
  entry: CronEntryMetadata,
  organisationTimeZone: string,
): string =>
  entry.cron.timeZone
    ? getCronScheduleFingerprint(entry)
    : createHash("sha256")
        .update(JSON.stringify({ entry, organisationTimeZone }))
        .digest("hex")

const parseScheduledForUnixSeconds = (scheduledFor: string): number => {
  const scheduledForMs = Date.parse(scheduledFor)

  if (Number.isNaN(scheduledForMs)) {
    throw new Error(`Invalid scheduledFor timestamp: ${scheduledFor}`)
  }

  const scheduledForSeconds = Math.floor(scheduledForMs / 1000)

  if (scheduledForSeconds < 0 || scheduledForSeconds > 0xffff_ffff) {
    throw new Error(`Scheduled timestamp is out of range: ${scheduledFor}`)
  }

  return scheduledForSeconds
}

const formatUuidLike = (bytes: Buffer): string => {
  const hex = bytes.toString("hex")

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * Derives deterministic cron execution IDs from the scheduled fire time and a
 * per-schedule fingerprint.
 *
 * This follows the same idempotency idea described for EventBridge Scheduler /
 * Step Functions at:
 * https://awsteele.com/blog/2026/04/01/step-function-execution-name-format.html
 *
 * We keep the existing `pex-` process-execution ID contract rather than copy
 * AWS's exact byte layout. For a single schedule, the IDs still sort
 * lexicographically by scheduled time because the first four bytes are the
 * big-endian unix timestamp.
 */
export const buildCronExecutionId = (
  scheduledFor: string,
  scheduleFingerprint: string,
): string => {
  if (!SCHEDULE_FINGERPRINT_PATTERN.test(scheduleFingerprint)) {
    throw new Error(`Invalid scheduleFingerprint: ${scheduleFingerprint}`)
  }

  const executionIdBytes = Buffer.alloc(16)
  executionIdBytes.writeUInt32BE(parseScheduledForUnixSeconds(scheduledFor), 0)
  Buffer.from(scheduleFingerprint, "hex").copy(executionIdBytes, 4, 0, 12)

  executionIdBytes.writeUInt8((executionIdBytes.readUInt8(6) & 0x0f) | 0x40, 6)
  executionIdBytes.writeUInt8((executionIdBytes.readUInt8(8) & 0x3f) | 0x80, 8)

  return `pex-${formatUuidLike(executionIdBytes)}`
}
