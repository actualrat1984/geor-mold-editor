// The packed graph: a second Voronoi diagram built from the grid points that actually matter for the map

import type { Quadtree } from "d3";
import { boxSideAt, refineLand } from "@/geor/detail";
import type { Point } from "@/types/global";
import type { PackedGraph } from "@/types/packed-graph";
import { TYPED_ARRAY_MAX } from "@/utils/array-utils";
import { SEA_LEVEL } from "@/utils/height-utils";
import { rn } from "@/utils/number-utils";
import { findAllInQuadtree } from "@/utils/quadtree";
import { DEFAULT_JITTER, Lattice } from "./lattice";
import { cellNeighbors, cellPolygon, indexQuadtree, PointBuffer } from "./mesh";
import { calculateVoronoi } from "./voronoi";

/** Land grid cell split per side: 3 at most before the flat mesh, 8 for the 5M-cell planet */
export const MAX_LAND_SUBDIVISION = 8;

type NewCells = { points: PointBuffer; g: number[]; h: number[] };

/** Voronoi gives a repeated site no cell: keep the first of each */
function dropDuplicates(cells: NewCells): void {
  const { xy } = cells.points;
  const n = cells.points.length;
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => xy[2 * a] - xy[2 * b] || xy[2 * a + 1] - xy[2 * b + 1] || a - b
  );
  const drop = new Uint8Array(n);
  let dropped = 0;
  for (let k = 1; k < n; k++) {
    const [a, b] = [order[k - 1], order[k]];
    if (xy[2 * a] === xy[2 * b] && xy[2 * a + 1] === xy[2 * b + 1]) {
      drop[b] = 1;
      dropped++;
    }
  }
  if (!dropped) return;
  let at = 0;
  for (let i = 0; i < n; i++) {
    if (drop[i]) continue;
    xy[2 * at] = xy[2 * i];
    xy[2 * at + 1] = xy[2 * i + 1];
    cells.g[at] = cells.g[i];
    cells.h[at++] = cells.h[i];
  }
  cells.points.length = cells.g.length = cells.h.length = at;
}

class PackModule {
  revision = 0; // bumped when burgs or cells change hands or people move, so sums read from them sum again
  private readonly quadtreeCache = new WeakMap<object, Quadtree<number>>();

