import type { Point } from "@/types/global";

const COLS = 16;
const ROWS = 8;
export interface Zone {
  first: number;
  count: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// A cell belongs to one draw range. The full vertex bounds include cells crossing a zone seam.
export function groupCells(points: Point[], rings: number[][], vertices: Point[], width: number, height: number) {
  const zones: Zone[] = Array.from({ length: COLS * ROWS }, () => ({
    first: 0,
    count: 0,
    left: Infinity,
    top: Infinity,
    right: -Infinity,
    bottom: -Infinity
  }));
  const ids = new Uint8Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i];
    const col = Math.max(0, Math.min(COLS - 1, Math.floor((x * COLS) / width)));
    const row = Math.max(0, Math.min(ROWS - 1, Math.floor((y * ROWS) / height)));
    ids[i] = row * COLS + col;
    const z = zones[ids[i]];
    z.count += Math.max(0, rings[i].length - 2) * 3;
    for (const v of rings[i]) {
      const [vx, vy] = vertices[v];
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
