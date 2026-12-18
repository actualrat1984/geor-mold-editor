import { Grid } from "@/model/graph/grid-generator";
import type { PointBuffer } from "@/model/graph/mesh";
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
  shore?: number[]; // open-sea pixels beside kept land, used where the grid has sea too
  version?: number;
  landRuns?: number[]; // v3: pairs of [start, end) in the source mask
}

export const DETAIL_VERSION = 3;
const SMALL_ISLAND = 1024; // pixels: about two grid cells on the planet mold

// Signed, one-based raster positions let .map rebuild the same mesh without the atlas or its artwork.
export function planDetail({ width, height, land, owners, nations }: Mold): Detail | undefined {
  if (!owners || !nations?.length) return;
  const areas = new Uint32Array(nations.length + 1);
  for (let i = 0; i < owners.length; i++) areas[owners[i]]++;
  const landRuns: number[] = [];
  const pixels: number[] = [];
  const subpixels: number[] = [];
  for (let i = 0; i < owners.length; i++) {
    if (land[i] !== (land[i - 1] ?? 0)) landRuns.push(i);
    if (!land[i]) continue;
    const owner = owners[i];
    const x = i % width;
    const y = (i - x) / width;
    const left = x ? i - 1 : i;
    const right = x + 1 < width ? i + 1 : i;
    const top = y ? i - width : i;
    const bottom = y + 1 < height ? i + width : i;
    const coast = !land[left] || !land[right] || !land[top] || !land[bottom];
    const border =
      owners[left] !== owner || owners[right] !== owner || owners[top] !== owner || owners[bottom] !== owner;
    // Sparse samples suffice along the coarser, unclaimed artwork. Keep every political edge.
    if (!border && !(owner && areas[owner] <= 512) && !(coast && (owner || (x + y) % 7 === 0))) continue;
    if (owner && areas[owner] <= 32) subpixels.push(i);
    pixels.push(i + 1);
  }
  if (landRuns.length % 2) landRuns.push(land.length);
  // A small island the grid is too coarse to hold: kept whole and ringed with water, else its few kept pixels
  // have no sea points nearby and their cells run out hundreds of km.
  const n = owners.length;
  const kept = new Uint8Array(n);
  for (const pixel of pixels) kept[Math.abs(pixel) - 1] = 1;
  const seen = new Uint8Array(n); // 1: in a small island, 2: in large land
  const island: number[] = [];
  const count = pixels.length;
  for (let k = 0; k < count; k++) {
    const seed = pixels[k] - 1;
    if (seed < 0 || seen[seed]) continue;
    island.length = 0;
    island.push(seed);
    seen[seed] = 1;
    let large = false;
    for (let q = 0; q < island.length && !large; q++) {
      const i = island[q];
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1 && !large; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (!land[j] || seen[j] === 1) continue;
          if (seen[j] === 2 || island.length >= SMALL_ISLAND) {
            large = true;
            break;
          }
          seen[j] = 1;
          island.push(j);
        }
    }
    if (large) {
      for (const i of island) seen[i] = 2;
      continue;
    }
    for (const i of island) {
      if (!kept[i]) {
        kept[i] = 1;
        pixels.push(i + 1);
      }
    }
  }
  // Pair coastal samples with sea even where the coarse climate grid straddles the shore.
  const landCount = pixels.length;
  for (let k = 0; k < landCount; k++) {
    if (pixels[k] < 0) continue;
    const i = pixels[k] - 1;
    const x = i % width;
    const y = (i - x) / width;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const j = ny * width + nx;
        if (kept[j] || land[j]) continue;
        kept[j] = 1;
        pixels.push(-j - 1);
      }
  }
  return { width, height, pixels, subpixels, landRuns, version: DETAIL_VERSION };
}