  /** deep ocean points dropped and coastal cells split so packed graph has a higher resolution where needed */
  generate(legacyEdges = false): void {
    const { cells: gridCells, points, features, spacing, sampling, boundary } = grid;
    const newCells: NewCells = { points: new PointBuffer(), g: [], h: [] };
    // coastal pairs further apart get a point between; the more regular the lattice, the fewer pairs qualify
    const splitDistance =
      Lattice.getSteps(sampling, spacing).neighborDistance * (1 + (DEFAULT_JITTER - options.map.graph.jitter));
    const splitDistance2 = splitDistance ** 2;
    // Ge'or: a mold splits every land grid cell into side × side jittered cells; heights lean towards the nearest grid
    // neighbours so dense land slopes and drains instead of forming flat terraces
    const side = Math.max(1, Math.min(MAX_LAND_SUBDIVISION, Math.round(options.map.graph.landSubdivision ?? 1)));
    const splitLand = side > 1;
    const { width: mapWidth, height: mapHeight } = options.map.graph;
    const seen = new Set<number>();
    const jitter = (n: number) => {
      const v = Math.sin(n * 12.9898 + 78.233) * 43758.5453; // a fixed hash: the same map gets the same cells
      return v - Math.floor(v) - 0.5;
    };
    const interpolate = (cell: number, px: number, py: number): number => {
      let sum = 0;
      let weights = 0;
      const { offsets, values } = gridCells.c;
      for (let k = offsets[cell] - 1; k < offsets[cell + 1]; k++) {
        const j = k < offsets[cell] ? cell : values[k];
        const w = 1 / ((points[j][0] - px) ** 2 + (points[j][1] - py) ** 2 + 1e-3);
        sum += gridCells.h[j] * w;
        weights += w;
      }
      return Math.max(SEA_LEVEL, Math.min(100, Math.round(sum / weights)));
    };

    // Ge'or: boxes the user asked to hold finer land ("Add detail"), as [left, top, right, bottom, side]
    const refine = options.map.graph.refine ?? [];
    const refineSide = (x: number, y: number) => {
      let s = 0;
      for (const box of refine) {
        const n = boxSideAt(x, y, box, spacing, side);
        if (n > s) s = n;
      }
      return s;
    };

    const addNewPoint = (gridCellId: number, x: number, y: number, height: number) => {
      newCells.points.push(x, y);
      newCells.g.push(gridCellId);
      newCells.h.push(height);
    };

    for (const i of gridCells.i) {
      const height = gridCells.h[i];
      const type = gridCells.t[i];

      if (height < SEA_LEVEL && type !== -1 && type !== -2) continue; // exclude all deep ocean points
      if (type === -2 && (i % 4 === 0 || features[gridCells.f[i]].type === "lake")) continue; // exclude non-coastal lake points

      const [x, y] = points[i];
      // Ge'or: the first 14.0 build stored edge midpoints in a different cell order.
      if (legacyEdges && height >= SEA_LEVEL) {
        addNewPoint(i, x, y, height);
        if (!gridCells.b[i])
          for (const e of cellNeighbors(gridCells, i)) {
            if (i > e || gridCells.h[e] < SEA_LEVEL) continue;
            if ((y - points[e][1]) ** 2 + (x - points[e][0]) ** 2 < (spacing * 0.45) ** 2) continue;
            addNewPoint(
              i,
              rn((x + points[e][0]) / 2, 2),
              rn((y + points[e][1]) / 2, 2),
              Math.round((height + gridCells.h[e]) / 2)
            );
          }
        continue;
      }
      const fine = refine.length && height >= SEA_LEVEL ? refineSide(x, y) : 0;
      if (fine > side) {
        const step = spacing / fine;
        for (let a = 0; a < fine; a++) {
          for (let b = 0; b < fine; b++) {
            const sub =
              (fine <= 16 ? i * 1024 + a * 32 : fine <= 48 ? i * 4096 + a * 64 : i * 65536 + a * 256) + b + 0.37; // preserves <=16 and <=48 boxes
            const dec = fine > 48 ? 4 : 3;
            const px = rn(x + (a + 0.5 - fine / 2) * step + jitter(sub) * step * 0.6, dec);
            const py = rn(y + (b + 0.5 - fine / 2) * step + jitter(sub + 0.5) * step * 0.6, dec);
            if (px <= 0 || py <= 0 || px >= mapWidth || py >= mapHeight) continue;
            if (side <= 3) {
              // a planet's duplicates are dropped at once below: a Set holds at most 16.7M keys
              const key = fine > 48 ? Math.round(px * 1e4) * 67_108_864 + Math.round(py * 1e4) : px * 1e6 + py;
              if (seen.has(key)) continue;
              seen.add(key);
            }
            addNewPoint(i, px, py, interpolate(i, px, py));
          }
        }
        continue;
      }
      if (splitLand && height >= SEA_LEVEL) {
        const step = spacing / side;
        for (let a = 0; a < side; a++) {
          for (let b = 0; b < side; b++) {
            const sub = side <= 3 ? i * 16 + a * 4 + b : i * 1024 + a * 32 + b; // sides up to 3 keep saved cells
            const px = rn(x + (a + 0.5 - side / 2) * step + jitter(sub) * step * 0.6, 2);
            const py = rn(y + (b + 0.5 - side / 2) * step + jitter(sub + 0.5) * step * 0.6, 2);
            if (px <= 0 || py <= 0 || px >= mapWidth || py >= mapHeight) continue; // the map edge is left to the grid
            if (side <= 3) {
              const key = px * 1e6 + py;
              if (seen.has(key)) continue; // Voronoi needs distinct points
              seen.add(key);
            }
            addNewPoint(i, px, py, interpolate(i, px, py));
          }
        }
        continue; // a split land cell needs no coastal midpoints
      }
      addNewPoint(i, x, y, height);

      // add additional points for cells along coast
      if (type === -1 || (!splitLand && type === 1)) {
        if (gridCells.b[i]) continue; // not for near-border cells

        for (const e of cellNeighbors(gridCells, i)) {
          if (i > e) continue;
          if (gridCells.t[e] !== type) continue;

          const dist2 = (y - points[e][1]) ** 2 + (x - points[e][0]) ** 2;
          if (dist2 < splitDistance2) continue; // too close to each other
          addNewPoint(i, rn((x + points[e][0]) / 2, 1), rn((y + points[e][1]) / 2, 1), height);
        }
      }
    }

    // Ge'or: replay the saved fine grid before triangulation.
    const detail = options.map.graph.detail;
    const expected = options.map.geor?.origin.length;
    if (!detail && !refine.length && expected && side === 2 && !legacyEdges && newCells.points.length !== expected) {
      this.generate(true);
      return;
    }
    if (detail) refineLand(detail, newCells, refine.length ? refineSide : undefined);
    if (side > 3) dropDuplicates(newCells); // a planet's millions of sites: any two may meet, not only sub-cells
    const { cells, vertices } = calculateVoronoi(newCells.points.toXY(), boundary);
    newCells.points = new PointBuffer(); // frees the build buffer before the arrays below
    pack.vertices = vertices;
    pack.cells = cells as unknown as PackedGraph["cells"];
    pack.cells.g = Uint32Array.from(newCells.g) as unknown as number[]; // parent grid cell of every packed cell
    pack.cells.h = Uint8Array.from(newCells.h);
    const area = detail || refine.length ? new Float32Array(cells.i.length) : new Uint16Array(cells.i.length);
    const { offsets, values } = cells.v;
    const vxy = vertices.xy;
    for (let cellId = 0; cellId < area.length; cellId++) {
      // d3.polygonArea, summed in the same order so saved maps keep their areas
      let sum = 0;
      let b = values[offsets[cellId + 1] - 1];
      for (let k = offsets[cellId]; k < offsets[cellId + 1]; k++) {
        const a = b;
        b = values[k];
        sum += vxy[2 * a + 1] * vxy[2 * b] - vxy[2 * a] * vxy[2 * b + 1];
      }
      area[cellId] = Math.min(Math.abs(sum / 2), TYPED_ARRAY_MAX.UINT16);
    }
    pack.cells.area = area;
  }

