"use client"

import {
  Background,
  type ColorMode,
  Controls,
  type Edge,
  MiniMap,
  type Node,
  type NodeTypes,
  ReactFlow,
} from "@xyflow/react"
import { OrgUnitNode } from "@/components/OrgUnitNode"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { useTheme } from "@/components/theme-provider"
import type { OrgUnitNodeData } from "@/lib/org-chart-types"

interface OrgChartClientProps {
  nodes: Node<OrgUnitNodeData>[]
  edges: Edge[]
}

const nodeTypes = {
  orgUnit: OrgUnitNode,
} satisfies NodeTypes

// Depth-based hex colors for minimap
const depthColors = [
  "#a855f7", // Purple - Depth 1
  "#3b82f6", // Blue - Depth 2
  "#10b981", // Emerald - Depth 3
  "#f59e0b", // Amber - Depth 4
  "#64748b", // Slate - Depth 5+
] as const

const DEFAULT_COLOR = "#64748b"

// XYFlow 12's 0.2 meant 20% extra total space, or 8.33% of the viewport per side.
const FIT_VIEW_PADDING = "8.33%"

export function OrgChartClient({ nodes, edges }: OrgChartClientProps) {
  const t = usePlatformTranslator()
  const { resolvedTheme } = useTheme()
  const colorMode: ColorMode = resolvedTheme === "dark" ? "dark" : "light"

  return (
    <ReactFlow
      ariaLabelConfig={{
        "controls.ariaLabel": t("Control Panel"),
        "controls.zoomIn.ariaLabel": t("Zoom In"),
        "controls.zoomOut.ariaLabel": t("Zoom Out"),
        "controls.fitView.ariaLabel": t("Fit View"),
        "controls.interactive.ariaLabel": t("Toggle Interactivity"),
        "minimap.ariaLabel": t("Mini Map"),
        "handle.ariaLabel": t("Handle"),
        "node.a11yDescription.default": t(
          "Press enter or space to select a node. Press delete to remove it and escape to cancel.",
        ),
        "node.a11yDescription.keyboardDisabled": t(
          "Press enter or space to select a node. You can then use the arrow keys to move the node around. Press delete to remove it and escape to cancel.",
        ),
        "edge.a11yDescription.default": t(
          "Press enter or space to select an edge. You can then press delete to remove it or escape to cancel.",
        ),
      }}
      nodes={nodes}
      edges={edges}
      forceColorMode={colorMode}
      nodeTypes={nodeTypes}
      fitView
      fitViewOptions={{ padding: FIT_VIEW_PADDING }}
      minZoom={0.1}
      maxZoom={1.5}
      defaultViewport={{ x: 0, y: 0, zoom: 0.8 }}
      proOptions={{ hideAttribution: true }}
    >
      <Background />
      <Controls />
      <MiniMap
        nodeColor={(node) => {
          const nodeData = node.data as OrgUnitNodeData
          const depth = nodeData.depth ?? 1
          const depthIndex = Math.max(
            0,
            Math.min(depth - 1, depthColors.length - 1),
          )
          return depthColors[depthIndex] ?? DEFAULT_COLOR
        }}
      />
    </ReactFlow>
  )
}
