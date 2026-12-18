// The packed graph: a second Voronoi diagram built from the grid points that actually matter for the map

import { polygonArea, type Quadtree, quadtree } from "d3";
import { boxSideAt, refineLand } from "@/geor/detail";
import type { Point } from "@/types/global";
import type { PackedGraph } from "@/types/packed-graph";
import { TYPED_ARRAY_MAX } from "@/utils/array-utils";
import { SEA_LEVEL } from "@/utils/height-utils";
import { rn } from "@/utils/number-utils";
import { findAllInQuadtree } from "@/utils/quadtree";
import { DEFAULT_JITTER, Lattice } from "./lattice";
import { calculateVoronoi } from "./voronoi";

class PackModule {
  revision = 0; // bumped when burgs or cells change hands or people move, so sums read from them sum again
  private readonly quadtreeCache = new WeakMap<object, Quadtree<[number, number, number]>>();

  /** deep ocean points dropped and coastal cells split so packed graph has a higher resolution where needed */
  generate(legacyEdges = false): void {
    const { cells: gridCells, points, features, spacing, sampling, boundary } = grid;
    const newCells: { p: Point[]; g: number[]; h: number[] } = { p: [], g: [], h: [] };
    // coastal pairs further apart get a point between; the more regular the lattice, the fewer pairs qualify
    const splitDistance =
      Lattice.getSteps(sampling, spacing).neighborDistance * (1 + (DEFAULT_JITTER - options.map.graph.jitter));
    const splitDistance2 = splitDistance ** 2;
    // Ge'or: a mold splits every land grid cell into side × side jittered cells; heights lean towards the nearest grid
    // neighbours so dense land slopes and drains instead of forming flat terraces
    const side = Math.max(1, Math.min(3, Math.round(options.map.graph.landSubdivision ?? 1)));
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
      for (const j of [cell, ...gridCells.c[cell]]) {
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
      newCells.p.push([x, y]);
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
          for (const e of gridCells.c[i]) {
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
            const key = fine > 48 ? Math.round(px * 1e4) * 67_108_864 + Math.round(py * 1e4) : px * 1e6 + py;
            if (seen.has(key)) continue;
            seen.add(key);
            addNewPoint(i, px, py, interpolate(i, px, py));
          }
        }
        continue;
      }
      if (splitLand && height >= SEA_LEVEL) {
        const step = spacing / side;
        for (let a = 0; a < side; a++) {
          for (let b = 0; b < side; b++) {
            const sub = i * 16 + a * 4 + b;
            const px = rn(x + (a + 0.5 - side / 2) * step + jitter(sub) * step * 0.6, 2);
            const py = rn(y + (b + 0.5 - side / 2) * step + jitter(sub + 0.5) * step * 0.6, 2);
            if (px <= 0 || py <= 0 || px >= mapWidth || py >= mapHeight) continue; // the map edge is left to the grid
            const key = px * 1e6 + py;
            if (seen.has(key)) continue; // Voronoi needs distinct points
            seen.add(key);
            addNewPoint(i, px, py, interpolate(i, px, py));
          }
        }
        continue; // a split land cell needs no coastal midpoints
      }
      addNewPoint(i, x, y, height);

      // add additional points for cells along coast
      if (type === -1 || (!splitLand && type === 1)) {
        if (gridCells.b[i]) continue; // not for near-border cells

        for (const e of gridCells.c[i]) {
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
    if (!detail && !refine.length && expected && side === 2 && !legacyEdges && newCells.p.length !== expected) {
      this.generate(true);
      return;
    }
    if (detail) refineLand(detail, newCells, refine.length ? refineSide : undefined);
    const { cells, vertices } = calculateVoronoi(newCells.p, boundary);
    pack.vertices = vertices as PackedGraph["vertices"];
    pack.cells = cells as unknown as PackedGraph["cells"];
    pack.cells.p = newCells.p;
    pack.cells.g = Uint32Array.from(newCells.g) as unknown as number[]; // parent grid cell of every packed cell
    pack.cells.h = Uint8Array.from(newCells.h);
    pack.cells.area = (
      detail || refine.length ? new Float32Array(cells.i.length) : new Uint16Array(cells.i.length)
    ).map((_, cellId) => Math.min(Math.abs(polygonArea(this.getPolygon(cellId))), TYPED_ARRAY_MAX.UINT16));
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
    if (!graph.cells?.p) throw new Error("Pack cells not found");

    let qTree = this.quadtreeCache.get(graph.cells.p);
    if (!qTree) {
      qTree = quadtree(graph.cells.p.map(([x, y], cellId) => [x, y, cellId]));
      this.quadtreeCache.set(graph.cells.p, qTree);
    }
    return qTree;
  }

  /** cell closest to the given coordinates, undefined if there is none within the radius */
  findCell(x: number, y: number, radius = Infinity, graph: PackedGraph = pack): number | undefined {
    return this.getQuadtree(graph).find(x, y, radius)?.[2];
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
    const found = findAllInQuadtree(x, y, radius, this.getQuadtree(graph));
    return found.map(point => point[2]);
  }

  /** cell polygon points */
  getPolygon(cellId: number, graph: PackedGraph = pack): Point[] {
    return graph.cells.v[cellId].map(vertexId => graph.vertices.p[vertexId]);
  }
}

export const Pack = new PackModule();
