// Ge'or: names never overlap. After the labels on screen are placed, the more important of two overlapping names
// stays and the other is hidden until zooming gives it room. With screen-sized labels, zooming in reveals more names.

import { titlePixels } from "@/geor/titles";
import { viewport, zoomFontSize } from "@/renderers/viewport/viewport";
import { estimateTextWidth } from "./fit-state-label";
import type { LabelData } from "./labels";

const PADDING = 2; // px kept between names
const RANK_BY_PREFIX: [string, number][] = [
  ["stateLabel", 0],
  ["addedLabel", 1],
  ["provinceLabel", 2],
  ["burgLabel", 3],
  ["riverLabel", 6],
  ["routeLabel", 7]
];
const BURG_RANK: Record<string, number> = { capital: 3, city: 4 };

interface BoxRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface LabelSceneLookup {
  get(id: string): LabelData | undefined;
}

function rank(text: SVGTextElement): number {
  const entry = RANK_BY_PREFIX.find(([prefix]) => text.id.startsWith(prefix));
  if (!entry) return 8;
  if (entry[1] !== 3) return entry[1];
  return BURG_RANK[(text.parentElement as HTMLElement | null)?.dataset.group ?? ""] ?? 5;
}

function rankByType(type: string, group: string): number {
  if (type === "state") return 0;
  if (type === "added") return 1;
  if (type === "province") return 2;
  if (type === "burg") return BURG_RANK[group] ?? 5;
  if (type === "river") return 6;
  if (type === "route") return 7;
  return 8;
}

const overlaps = (a: BoxRect, b: BoxRect) =>
  a.left < b.right + PADDING && b.left < a.right + PADDING && a.top < b.bottom + PADDING && b.top < a.bottom + PADDING;

/** Analytical screen-space box from LabelData so decluttering triggers zero forced DOM layout/reflow */
function estimateLabelBox(data: LabelData, scale: number, vx: number, vy: number, groupScale: number): BoxRect {
  const groupAttrs = (styles?.labels?.groups?.[data.group]?.attrs ?? {}) as Record<string, unknown>;
  const basePx = Number.parseFloat(String(groupAttrs["font-size"] ?? "")) || 16;
  const pxHeight =
    data.moldArea !== undefined
      ? titlePixels(data, scale)
      : basePx * groupScale * ((data.fontSize ?? 100) / 100) * scale;
  const lines = (data.text || "").split("|");
  const maxWidthUnits = Math.max(...lines.map(estimateTextWidth), 1);
  const spacing = data.letterSpacing ?? (Number(groupAttrs["letter-spacing"]) || 0);
  const maxChars = Math.max(...lines.map(l => l.length), 1);
  const width =
    data.moldArea !== undefined
      ? maxWidthUnits * pxHeight * 1.15 + 4
      : maxWidthUnits * pxHeight + Math.max(0, maxChars - 1) * spacing * groupScale * scale;
  const height = lines.length * pxHeight * 1.1;

  let cx = data.anchor[0];
  let cy = data.anchor[1];
  if (data.pathPoints?.length) {
    const mid = data.pathPoints[Math.floor(data.pathPoints.length / 2)];
    if (mid) [cx, cy] = mid;
  }
  const sx = (cx + (data.dx || 0)) * scale + vx;
  const sy = (cy + (data.dy || 0)) * scale + vy;
  const left = sx - width / 2;
  const top = sy - height / 2;
  return { left, top, right: left + width, bottom: top + height, width, height };
}

const CELL = 120;
const gridKeys = (box: BoxRect): string[] => {
  const out: string[] = [];
  for (let x = Math.floor((box.left - PADDING) / CELL); x <= Math.floor(box.right / CELL); x++)
    for (let y = Math.floor((box.top - PADDING) / CELL); y <= Math.floor(box.bottom / CELL); y++) out.push(`${x},${y}`);
  return out;
};

