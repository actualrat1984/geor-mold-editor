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
  const dx = label.dx || 0;
  const dy = label.dy || 0;
  const zoomKey = `${zoom.toFixed(4)}|${dx}|${dy}`;
  if (text.dataset.moldStyled !== "1") {
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("dominant-baseline", "central");
    text.setAttribute("letter-spacing", "0");
    text.setAttribute("paint-order", "stroke");
    text.setAttribute("stroke", "#fff8dc");
    text.setAttribute("stroke-opacity", "0.8");
    text.setAttribute("stroke-width", "2");
    text.setAttribute("stroke-linejoin", "round");
    text.dataset.moldStyled = "1";
  }
  if (text.dataset.moldZoom === zoomKey) return;
  text.dataset.moldZoom = zoomKey;
  const px = titlePixels(label, zoom);
  const [ax, ay] = label.anchor;
  text.setAttribute("font-size", `${px}px`);
  text.setAttribute("transform", `translate(${ax + dx} ${ay + dy}) scale(${1 / zoom}) translate(${-ax} ${-ay})`);
}
