// Ge'or molds: a blank, zoomed region of Ge'or (coastline, lakes and generated relief, no politics) to build nations on.
// A mold comes from an image of a coastline ("Import mold") or from a nation in the Ge'or atlas ("Generate mold").

import { type Lists, listOf } from "@/model/graph/mesh";

/** Land and water of a region, one byte per pixel: 1 land, 0 water. Row-major, `width` × `height` */
export type Mold = {
  name: string;
  source: "image" | "atlas";
  width: number;
  height: number;
  land: Uint8Array;
  kmPerPixel?: number; // the atlas knows its scale; an imported image does not
  latitude?: { north: number; span: number }; // degrees: the atlas knows where the region lies on Ge'or
  /** From the atlas: where the mold lies on the world map, and who owns each pixel (index into `nations`, 0 none) */
  world?: MoldWorld;
  points?: number; // grid cells, for molds that need more than the default (the whole planet)
  owners?: Uint16Array;
  nations?: MoldNation[];
  refine?: [number, number, number, number, number][]; // normalized [l, t, r, b, side] pre-refined regions
};

/** A region's place on the atlas planet sheet (8000 × 4000 units), for writing changes back */
export type MoldWorld = { id: string; frame: [number, number, number, number]; year: number; plane: string };
/** An atlas nation in a mold: `key` is the atlas Studio id (r-… regional, w-… world, s-… made earlier) */
export type MoldNation = { key: string; name: string; fill: string };

const DEFAULT_LATITUDE = { north: 63, span: 36 }; // an imported image: a temperate band around 45°N

export const MOLD_TEMPLATE = "geor-mold";
export const MOLD_POINTS_DENSITY = 13; // the slider's top step, shown while a mold is generated
const MOLD_POINTS = 200_000; // five times the cells of earlier molds: borders fine enough to draw counties
const MAX_POINTS = 400_000;
const MAX_SIDE = 1400; // masks are analysed at most this large
// 8 × 8 land cells per grid cell (~8 km) put the atlas planet at ~5M cells: ~1 GB of JS heap with the flat mesh
const PLANET_LAND_SUBDIVISION = 8;

let active: Mold | null = null;

export const Molds = {
  get active(): Mold | null {
    return active;
  },
  set(mold: Mold | null): void {
    active = mold;
  },
  /** Land at a relative position, 0..1 on both axes */
  isLand(mold: Mold, u: number, v: number): boolean {
    const x = Math.min(mold.width - 1, Math.max(0, Math.floor(u * mold.width)));
    const y = Math.min(mold.height - 1, Math.max(0, Math.floor(v * mold.height)));
    return mold.land[y * mold.width + x] === 1;
  },
  /** Grid cells for a mold: its own request within limits, or the default */
  points(mold: Mold): number {
    return Math.round(Math.min(MAX_POINTS, Math.max(10_000, mold.points ?? (mold.owners ? 120_000 : MOLD_POINTS))));
  },
  /** Share of pixels in the mold that are land (0..1) */
  landShare(mold: Mold): number {
    let land = 0;
    for (let i = 0; i < mold.land.length; i++) land += mold.land[i] === 1 ? 1 : 0;
    return mold.land.length ? land / mold.land.length : 0;
  },
  /** Atlas maps reserve part of the land budget for the detailed ownership grid; the atlas planet gets ~5M cells */
  landSubdivision(mold: Mold): number | undefined {
    if ((mold.points ?? 0) <= 250_000) return 2;
    return mold.owners ? PLANET_LAND_SUBDIVISION : 3;
  },
  /** The atlas nation at a relative position: an index into `nations` (1-based), 0 for none */
  ownerAt(mold: Mold, u: number, v: number): number {
    if (!mold.owners) return 0;
    const x = Math.min(mold.width - 1, Math.max(0, Math.floor(u * mold.width)));
    const y = Math.min(mold.height - 1, Math.max(0, Math.floor(v * mold.height)));
    return mold.owners[y * mold.width + x];
  },
  /** FMG's map size and latitude sliders (percent) for the mold's band of latitude */
  geography(mold: Mold): { mapSize: number; latitude: number; longitude: number } {
    const { north, span } = mold.latitude ?? DEFAULT_LATITUDE;
    const mapSize = Math.min(100, Math.max(1, (span / 180) * 100));
    const latitude = span >= 179.9 ? 50 : Math.min(100, Math.max(0, ((90 - north) / (180 - span)) * 100)); // pole to pole: centred
    return { mapSize, latitude, longitude: 50 };
  },
  /** The map extent for a mold: its aspect ratio at about four megapixels of map space */
  mapSize(mold: Mold): { width: number; height: number } {
    const aspect = mold.width / mold.height;
    const width = Math.round(Math.sqrt(2_400_000 * aspect));
    return { width, height: Math.round(width / aspect) };
  }
};