/** Select non-overlapping label IDs analytically before DOM materialization */
export function selectDeclutteredIds(candidates: LabelData[], scale: number, vx: number, vy: number): Set<string> {
  const vw = window.innerWidth || 1920;
  const vh = window.innerHeight || 1080;
  const groupScale = typeof styles !== "undefined" ? zoomFontSize("labels", scale) / 100 : 1;

  const items: { id: string; box: BoxRect; rank: number }[] = [];
  for (const data of candidates) {
    const box = estimateLabelBox(data, scale, vx, vy, groupScale);
    if (box.width > 0 && box.height > 0 && box.right >= 0 && box.left <= vw && box.bottom >= 0 && box.top <= vh) {
      const distance = Math.hypot(box.left + box.width / 2 - vw / 2, box.top + box.height / 2 - vh / 2);
      const priority =
        data.moldArea !== undefined && scale >= 8 && distance < 65
          ? -1 + distance / 100
          : rankByType(data.type, data.group);
      items.push({ id: data.id, box, rank: priority });
    }
  }
  items.sort((a, b) => a.rank - b.rank || b.box.height - a.box.height || b.box.width - a.box.width);

  const kept = new Set<string>();
  const grid = new Map<string, BoxRect[]>();
  for (const { id, box } of items) {
    const cells = gridKeys(box);
    if (cells.some(key => grid.get(key)?.some(other => overlaps(box, other)))) continue;
    kept.add(id);
    for (const key of cells) {
      const list = grid.get(key);
      if (list) list.push(box);
      else grid.set(key, [box]);
    }
  }
  return kept;
}

/** Hide every name that would overlap a more important or larger one; names off screen are left alone */
export function declutterLabels(container: Element, scene?: LabelSceneLookup): void {
  const texts = [...container.querySelectorAll<SVGTextElement>(":scope > g > text")];
  const vw = window.innerWidth || 1920;
  const vh = window.innerHeight || 1080;
  const scale = viewport.scale || 1;
  const groupScale = typeof styles !== "undefined" ? zoomFontSize("labels", scale) / 100 : 1;

  const items: { text: SVGTextElement; box: BoxRect; rank: number }[] = [];
  for (const text of texts) {
    const data = scene?.get(text.id);
    let box: BoxRect;
    if (data) {
      box = estimateLabelBox(data, scale, viewport.x, viewport.y, groupScale);
    } else {
      if (text.style.visibility === "hidden") text.style.removeProperty("visibility");
      box = text.getBoundingClientRect();
    }
    if (box.width > 0 && box.height > 0 && box.right >= 0 && box.left <= vw && box.bottom >= 0 && box.top <= vh) {
      // Ge'or: at close zoom the title under the camera has priority.
      const distance = Math.hypot(box.left + box.width / 2 - vw / 2, box.top + box.height / 2 - vh / 2);
      const priority = data?.moldArea !== undefined && scale >= 8 && distance < 65 ? -1 + distance / 100 : rank(text);
      items.push({ text, box, rank: priority });
    } else if (text.style.visibility === "hidden") {
      text.style.removeProperty("visibility");
    }
  }
  items.sort((a, b) => a.rank - b.rank || b.box.height - a.box.height || b.box.width - a.box.width);

  // a coarse grid of placed boxes keeps the check cheap for hundreds of names
  const grid = new Map<string, BoxRect[]>();
  for (const { text, box } of items) {
    const cells = gridKeys(box);
    const hide = cells.some(key => grid.get(key)?.some(other => overlaps(box, other)));
    const wasHidden = text.style.visibility === "hidden";
    if (hide) {
      if (!wasHidden) text.style.visibility = "hidden";
      continue;
    }
    if (wasHidden) text.style.removeProperty("visibility");
    for (const key of cells) {
      const list = grid.get(key);
      if (list) list.push(box);
      else grid.set(key, [box]);
    }
  }
}
