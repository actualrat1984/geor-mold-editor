// Flat mesh storage: typed arrays live outside the JS heap's 4 GB cage, so millions of cells fit in one tab
import { quadtree } from "d3";
import type { Point } from "@/types/global";

/** Lists of ids in compressed-row form: list `i` is `values[offsets[i]..offsets[i + 1])` */
export interface Lists {
  offsets: Uint32Array;
  values: Uint32Array;
}

/** Voronoi cells: `xy` holds the site of cell `i` at `2i`, `2i + 1` */
export interface MeshCells {
  i: Uint32Array;
  xy: Float64Array;
  v: Lists; // polygon vertices, in ring order
  c: Lists; // neighbouring cells
  b: Uint8Array; // 1 if the cell touches the map edge
}

/** Voronoi vertices (Delaunay triangle circumcentres): three cells and three neighbouring vertices each */
export interface MeshVertices {
  xy: Float64Array;
  c: Uint32Array; // cells of vertex `v` at `3v..3v + 2`
  v: Int32Array; // neighbouring vertices of vertex `v` at `3v..3v + 2`, -1 beyond the hull
}

/** List `i` as a fresh array: arrays keep `map`, `concat` and `sort` semantics and cannot write into the mesh */
export function listOf(lists: Lists, i: number): number[] {
  const { offsets, values } = lists;
  const end = offsets[i + 1];
  const list: number[] = [];
  for (let k = offsets[i]; k < end; k++) list.push(values[k]);
  return list;
}
export const listSize = (lists: Lists, i: number): number => lists.offsets[i + 1] - lists.offsets[i];
export const listCount = (lists: Lists): number => lists.offsets.length - 1;

export const cellNeighbors = (cells: { c: Lists }, i: number) => listOf(cells.c, i);
export const cellVertices = (cells: { v: Lists }, i: number) => listOf(cells.v, i);
export const cellPoint = (cells: { xy: Float64Array }, i: number): Point => [cells.xy[2 * i], cells.xy[2 * i + 1]];
export const vertexPoint = (vertices: { xy: Float64Array }, v: number): Point => [
  vertices.xy[2 * v],
  vertices.xy[2 * v + 1]
];
export function setVertexPoint(vertices: { xy: Float64Array }, v: number, [x, y]: Point): void {
  vertices.xy[2 * v] = x;
  vertices.xy[2 * v + 1] = y;
}
export const vertexCells = ({ c }: { c: Uint32Array }, v: number): [number, number, number] => [
  c[3 * v],
  c[3 * v + 1],
  c[3 * v + 2]
];
export const vertexNeighbors = ({ v: n }: { v: Int32Array }, v: number): [number, number, number] => [
  n[3 * v],
  n[3 * v + 1],
  n[3 * v + 2]
];
export const vertexCount = (vertices: { xy: Float64Array }) => vertices.xy.length >> 1;

/** Whether a cell or vertex id names a point of the mesh: ids left from another graph do not */
export const hasPoint = (graph: { xy: Float64Array }, i: number) =>
  Number.isInteger(i) && i >= 0 && 2 * i < graph.xy.length;

/** A quadtree of point ids, without an array per point */
export const indexQuadtree = (xy: Float64Array) =>
  quadtree<number>()
    .x(i => xy[2 * i])
    .y(i => xy[2 * i + 1])
    .addAll(Array.from({ length: xy.length >> 1 }, (_, i) => i));

/** The polygon of a cell as points */
export const cellPolygon = (cells: { v: Lists }, vertices: { xy: Float64Array }, i: number): Point[] =>
  listOf(cells.v, i).map(v => vertexPoint(vertices, v));

/** Lists from nested arrays (tests, old data) */
export function toLists(nested: ArrayLike<ArrayLike<number>>): Lists {
  const offsets = new Uint32Array(nested.length + 1);
  for (let i = 0; i < nested.length; i++) offsets[i + 1] = offsets[i] + (nested[i]?.length ?? 0);
  const values = new Uint32Array(offsets[nested.length]);
  for (let i = 0; i < nested.length; i++) if (nested[i]) values.set(nested[i], offsets[i]);
  return { offsets, values };
}

/** Vertex cells and neighbours from nested triples (tests, old data) */
export const toVertexCells = (nested: ArrayLike<ArrayLike<number>>) =>
  Uint32Array.from(Array.from(nested, triple => Array.from(triple)).flat());
export const toVertexNeighbors = (nested: ArrayLike<ArrayLike<number>>) =>
  Int32Array.from(Array.from(nested, triple => Array.from(triple)).flat());

/** Nested arrays from lists, for exports that keep the old shape */
export const fromLists = (lists: Lists): number[][] =>
  Array.from({ length: listCount(lists) }, (_, i) => listOf(lists, i));

/** Interleaved coordinates from points */
export function toXY(points: ArrayLike<Point>): Float64Array {
  const xy = new Float64Array(points.length * 2);
  for (let i = 0; i < points.length; i++) {
    xy[2 * i] = points[i][0];
    xy[2 * i + 1] = points[i][1];
  }
  return xy;
}

export const fromXY = (xy: Float64Array): Point[] =>
  Array.from({ length: xy.length >> 1 }, (_, i) => [xy[2 * i], xy[2 * i + 1]]);

/** A growable list of points, flat, for building millions of sites without a heap array per point */
export class PointBuffer {
  xy = new Float64Array(1024);
  length = 0;

  push(x: number, y: number): void {
    if (2 * this.length + 2 > this.xy.length) {
      const grown = new Float64Array(this.xy.length * 2);
      grown.set(this.xy);
      this.xy = grown;
    }
    this.xy[2 * this.length] = x;
    this.xy[2 * this.length++ + 1] = y;
  }

  /** the points, trimmed */
  toXY(): Float64Array {
    return this.xy.slice(0, 2 * this.length);
  }
}