export type MaskSettings = {
  tolerance: number; // 0..100, how different from the sea a pixel may be and still count as sea
  minIsland: number; // pixels: smaller land specks (labels, noise in the sea) become sea
  minLake: number; // pixels: smaller water specks inside land are filled
  flips: [number, number][]; // pixels the user clicked: the whole region under each changes from land to water or back
};

export const DEFAULT_MASK_SETTINGS: MaskSettings = { tolerance: 40, minIsland: 40, minLake: 60, flips: [] };

/** Draw an image into pixels no larger than MAX_SIDE */
export function readImage(image: CanvasImageSource & { width: number; height: number }): ImageData {
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

type Lab = [number, number, number];

function toLab(r: number, g: number, b: number): Lab {
  const lin = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = f(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const distance = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The colours of the sea: clusters of the image border, keeping those that cover a good share of it */
function seaColors(lab: Lab[], width: number, height: number): Lab[] {
  const border: Lab[] = [];
  const step = Math.max(1, Math.floor((width + height) / 600));
  for (let x = 0; x < width; x += step) border.push(lab[x], lab[(height - 1) * width + x]);
  for (let y = 0; y < height; y += step) border.push(lab[y * width], lab[y * width + width - 1]);

  // k-means with k = 6, seeded along the lightness range
  const sorted = [...border].sort((a, b) => a[0] - b[0]);
  let centers: Lab[] = Array.from(
    { length: 6 },
    (_, i) => [...sorted[Math.floor(((i + 0.5) / 6) * sorted.length)]] as Lab
  );
  let assigned = new Array<number>(border.length).fill(0);
  for (let pass = 0; pass < 12; pass++) {
    assigned = border.map(c =>
      centers.reduce((best, center, i) => (distance(c, center) < distance(c, centers[best]) ? i : best), 0)
    );
    centers = centers.map((center, i) => {
      const members = border.filter((_, j) => assigned[j] === i);
      if (!members.length) return center;
      return [0, 1, 2].map(k => members.reduce((sum, m) => sum + m[k], 0) / members.length) as Lab;
    });
  }
  const share = centers.map((_, i) => assigned.filter(a => a === i).length / border.length);
  const common = centers.filter((_, i) => share[i] >= 0.08);
  // land often reaches the image edge too: sea colours are blue, grey or pale, never green, yellow or brown
  const watery = common.filter(
    ([lightness, a, b]) => b < 6 && a > -15 && (b < -2 || Math.hypot(a, b) < 12 || lightness > 80)
  );
  if (watery.length) return watery;
  const largest = share.indexOf(Math.max(...share));
  return [centers[largest]];
}

/** Label connected regions of equal value (4-neighbour) */
function regions(mask: Uint8Array, width: number, height: number): { id: Int32Array; size: number[]; edge: boolean[] } {
  const id = new Int32Array(mask.length).fill(-1);
  const size: number[] = [];
  const edge: boolean[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (id[start] !== -1) continue;
    const label = size.length;
    let count = 0;
    let touches = false;
    id[start] = label;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop()!;
      count++;
      const x = p % width;
      const y = (p - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touches = true;
      for (const q of [
        x > 0 ? p - 1 : -1,
        x < width - 1 ? p + 1 : -1,
        y > 0 ? p - width : -1,
        y < height - 1 ? p + width : -1
      ]) {
        if (q < 0 || id[q] !== -1 || mask[q] !== mask[start]) continue;
        id[q] = label;
        stack.push(q);
      }
    }
    size.push(count);
    edge.push(touches);
  }
  return { id, size, edge };
}

/**
 * Separate land from sea in a map image. The sea is grown from the image border through pixels that look like the
 * sea's own colours, changing gradually (shallow water fades into deep water) and stopping at coastlines. Enclosed
 * water that matches the sea closely becomes lakes. Then specks are cleaned and the user's clicks applied
 */
export function maskFromImage(image: ImageData, settings: MaskSettings): Uint8Array {
  const { width, height, data } = image;
  const n = width * height;
  const lab: Lab[] = new Array(n);
  for (let i = 0; i < n; i++) lab[i] = toLab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);

  const sea = seaColors(lab, width, height);
  const reach = 6 + settings.tolerance * 0.34; // how far from a sea colour a sea pixel may be
  const local = 2 + settings.tolerance * 0.12; // how much neighbouring sea pixels may differ
  const nearSea = (c: Lab) => sea.some(s => distance(c, s) <= reach);

  const water = new Uint8Array(n);
  const queue: number[] = [];
  const seed = (p: number) => {
    if (water[p] || !nearSea(lab[p])) return;
    water[p] = 1;
    queue.push(p);
  };
  for (let x = 0; x < width; x++) {
    seed(x);
    seed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    seed(y * width);
    seed(y * width + width - 1);
  }
  for (let head = 0; head < queue.length; head++) {
    const p = queue[head];
    const x = p % width;
    const y = (p - x) / width;
    for (const q of [
      x > 0 ? p - 1 : -1,
      x < width - 1 ? p + 1 : -1,
      y > 0 ? p - width : -1,
      y < height - 1 ? p + width : -1
    ]) {
      if (q < 0 || water[q]) continue;
      if (distance(lab[q], lab[p]) > local || !nearSea(lab[q])) continue;
      water[q] = 1;
      queue.push(q);
    }
  }

  // lakes: enclosed patches that are close to the sea colours with a stricter limit
  const strict = reach * 0.6;
  const lakeCandidate = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (!water[i] && sea.some(s => distance(lab[i], s) <= strict)) lakeCandidate[i] = 1;
  const lakes = regions(lakeCandidate, width, height);
  for (let i = 0; i < n; i++) if (lakeCandidate[i] && lakes.size[lakes.id[i]] >= settings.minLake * 2) water[i] = 1;

  const land = new Uint8Array(n);
  for (let i = 0; i < n; i++) land[i] = water[i] ? 0 : 1;
  return cleanMask(land, width, height, settings);
}

/** Drop specks, fill pinholes and apply the user's clicked flips */
export function cleanMask(land: Uint8Array, width: number, height: number, settings: MaskSettings): Uint8Array {
  const result = land.slice();
  let parts = regions(result, width, height);
  for (let i = 0; i < result.length; i++) {
    const size = parts.size[parts.id[i]];
    if (result[i] === 1 && size < settings.minIsland) result[i] = 0;
    else if (result[i] === 0 && !parts.edge[parts.id[i]] && size < settings.minLake) result[i] = 1;
  }
  for (const [x, y] of settings.flips) {
    parts = regions(result, width, height);
    const target = parts.id[y * width + x];
    for (let i = 0; i < result.length; i++) if (parts.id[i] === target) result[i] ^= 1;
  }
  return result;
}

/** Breadth-first distance in cells from the nearest cell of the other kind */
function distances(land: Uint8Array, neighbors: Lists): Uint16Array {
  const d = new Uint16Array(land.length).fill(65535);
  const queue: number[] = [];
  for (let i = 0; i < land.length; i++) {
    if (listOf(neighbors, i).some(c => land[c] !== land[i])) {
      d[i] = 1;
      queue.push(i);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    for (const c of listOf(neighbors, i)) {
      if (land[c] !== land[i] || d[c] <= d[i] + 1) continue;
      d[c] = d[i] + 1;
      queue.push(c);
    }
  }
  return d;
}

type ReliefTools = {
  heights: Uint8Array;
  points: [number, number][];
  neighbors: Lists;
  width: number;
  height: number;
  addHill: (x: number, y: number, height: string) => void;
  addRange: (start: number, end: number, height: string) => void;
  smooth: (factor: number) => void;
  current: () => Uint8Array;
};

/**
 * Heights for the grid from a mold: the coastline exactly where the mask puts it, a continental shelf, and relief
 * made with FMG's own hill and range tools placed on the land. FMG's pipeline then makes rivers, lakes and biomes
 */
export function moldRelief(mold: Mold, tools: ReliefTools): Uint8Array {
  const { points, neighbors, width, height } = tools;
  const n = points.length;
  const land = new Uint8Array(n);
  for (let i = 0; i < n; i++) land[i] = Molds.isLand(mold, points[i][0] / width, points[i][1] / height) ? 1 : 0;
  const d = distances(land, neighbors);

  const heights = tools.heights;
  for (let i = 0; i < n; i++) heights[i] = land[i] ? 20 + Math.min(d[i], 6) : Math.max(4, 18 - d[i] * 1.5);

  const landCells = [...land.keys()].filter(i => land[i]);
  if (landCells.length) {
    const deepest = landCells.reduce((most, i) => Math.max(most, d[i]), 0); // no spread: hundreds of thousands of cells
    const inland = landCells.filter(i => d[i] >= Math.max(2, deepest * 0.25));
    const pool = inland.length ? inland : landCells;
    const pick = () => pool[Math.floor(Math.random() * pool.length)];
    const share = landCells.length / n;
    const span = Math.hypot(width, height);

    const ranges = Math.max(1, Math.min(7, Math.round(share * 9)));
    for (let r = 0; r < ranges; r++) {
      const start = pick();
      let end = pick();
      for (let tries = 0; tries < 40; tries++) {
        const length = Math.hypot(points[end][0] - points[start][0], points[end][1] - points[start][1]);
        if (length > span / 10 && length < span / 3.5) break;
        end = pick();
      }
      tools.addRange(start, end, "28-50");
    }
    const hills = Math.max(3, Math.round(share * 20));
    for (let h = 0; h < hills; h++) {
      const [x, y] = points[pick()];
      tools.addHill(x, y, "6-16");
    }
    tools.smooth(3);
  }

  const relief = tools.current();
  for (let i = 0; i < n; i++) {
    if (land[i]) relief[i] = Math.min(100, Math.max(20, relief[i], 20 + Math.min(d[i], 3)));
    else relief[i] = Math.min(19, Math.max(4, 18 - d[i] * 1.5));
  }
  return relief;
}
