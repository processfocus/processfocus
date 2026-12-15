import type { AriaLabelConfig } from "@xyflow/react"
import type { TFunction } from "i18next"

export function diagramLabels(t: TFunction): Partial<AriaLabelConfig> {
  const selectNode = t("Press Enter or Space to select a node.")
  return {
    "controls.ariaLabel": t("Control Panel"),
    "controls.zoomIn.ariaLabel": t("Zoom In"),
    "controls.zoomOut.ariaLabel": t("Zoom Out"),
    "controls.fitView.ariaLabel": t("Fit View"),
    "controls.interactive.ariaLabel": t("Toggle Interactivity"),
    "minimap.ariaLabel": t("Mini Map"),
    "handle.ariaLabel": t("Handle"),
    "node.a11yDescription.default": selectNode,
    "node.a11yDescription.keyboardDisabled": selectNode,
    "edge.a11yDescription.default": t(
      "Press Enter or Space to select an edge.",
    ),
  }
}

export function edgeLabel(t: TFunction, source: string, target: string) {
  return t("Edge from {{source}} to {{target}}", { source, target })
}
