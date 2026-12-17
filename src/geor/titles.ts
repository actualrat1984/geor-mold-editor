import type { LabelData } from "@/renderers/labels/labels";
import { zoomFontSize } from "@/renderers/viewport/viewport";

// Size automatic country titles in screen pixels. Never suppress a name for being too big.
export function titlePixels(label: LabelData, zoom: number): number {
  const span = Math.sqrt(label.moldArea ?? 0) * zoom;
  const size = Number.parseFloat(styles.labels.groups[label.group]?.attrs["font-size"] ?? "22%") || 22;
  const weight = Math.min(1, Math.max(0.2, Math.sqrt(label.moldArea ?? 0) / 70));
  const desired = (size * weight * zoomFontSize("labels", zoom) * zoom) / 100;
  return Math.min(24, Math.max(11, Math.min(desired, 11 + span / 14)));
}

export function sizeTitle(text: SVGTextElement, label: LabelData, zoom: number): void {
  if (label.moldArea === undefined) return;
  const size = titlePixels(label, zoom) / zoom;
  text.setAttribute("font-size", `${size}px`);
  text.setAttribute("text-anchor", "middle");
  text.setAttribute("dominant-baseline", "central");
  text.setAttribute("letter-spacing", "0");
  text.setAttribute("paint-order", "stroke");
  text.setAttribute("stroke", "#fff8dc");
  text.setAttribute("stroke-opacity", "0.8");
  text.setAttribute("stroke-width", String(2 / zoom));
  text.setAttribute("stroke-linejoin", "round");
}