// Replace coincident simulation points, keeping the surrounding terrain and the original grid for climate.
export function refineLand(
  detail: Detail,
  cells: { points: PointBuffer; g: number[]; h: number[] },
  fineSide?: (x: number, y: number) => number // Ge'or Add detail: land cells per grid cell side at a grid point
): void {
  const { width, height, pixels } = detail;
  // pixel centres on an exact lattice give collinear rows whose cells run off as long needles; saved v1 maps keep them
  const version = detail.version ?? 1;
  const spread = version >= 3 ? 0.68 : version >= 2 ? 0.3 : 0;
  const jitter = (n: number) => {
    const v = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
    return v - Math.floor(v) - 0.5;
  };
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
    if (!spread) return grid.spacing / fineSide(gx, gy) < Math.max(sx, sy); // maps saved before keep their cells
    if (Math.abs(px - gx) > grid.spacing * 0.48 || Math.abs(py - gy) > grid.spacing * 0.48) return false;
    const target = subSet.has(idx) ? Math.max(sx, sy) / 3 : Math.max(sx, sy);
    return grid.spacing / fineSide(gx, gy) < target;
  };
  const used = fineSide ? pixels.filter(pixel => !finer(pixel)) : pixels.slice(); // the shore must not enter the plan
  const covered = new Uint8Array(width * height);
  for (const pixel of used) covered[Math.abs(pixel) - 1] = 1;
  for (const pixel of detail.subpixels ?? []) if (covered[pixel]) covered[pixel] = 2;
  for (const j of detail.shore ?? []) {
    if (covered[j] || grid.cells.h[Grid.findCell(...centre(j))] >= 20) continue;
    covered[j] = 1;
    used.push(-j - 1);
  }
  // Reuse the coverage byte for the source mask instead of allocating another planet-sized raster.
  const runs = version >= 3 ? detail.landRuns : undefined;
  if (runs) {
    for (let k = 0; k < runs.length; k += 2) {
      const end = Math.min(runs[k + 1], covered.length);
      for (let i = runs[k]; i < end; i++) covered[i] |= 4;
    }
  }
  let at = 0;
  const { points } = cells;
  for (let i = 0; i < points.length; i++) {
    const x = points.xy[2 * i];
    const y = points.xy[2 * i + 1];
    const flags = covered[Math.floor(y / sy) * width + Math.floor(x / sx)];
    if (flags & 3) continue;
    points.xy[2 * at] = x;
    points.xy[2 * at + 1] = y;
    cells.g[at] = cells.g[i];
    const h = cells.h[i];
    cells.h[at++] = runs ? (flags & 4 ? Math.max(20, h) : Math.min(19, h)) : h;
  }
  points.length = cells.g.length = cells.h.length = at;
  if (runs) {
    // The grid discards deep ocean. Keep a rim of real sites closer than the outside clipping sites.
    const { width: w, height: h } = options.map.graph;
    const edge = (x: number, y: number) => {
      const flags = covered[Math.floor(y / sy) * width + Math.floor(x / sx)];
      if (flags & 3) return;
      const parent = Grid.findCell(x, y);
      points.push(x, y);
      cells.g.push(parent);
      const h = grid.cells.h[parent];
      cells.h.push(flags & 4 ? Math.max(20, h) : Math.min(19, h));
    };
    const step = grid.spacing / 2;
    const inset = Math.min(step / 10, sx / 4, sy / 4);
    for (let x = step / 2; x < w; x += step) {
      edge(x, inset);
      edge(x, h - inset);
    }
    for (let y = step / 2; y < h; y += step) {
      edge(inset, y);
      edge(w - inset, y);
    }
  }
  for (const pixel of used) {
    const i = Math.abs(pixel) - 1;
    const [x, y] = centre(i);
    const parent = Grid.findCell(x, y);
    const height = pixel > 0 ? Math.max(20, grid.cells.h[parent]) : Math.min(19, grid.cells.h[parent]);
    const radius = (covered[i] & 3) === 2 ? 1 : 0;
    // A single row of shore sites needs less displacement than a two-sided inland frontier.
    const coastal =
      runs && (pixel < 0 || !(covered[i - 1] & covered[i + 1] & covered[i - width] & covered[i + width] & 4));
    const jitterWidth = coastal ? 0.35 : spread;
    for (let dx = -radius; dx <= radius; dx++)
      for (let dy = -radius; dy <= radius; dy++) {
        const seed = i * 9 + (dx + 1) * 3 + dy + 1;
        const k = radius ? jitterWidth / 3 : jitterWidth;
        points.push(x + (dx * sx) / 3 + jitter(seed + 0.17) * k * sx, y + (dy * sy) / 3 + jitter(seed + 0.53) * k * sy);
        cells.g.push(parent);
        cells.h.push(height);
      }
  }
}
