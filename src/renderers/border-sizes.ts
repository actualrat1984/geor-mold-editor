// Ge'or: borders keep their on-screen width and dash pattern at every zoom. The style sets them as seen at zoom 1;
// zooming in no longer turns state borders into heavy blocks.

import { MapGLLayers } from "@/geor/gl/map-gl";
import { viewport } from "@/renderers/viewport/viewport";

const GROUPS = ["stateBorders", "provinceBorders"] as const;

export function applyBorderSizes(): void {
  if (MapGLLayers.active) return; // Ge'or: GPU draws crisp borders; hidden SVG needs no per-zoom dash updates
  const factor = 1 / Math.max(1, viewport.scale);
  for (const id of GROUPS) {
    const element = document.getElementById(id);
    const attrs = styles.borders?.groups?.[id]?.attrs;
    if (!element || !attrs) continue;
    const width = Number(attrs["stroke-width"]);
    if (Number.isFinite(width)) element.setAttribute("stroke-width", String(width * factor));
    const dashes = attrs["stroke-dasharray"];
    if (typeof dashes === "string" && dashes.trim() && dashes !== "none")
      element.setAttribute(
        "stroke-dasharray",
        dashes
          .split(/[\s,]+/)
          .map(value => Math.max(0.35, Number(value) * factor))
          .join(" ")
      );
  }
}
