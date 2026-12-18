import Alea from "alea";
import Delaunator from "delaunator";
import { describe, expect, it } from "vitest";
import { cellNeighbors, cellVertices, fromLists, fromXY, vertexCells, vertexCount, vertexPoint } from "./mesh";
import { calculateVoronoi, type Point } from "./voronoi";

/** The nested-array build the flat one replaced, kept to prove saved maps rebuild the same cells */
function nestedVoronoi(points: Point[], boundary: Point[]) {
  const all = points.concat(boundary);
  const { triangles, halfedges } = Delaunator.from(all);
  const n = points.length;
  const next = (e: number) => (e % 3 === 2 ? e - 2 : e + 1);
  const cells = { v: [] as number[][], c: [] as number[][], b: [] as number[] };
  const vertices = { p: [] as Point[], v: [] as number[][], c: [] as number[][] };
  for (let e = 0; e < triangles.length; e++) {
    const p = triangles[next(e)];
    if (p < n && !cells.c[p]) {
      const edges: number[] = [];
      let incoming = e;
      do {
        edges.push(incoming);
        incoming = halfedges[next(incoming)];
      } while (incoming !== -1 && incoming !== e && edges.length < 1000);
      cells.v[p] = edges.map(edge => Math.floor(edge / 3));
      cells.c[p] = edges.map(edge => triangles[edge]).filter(c => c < n);
      cells.b[p] = edges.length > cells.c[p].length ? 1 : 0;
    }
    const t = Math.floor(e / 3);
    if (!vertices.p[t]) {
      const ids = [3 * t, 3 * t + 1, 3 * t + 2].map(edge => triangles[edge]);
      const [[ax, ay], [bx, by], [cx, cy]] = ids.map(id => all[id]);
      const ad = ax * ax + ay * ay;
      const bd = bx * bx + by * by;
      const cd = cx * cx + cy * cy;
      const D = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
      vertices.p[t] = [
        (1 / D) * (ad * (by - cy) + bd * (cy - ay) + cd * (ay - by)),
        (1 / D) * (ad * (cx - bx) + bd * (ax - cx) + cd * (bx - ax))
      ];
      vertices.v[t] = [3 * t, 3 * t + 1, 3 * t + 2].map(edge => Math.floor(halfedges[edge] / 3));
      vertices.c[t] = ids;
    }
  }
  return { cells, vertices };
}

const frame: Point[] = [
  [-50, -50],
  [70, -50],
  [70, 66],
  [-50, 66]
];

describe("Voronoi", () => {
  it("rebuilds exactly the cells and vertices of the nested-array build", () => {
    const random = Alea("flat");
    const points: Point[] = Array.from({ length: 3000 }, () => [random() * 20, random() * 16]);
    const boundary: Point[] = [];
    for (let k = 0; k <= 40; k++)
      boundary.push([-1 + k * 0.55, -1], [-1 + k * 0.55, 17], [-1, -1 + k * 0.45], [21, -1 + k * 0.45]);
    const old = nestedVoronoi(points, boundary);
    const { cells, vertices } = calculateVoronoi(points, boundary);
    expect(fromLists(cells.v)).toEqual(old.cells.v);
    expect(fromLists(cells.c)).toEqual(old.cells.c);
    expect(Array.from(cells.b)).toEqual(old.cells.b);
    expect(fromXY(cells.xy)).toEqual(points);
    expect(fromXY(vertices.xy)).toEqual(old.vertices.p);
    expect(Array.from({ length: vertexCount(vertices) }, (_, v) => Array.from(vertexCells(vertices, v)))).toEqual(
      old.vertices.c
    );
    expect(
      Array.from({ length: vertexCount(vertices) }, (_, v) => Array.from(vertices.v.subarray(3 * v, 3 * v + 3)))
    ).toEqual(old.vertices.v);
  });

  // A Voronoi vertex is the circumcenter of its Delaunay triangle: equidistant from
  // all three of the triangle's points. Quantizing vertex coordinates (the old
  // Math.floor in circumcenter) breaks this and makes cells visibly blocky once cell
  // spacing approaches the quantization step (high cell counts).
  it("places each vertex at the exact circumcenter of its triangle (no rounding)", () => {
    const points: Point[] = [
      [3.17, 4.93],
      [11.61, 2.27],
      [7.44, 9.81],
      [14.02, 8.66],
      [10.35, 15.49],
      [2.71, 12.08]
    ];
    const allPoints = points.concat(frame);
    const { vertices } = calculateVoronoi(points, frame);

    let checked = 0;
    for (let t = 0; t < vertexCount(vertices); t++) {
      const vertex = vertexPoint(vertices, t);
      const dist = (p: Point) => Math.hypot(vertex[0] - p[0], vertex[1] - p[1]);
      const [ra, rb, rc] = Array.from(vertexCells(vertices, t), pointId => dist(allPoints[pointId]));
      expect(Math.abs(ra - rb), `vertex ${t} not equidistant from its triangle points`).toBeLessThan(1e-6);
      expect(Math.abs(ra - rc), `vertex ${t} not equidistant from its triangle points`).toBeLessThan(1e-6);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  // Ge'or: a sparse-ocean cell beside a fine coast borders dozens of cells; its polygon must not be cut short
  it("keeps every side of a cell with more than 20 neighbours", () => {
    const points: Point[] = [[50, 50]];
    for (let k = 0; k < 40; k++) {
      const a = (k / 40) * Math.PI * 2 + 0.01 * (k % 3);
      points.push([50 + Math.cos(a) * 20, 50 + Math.sin(a) * 20]);
    }
    const boundary: Point[] = [
      [-100, -100],
      [200, -100],
      [200, 200],
      [-100, 200]
    ];
    const { cells } = calculateVoronoi(points, boundary);
    expect(cellVertices(cells, 0)).toHaveLength(40);
    expect(new Set(cellNeighbors(cells, 0)).size).toBe(40);
  });
});
