import { Grid } from "@/model/graph/grid-generator";
import type { Point } from "@/types/global";
import type { Mold } from "./mold";

export type DetailBox = [number, number, number, number, number]; // left, top, right, bottom, side

/** Smooth transition ring along the inner edge of new fine (>16) boxes without moving existing <=16 boxes */
export function boxSideAt(x: number, y: number, [l, t, r, b, n]: DetailBox, spacing: number, baseSide: number): number {
  if (x < l || x > r || y < t || y > b) return 0;
  if (n > 48 && r - l >= spacing * 6 && b - t >= spacing * 6) {
    const edge = Math.min(x - l, r - x, y - t, b - y);
    if (edge < spacing) return Math.max(baseSide, Math.ceil(n / 4));
    if (edge < spacing * 2) return Math.max(baseSide, Math.ceil(n / 2));
  }
  if (
    n > 16 &&
    n <= 48 &&
    r - l >= spacing * 4 &&
    b - t >= spacing * 4 &&
    (x - l < spacing || r - x < spacing || y - t < spacing || b - y < spacing)
  ) {
    return Math.max(baseSide, Math.ceil(n / 2));
  }
  return n;
}

export interface Detail {
  width: number;
  height: number;
  pixels: number[];
  subpixels?: number[];
}

// Signed, one-based raster positions let .map rebuild the same mesh without the atlas or its artwork.
export function planDetail({ width, height, land, owners, nations }: Mold): Detail | undefined {
  if (!owners || !nations?.length) return;
  const areas = new Uint32Array(nations.length + 1);
  for (let i = 0; i < owners.length; i++) areas[owners[i]]++;
  const pixels: number[] = [];
  const subpixels: number[] = [];
  for (let i = 0; i < owners.length; i++) {
    const owner = owners[i];
    const tiny = owner && areas[owner] <= 512;
    if (!tiny) {
      const l = i % width ? owners[i - 1] : owner;
      const r = (i + 1) % width ? owners[i + 1] : owner;
      const t = i >= width ? owners[i - width] : owner;
      const b = i + width < owners.length ? owners[i + width] : owner;
      if (l === owner && r === owner && t === owner && b === owner) continue;
      // Sample both banks of every political border. Thin only long open coasts.
      const border = owner && ((l && l !== owner) || (r && r !== owner) || (t && t !== owner) || (b && b !== owner));
      if (
        !border &&
        (i + Math.floor(i / width)) % 2 &&
        !((l && areas[l] <= 512) || (r && areas[r] <= 512) || (t && areas[t] <= 512) || (b && areas[b] <= 512))
      )
        continue;
    }
    if (owner && areas[owner] <= 32) subpixels.push(i);
    pixels.push(land[i] ? i + 1 : -i - 1);
  }
  return { width, height, pixels, subpixels };
}

// Replace coincident simulation points, keeping the surrounding terrain and the original grid for climate.
export function refineLand(
  detail: Detail,
  cells: { p: Point[]; g: number[]; h: number[] },
  fineSide?: (x: number, y: number) => number // Ge'or Add detail: land cells per grid cell side at a grid point
): void {
  const { width, height, pixels } = detail;
  const sx = options.map.graph.width / width,
    sy = options.map.graph.height / height;
  const centre = (i: number) => [((i % width) + 0.5) * sx, (Math.floor(i / width) + 0.5) * sy] as const;
  // land the user refined finer than a pixel (or subpixel) keeps its own cells
  const subSet = new Set(detail.subpixels ?? []);
  const finer = (pixel: number) => {
    if (pixel < 0 || !fineSide) return false;
    const idx = pixel - 1;
    const [px, py] = centre(idx);
    const parent = Grid.findCell(px, py);
    if (grid.cells.h[parent] < 20) return false;
    const [gx, gy] = grid.points[parent];
    if (Math.abs(px - gx) > grid.spacing * 0.48 || Math.abs(py - gy) > grid.spacing * 0.48) return false;
    const target = subSet.has(idx) ? Math.max(sx, sy) / 3 : Math.max(sx, sy);
    return grid.spacing / fineSide(gx, gy) < target;
  };
  const used = fineSide ? pixels.filter(pixel => !finer(pixel)) : pixels;
  const covered = new Uint8Array(width * height);
  for (const pixel of used) covered[Math.abs(pixel) - 1] = 1;
  for (const pixel of detail.subpixels ?? []) if (covered[pixel]) covered[pixel] = 2;
  let at = 0;
  for (let i = 0; i < cells.p.length; i++) {
    const [x, y] = cells.p[i];
    if (covered[Math.floor(y / sy) * width + Math.floor(x / sx)]) continue;
    cells.p[at] = cells.p[i];
    cells.g[at] = cells.g[i];
    cells.h[at++] = cells.h[i];
  }
  cells.p.length = cells.g.length = cells.h.length = at;
  for (const pixel of used) {
    const i = Math.abs(pixel) - 1;
    const [x, y] = centre(i);
    const parent = Grid.findCell(x, y);
    const height = pixel > 0 ? Math.max(20, grid.cells.h[parent]) : Math.min(19, grid.cells.h[parent]);
    const radius = covered[i] === 2 ? 1 : 0;
    for (let dx = -radius; dx <= radius; dx++)
      for (let dy = -radius; dy <= radius; dy++) {
        cells.p.push([x + (dx * sx) / 3, y + (dy * sy) / 3]);
        cells.g.push(parent);
        cells.h.push(height);
      }
  }
}
