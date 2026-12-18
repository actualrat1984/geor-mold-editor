import type { Lists } from "@/model/graph/mesh";

export const ZONE_COLS = 128;
export const ZONE_ROWS = 64;
export const ZONE_COUNT = ZONE_COLS * ZONE_ROWS;
export interface Zone {
  first: number;
  count: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// A cell belongs to one draw range. The full vertex bounds include cells crossing a zone seam.
export function groupCells(points: Float64Array, rings: Lists, vertices: Float64Array, width: number, height: number) {
  const zones: Zone[] = Array.from({ length: ZONE_COUNT }, () => ({
    first: 0,
    count: 0,
    left: Infinity,
    top: Infinity,
    right: -Infinity,
    bottom: -Infinity
  }));
  const n = points.length >> 1;
  const ids = new Uint16Array(n);
  const { offsets, values } = rings;
  for (let i = 0; i < n; i++) {
    const x = points[2 * i];
    const y = points[2 * i + 1];
    const col = Math.max(0, Math.min(ZONE_COLS - 1, Math.floor((x * ZONE_COLS) / width)));
    const row = Math.max(0, Math.min(ZONE_ROWS - 1, Math.floor((y * ZONE_ROWS) / height)));
    ids[i] = row * ZONE_COLS + col;
    const z = zones[ids[i]];
    z.count += Math.max(0, offsets[i + 1] - offsets[i] - 2) * 3;
    for (let k = offsets[i]; k < offsets[i + 1]; k++) {
      const vx = vertices[2 * values[k]];
      const vy = vertices[2 * values[k] + 1];
      z.left = Math.min(z.left, vx);
      z.right = Math.max(z.right, vx);
      z.top = Math.min(z.top, vy);
      z.bottom = Math.max(z.bottom, vy);
    }
  }
  let total = 0;
  for (const z of zones) {
    z.first = total;
    total += z.count;
  }
  return { zones, ids, total };
}

// Group instanced relief symbols into the same 2,048 camera zones so deep zooms skip offscreen icons.
export function groupInstances(
  items: readonly { x: number; y: number; size: number }[],
  width: number,
  height: number
) {
  const zones: Zone[] = Array.from({ length: ZONE_COUNT }, () => ({
    first: 0,
    count: 0,
    left: Infinity,
    top: Infinity,
    right: -Infinity,
    bottom: -Infinity
  }));
  const ids = new Uint16Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const { x, y, size } = items[i];
    const col = Math.max(0, Math.min(ZONE_COLS - 1, Math.floor(((x + size * 0.5) * ZONE_COLS) / width)));
    const row = Math.max(0, Math.min(ZONE_ROWS - 1, Math.floor(((y + size * 0.5) * ZONE_ROWS) / height)));
    ids[i] = row * ZONE_COLS + col;
    const z = zones[ids[i]];
    z.count++;
    z.left = Math.min(z.left, x);
    z.right = Math.max(z.right, x + size);
    z.top = Math.min(z.top, y);
    z.bottom = Math.max(z.bottom, y + size);
  }
  let total = 0;
  for (const z of zones) {
    z.first = total;
    total += z.count;
  }
  return { zones, ids, total };
}

export function visibleRanges(
  zones: Zone[],
  view: { x: number; y: number; scale: number },
  width: number,
  height: number
) {
  const ranges: { first: number; count: number }[] = [];
  const l = (-view.x - 2) / view.scale,
    t = (-view.y - 2) / view.scale;
  const r = (width - view.x + 2) / view.scale,
    b = (height - view.y + 2) / view.scale;
  for (const z of zones) {
    if (!z.count || z.right < l || z.left > r || z.bottom < t || z.top > b) continue;
    const last = ranges.at(-1);
    if (last && last.first + last.count === z.first) last.count += z.count;
    else ranges.push({ first: z.first, count: z.count });
  }
  return ranges;
}
