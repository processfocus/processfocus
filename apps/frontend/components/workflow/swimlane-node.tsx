"use client"

import { type Node, type NodeProps, useViewportStore } from "@xyflow/react"
import { Cog, User } from "lucide-react"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { ROLE_LABEL_WIDTH } from "@/lib/workflow/constants"
import type { WorkflowSwimlaneData } from "@/lib/workflow/types"

type LaneNode = Node<WorkflowSwimlaneData, "swimlane">

/** The pannable lane background; SwimlaneLabels owns the fixed role column. */
export function SwimlaneNode({ data }: NodeProps<LaneNode>) {
  return (
    <div
      className="border-y border-r border-slate-300 dark:border-slate-500"
      style={{ width: data.width, height: data.height }}
    />
  )
}

export function SwimlaneLabels({ nodes }: { nodes: Node[] }) {
  const t = usePlatformTranslator()
  const y = useViewportStore((state) => state.transform[1])
  const zoom = useViewportStore((state) => state.transform[2])

  return (
    <section
      aria-label={t("Workflow roles")}
      className="@container relative max-w-[32%] shrink-0 overflow-clip"
      style={{ width: ROLE_LABEL_WIDTH }}
    >
      {nodes
        .filter((node): node is LaneNode => node.type === "swimlane")
        .map(({ id, position, data }) => {
          const top = y + position.y * zoom
          const bottom = top + data.height * zoom
          if (bottom <= 0) return null
          const RoleIcon = data.isSystem ? Cog : User
          return (
            <div
              key={id}
              className="absolute inset-x-0 overflow-y-auto border border-slate-300 bg-white p-1 @min-[10rem]:p-2 dark:border-slate-500 dark:bg-slate-950"
              style={{
                top: Math.max(0, top),
                height: bottom - Math.max(0, top),
              }}
            >
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-700 [overflow-wrap:anywhere] @min-[10rem]:text-sm dark:text-slate-200">
                <RoleIcon
                  aria-hidden
                  className="me-1 inline-block size-4 align-text-bottom"
                />
                {data.isSystem
                  ? t("SYSTEM")
                  : data.anonymousRoleName !== undefined
                    ? t("Anonymous / {{role}}", {
                        role: data.anonymousRoleName,
                      })
                    : data.roleName}
              </p>
              {data.responsibility && (
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                  {data.responsibility}
                </p>
              )}
            </div>
          )
        })}
    </section>
  )
}