  /** generate does clean pack graph so clear data where required */
  /** Burgs or cells changed hands, or people moved, without a new pack */
  markChanged(): void {
    this.revision++;
  }

  clear(): void {
    pack = {} as PackedGraph;
  }

  /** one quadtree per graph, rebuilt when the cell points are replaced */
  private getQuadtree(graph: PackedGraph) {
    const xy = graph.cells?.xy;
    if (!xy) throw new Error("Pack cells not found");

    let qTree = this.quadtreeCache.get(xy);
    if (!qTree) {
      qTree = indexQuadtree(xy); // cell ids as data: no array per point
      this.quadtreeCache.set(xy, qTree);
    }
    return qTree;
  }

  /** cell closest to the given coordinates, undefined if there is none within the radius */
  findCell(x: number, y: number, radius = Infinity, graph: PackedGraph = pack): number | undefined {
    return this.getQuadtree(graph).find(x, y, radius);
  }

  /** The cell at a point inside the map, or a readable error */
  requireCell(x: unknown, y: unknown): number {
    const { width, height } = options.map.graph;
    const inside = (value: unknown, max: number): value is number =>
      typeof value === "number" && value >= 0 && value <= max;
    const cell = inside(x, width) && inside(y, height) ? this.findCell(x, y) : undefined;
    if (cell === undefined) throw new Error(`The point must be inside the map: x 0–${width}, y 0–${height}`);
    return cell;
  }

  /** cell indexes within the radius from the given coordinates */
  findAll(x: number, y: number, radius: number, graph: PackedGraph = pack): number[] {
    return findAllInQuadtree(x, y, radius, this.getQuadtree(graph));
  }

  /** cell polygon points */
  getPolygon(cellId: number, graph: PackedGraph = pack): Point[] {
    return cellPolygon(graph.cells, graph.vertices, cellId);
  }
}

export const Pack = new PackModule();
