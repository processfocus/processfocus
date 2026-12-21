import type { Job } from "@processfocus/runtime"
import { Schema } from "effect"
import { processTriggerStart } from "@pf/process-execution/worker"

export { TRIGGER_START_QUEUE } from "@pf/process-execution/worker"

const triggerPayload = Schema.Struct({
  id: Schema.String,
  revision: Schema.Number,
})
export const triggerStartHandler: {
  schema: typeof triggerPayload
  handle: (
    job: Job<typeof triggerPayload.Type>,
  ) => ReturnType<typeof processTriggerStart>
} = {
  schema: triggerPayload,
  handle: (job) => processTriggerStart(job.payload),
}
