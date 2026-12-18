import Delaunator from "delaunator";
import type { Point } from "@/types/global";
import { log } from "@/utils/logger";
import type { MeshCells, MeshVertices } from "./mesh";

export type { Point } from "@/types/global";
export type Cells = MeshCells;
export type Vertices = MeshVertices;

const MAX_SIDES = 1000; // Ge'or: a sparse-ocean cell by a fine coast can have far more than 20 sides; a lower cap cut its polygon

/**
 * The Voronoi diagram of the points, from the Delaunay triangulation's half-edges
 * (https://mapbox.github.io/delaunator/): a vertex per triangle at its circumcentre, a cell per point.
 * Pseudo-points past `pointsN` clip the outer cells and get no cell of their own.
 * Every list is flat (see `mesh.ts`); cells and vertices keep the order of the former nested-array build.
 */
export function buildVoronoi(coords: Float64Array, pointsN: number): { cells: Cells; vertices: Vertices } {
  const { triangles, halfedges } = new Delaunator(coords);
  const edges = triangles.length;
  const trianglesN = edges / 3;

  const vertexXY = new Float64Array(trianglesN * 2);
  const neighborVertices = new Int32Array(edges);
  for (let t = 0; t < trianglesN; t++) {
    const a = triangles[3 * t];
    const b = triangles[3 * t + 1];
    const c = triangles[3 * t + 2];
    const ax = coords[2 * a];
    const ay = coords[2 * a + 1];
    const bx = coords[2 * b];
    const by = coords[2 * b + 1];
    const cx = coords[2 * c];
    const cy = coords[2 * c + 1];
    const ad = ax * ax + ay * ay;
    const bd = bx * bx + by * by;
    const cd = cx * cx + cy * cy;
    const D = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    vertexXY[2 * t] = (1 / D) * (ad * (by - cy) + bd * (cy - ay) + cd * (ay - by));
    vertexXY[2 * t + 1] = (1 / D) * (ad * (cx - bx) + bd * (ax - cx) + cd * (bx - ax));
    for (let k = 3 * t; k < 3 * t + 3; k++) neighborVertices[k] = halfedges[k] < 0 ? -1 : Math.floor(halfedges[k] / 3);
  }

  // each cell's ring starts at the first half-edge that leads to its point
  const start = new Int32Array(pointsN).fill(-1);
  for (let e = 0; e < edges; e++) {
    const p = triangles[e % 3 === 2 ? e - 2 : e + 1];
    if (p < pointsN && start[p] === -1) start[p] = e;
  }

  const vOffsets = new Uint32Array(pointsN + 1);
  const cOffsets = new Uint32Array(pointsN + 1);
  const vValues = new Uint32Array(edges);
  const cValues = new Uint32Array(edges);
  const border = new Uint8Array(pointsN);
  let vAt = 0;
  let cAt = 0;
  for (let p = 0; p < pointsN; p++) {
    const first = start[p];
    if (first !== -1) {
      let incoming = first;
      let sides = 0;
      let inner = 0;
      do {
        vValues[vAt++] = Math.floor(incoming / 3);
        const neighbor = triangles[incoming];
        if (neighbor < pointsN) {
          cValues[cAt++] = neighbor;
          inner++;
        }
        sides++;
        incoming = halfedges[incoming % 3 === 2 ? incoming - 2 : incoming + 1];
      } while (incoming !== -1 && incoming !== first && sides < MAX_SIDES);
      border[p] = sides > inner ? 1 : 0;
    }
    vOffsets[p + 1] = vAt;
    cOffsets[p + 1] = cAt;
  }

  return {
    cells: {
      i: Uint32Array.from({ length: pointsN }, (_, i) => i),
      xy: coords.slice(0, pointsN * 2),
      v: { offsets: vOffsets, values: vValues.slice(0, vAt) },
      c: { offsets: cOffsets, values: cValues.slice(0, cAt) },
      b: border
    },
    vertices: { xy: vertexXY, c: triangles.slice(), v: neighborVertices }
  };
}

/**
 * Builds the Voronoi diagram for the given points, using the boundary pseudo-points to clip the outer cells
 * @param points - cell points, as pairs or interleaved x, y
 * @param boundary - pseudo-points along the map edge, they get no cells of their own
 */
export const calculateVoronoi = (
  points: ArrayLike<Point> | Float64Array,
  boundary: ArrayLike<Point>
): { cells: Cells; vertices: Vertices } => {
  log.time("calculateVoronoi");
  const flat = points instanceof Float64Array;
  const pointsN = flat ? points.length >> 1 : points.length;
  const coords = new Float64Array((pointsN + boundary.length) * 2);
  if (flat) coords.set(points);
  else
    for (let i = 0; i < pointsN; i++) {
      coords[2 * i] = points[i][0];
      coords[2 * i + 1] = points[i][1];
    }
  for (let i = 0; i < boundary.length; i++) {
    coords[2 * (pointsN + i)] = boundary[i][0];
    coords[2 * (pointsN + i) + 1] = boundary[i][1];
  }
  const graph = buildVoronoi(coords, pointsN);
  log.timeEnd("calculateVoronoi");
  return graph;
};
