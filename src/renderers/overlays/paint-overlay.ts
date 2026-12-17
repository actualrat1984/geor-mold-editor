import { Pack } from "@/model/graph/pack-generator";
import { Layers } from "@/renderers/layers";
import type { PackedGraph } from "@/types/packed-graph";

interface PaintOverlayValue {
  id: number;
  color: string;
}

export interface PaintOverlayCell {
  cell: number;
  values: readonly PaintOverlayValue[];
}

interface RenderedCell {
  polygons: SVGPolygonElement[];
  points: string;
  color: string;
}

const overlayId = "paintEditorOverlay";
const BATCH_THRESHOLD = 250; // above this, batch into one <path> per color instead of thousands of <polygon> nodes
const renderedCells = new Map<number, RenderedCell>();
let overlay: SVGGElement | null = null;
let batchedMode = false;

export function openPaintOverlay(): void {
  removePaintOverlay();
  batchedMode = false;

  overlay = document.createElementNS("http://www.w3.org/2000/svg", "g");
  overlay.id = overlayId;
  overlay.style.fillOpacity = "0.7";
  overlay.style.pointerEvents = "none";
  Layers.get("debug").find()?.appendChild(overlay);
}

function flushBatchedOverlay(): void {
  if (!overlay) return;
  const byColor = new Map<string, string[]>();
  for (const { points, color } of renderedCells.values()) {
    const list = byColor.get(color);
    const sub = `M${points.replace(/ /g, " L")} Z`;
    if (list) list.push(sub);
    else byColor.set(color, [sub]);
  }
  const frag = document.createDocumentFragment();
  for (const [color, paths] of byColor) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", paths.join(" "));
    path.setAttribute("fill", color);
    path.setAttribute("stroke", color);
    frag.appendChild(path);
  }
  overlay.replaceChildren(frag);
}

export function updatePaintOverlay(graph: PackedGraph, cells: readonly PaintOverlayCell[]): void {
  if (!overlay) return;

  const newPolygons = document.createDocumentFragment();
  for (const { cell, values } of cells) {
    const rendered = renderedCells.get(cell);
    const points = rendered?.points ?? Pack.getPolygon(cell, graph).join(" ");
    const color = values.at(-1)?.color ?? "#ffffff";
    if (rendered) {
      for (const polygon of rendered.polygons) polygon.remove();
    }

    const polygons: SVGPolygonElement[] = [];
    if (!batchedMode) {
      if (values.length) {
        for (const value of values) polygons.push(createPolygon(cell, points, value));
      } else {
        polygons.push(createPolygon(cell, points, null));
      }
      for (const polygon of polygons) newPolygons.appendChild(polygon);
    }
    renderedCells.set(cell, { polygons, points, color });
  }

  if (!batchedMode && renderedCells.size > BATCH_THRESHOLD) {
    batchedMode = true;
    for (const entry of renderedCells.values()) entry.polygons = [];
  }
  if (batchedMode) flushBatchedOverlay();
  else overlay.appendChild(newPolygons);
}

export function removePaintOverlayCells(cells: Iterable<number>): void {
  for (const cell of cells) {
    const rendered = renderedCells.get(cell);
    if (rendered) {
      for (const polygon of rendered.polygons) polygon.remove();
    }
    renderedCells.delete(cell);
  }
  if (batchedMode) flushBatchedOverlay();
}

export function removePaintOverlay(): void {
  overlay?.remove();
  overlay = null;
  batchedMode = false;
  renderedCells.clear();
}

function createPolygon(cell: number, points: string, value: PaintOverlayValue | null): SVGPolygonElement {
  const polygon = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
  polygon.dataset.cell = String(cell);
  polygon.dataset.value = value ? String(value.id) : "";
  polygon.setAttribute("points", points);
  polygon.setAttribute("fill", value?.color ?? "#ffffff");
  polygon.setAttribute("stroke", value?.color ?? "#555555");
  return polygon;
}
