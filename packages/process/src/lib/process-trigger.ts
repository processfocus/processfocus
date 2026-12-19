import { Construct, type IConstruct } from "constructs"
import type { Effect } from "effect"
import { isForm } from "./brands"
import type { Organisation } from "./organisation"
import type { Process } from "./process"

export const CRON_TRIGGER_PREFIX = "cron:"
export const isCronTriggerId = (id: string | undefined): boolean =>
  id?.startsWith(CRON_TRIGGER_PREFIX) ?? false

/** Only provider references and display metadata, never the message body. */
export interface TriggerEvent {
  readonly eventReference: string
  readonly source: Readonly<Record<string, string>>
}

type ResolveTrigger<TInput> = (
  event: TriggerEvent,
) => Effect.Effect<
  NoInfer<TInput> | null,
  "transient" | "mapping" | "unavailable"
>

type Start<TInput> = {
  readonly process: Process
  readonly __startInput?: TInput
  readonly step: IConstruct
}

const validateStart = (org: Organisation, start: Start<unknown>): void => {
  const steps = start.process.startNodes()
  const step = steps[0]
  if (
    !org.processes().includes(start.process) ||
    steps.length !== 1 ||
    !step ||
    step !== start.step ||
    step.process !== start.process ||
    !(isForm(step) || step.isSystemStep)
  )
    throw new Error(
      "A Process Trigger requires the sole starting Form or System Step of a process in this Organisation",
    )
}

/** Bind the typed FlowPath returned by process.start(step), before advancing it. */
export class ProcessTrigger<TInput extends object> extends Construct {
  // Bundled Organisations can load a separate copy of this class, so instanceof is unreliable.
  readonly isProcessTrigger = true
  /** Retrieve and map at delivery time. Return null to filter the event. */
  readonly resolve: ResolveTrigger<TInput> | undefined
  readonly triggerId: string
  readonly start: Start<TInput>

  constructor(
    org: Organisation,
    props: {
      readonly resolve?: ResolveTrigger<TInput>
      readonly type: string
      readonly name: string
      readonly start: Start<TInput>
    },
  ) {
    for (const part of [props.type, props.name]) {
      if (
        typeof part !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part)
      )
        throw new Error("Invalid Process Trigger type or name")
    }
    const id = `${props.type}:${props.name}`
    if (isCronTriggerId(id))
      throw new Error("The cron trigger type is reserved for process schedules")
    validateStart(org, props.start)
    super(org, `process-trigger:${id}`)
    this.triggerId = id
    this.resolve = props.resolve
    this.start = props.start
  }
}

/** Recheck the completed graph: more edges may have been added after registration. */
export const processTriggers = (
  org: Organisation,
): ProcessTrigger<object>[] => {
  const triggers = org.node.children.filter(
    (child): child is ProcessTrigger<object> =>
      "isProcessTrigger" in child && child.isProcessTrigger === true,
  )
  for (const trigger of triggers) {
    // Also reject reserved registrations from previously bundled SDKs.
    if (isCronTriggerId(trigger.triggerId))
      throw new Error("The cron trigger type is reserved for process schedules")
    validateStart(org, trigger.start)
  }
  return triggers
}
