import { Pack } from "@/model/graph/pack-generator";
import type { TypedArray } from "@/types/packed-graph";

export interface Ray {
  angle: number;
  length: number;
  x: number;
  y: number;
}

interface AngleData {
  angle: number;
  dx: number;
  dy: number;
}

interface RaycastParams {
  regionId: number;
  regionIds: TypedArray;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  maxLakeSize: number;
  offset: number;
  step?: number;
  maxLength?: number;
}

// increase step to 15 or 30 to make it faster and more horizontal
// decrease step to 5 to improve accuracy
const ANGLE_STEP = 9;
export const ANGLES = precalculateAngles(ANGLE_STEP);

const LENGTH_START = 5;
const LENGTH_STEP = 5;
const LENGTH_MAX = 300;

/** Greedy Voronoi neighbor walk from `hint`; falls back to quadtree only when far */
function findCellNear(x: number, y: number, hint: number): number {
  const { p: points, c } = pack.cells;
  if (!c || hint < 0 || hint >= points.length) return Pack.findCell(x, y) ?? -1;
  let cur = hint;
  let bestD = (points[cur][0] - x) ** 2 + (points[cur][1] - y) ** 2;
  for (let hops = 0; hops < 16; hops++) {
    const neibs = c[cur];
    let next = -1;
    for (let i = 0; i < neibs.length; i++) {
      const nb = neibs[i];
      const d = (points[nb][0] - x) ** 2 + (points[nb][1] - y) ** 2;
      if (d < bestD) {
        bestD = d;
        next = nb;
      }
    }
    if (next === -1) return cur;
    cur = next;
  }
  return Pack.findCell(x, y) ?? cur;
}

/**
 * Cast a ray from a point in a given direction until it exits a state.
 * Checks both the ray point and offset points perpendicular to it.
 */
export function raycast({
  regionId,
  regionIds,
  x0,
  y0,
  dx,
  dy,
  maxLakeSize,
  offset,
  step = LENGTH_STEP,
  maxLength = LENGTH_MAX
}: RaycastParams): {
  length: number;
  x: number;
  y: number;
} {
  const { cells, features } = pack;
  const { width, height } = options.map.graph;
  let ray = { length: 0, x: x0, y: y0 };
  const start = Math.min(LENGTH_START, step);
  let hint0 = Pack.findCell(x0, y0) ?? -1;
  let hint1 = hint0;
  let hint2 = hint0;

  for (let length = start; length < maxLength; length += step) {
    const [x, y] = [x0 + length * dx, y0 + length * dy];
    // offset points are perpendicular to the ray
    const o1x = x + -dy * offset;
    const o1y = y + dx * offset;
    const o2x = x + dy * offset;
    const o2y = y + -dx * offset;

    hint0 = isInsideRegion(x, y, hint0);
    if (hint0 < 0) break;
    hint1 = isInsideRegion(o1x, o1y, hint1);
    if (hint1 < 0) break;
    hint2 = isInsideRegion(o2x, o2y, hint2);
    if (hint2 < 0) break;
    ray = { length, x, y };
  }

  return ray;

  function isInsideRegion(x: number, y: number, hint: number): number {
    if (x < 0 || x > width || y < 0 || y > height) return -1;
    const cellId = findCellNear(x, y, hint);
    if (cellId < 0) return -1;

    const feature = features[cells.f[cellId]];
    if (feature.type === "lake") return isInnerLake(feature) || isSmallLake(feature) ? cellId : -1;

    return regionIds[cellId] === regionId ? cellId : -1;
  }

  function isInnerLake(feature: { shoreline: number[] }): boolean {
    return feature.shoreline.every(cellId => regionIds[cellId] === regionId);
  }

  function isSmallLake(feature: { cells: number }): boolean {
    return feature.cells <= maxLakeSize;
  }
}

/**
 * Score a ray angle based on how horizontal it is.
 * Horizontal rays (0° or 180°) are preferred for label placement.
 */
function scoreRayAngle(angle: number): number {
  const normalizedAngle = Math.abs(angle % 180); // [0, 180]
  const horizontality = Math.abs(normalizedAngle - 90) / 90; // [0, 1]

  if (horizontality === 1) return 1; // Best: horizontal
  if (horizontality >= 0.75) return 0.9; // Very good: slightly slanted
  if (horizontality >= 0.5) return 0.6; // Good: moderate slant
  if (horizontality >= 0.25) return 0.5; // Acceptable: more slanted
  if (horizontality >= 0.15) return 0.2; // Poor: almost vertical
  return 0.1; // Very poor: almost vertical
}

/**
 * Calculate the angle delta between two angles (0-180 degrees).
 */
function getAngleDelta(angle1: number, angle2: number): number {
  let delta = Math.abs(angle1 - angle2) % 360;
  if (delta > 180) delta = 360 - delta; // [0, 180]
  return delta;
}

/**
 * Evaluate how similar the arc between two angles is.
 * Computes proximity of both angles towards the x-axis.
 */
function evaluateArc(angle1: number, angle2: number): number {
  const proximity1 = Math.abs((angle1 % 180) - 90);
  const proximity2 = Math.abs((angle2 % 180) - 90);
  return 1 - Math.abs(proximity1 - proximity2) / 90;
}

/**
 * Score a ray pair based on the delta angle between them and their arc similarity.
 * Penalizes acute angles (<90°), favors straight lines (180°).
 */
function scoreCurvature(angle1: number, angle2: number): number {
  const delta = getAngleDelta(angle1, angle2);
  const similarity = evaluateArc(angle1, angle2);

  if (delta === 180) return 1; // straight line: best
  if (delta < 90) return 0; // acute: not allowed
  if (delta < 120) return 0.5 * similarity;
  if (delta < 140) return 0.6 * similarity;
  if (delta < 160) return 0.8 * similarity;
  return similarity;
}

/**
 * Precompute angles and their vector components for raycast directions.
 * Used to sample rays around a point at regular angular intervals.
 */
function precalculateAngles(step: number): AngleData[] {
  const angles: AngleData[] = [];
  const RAD = Math.PI / 180;

  for (let angle = 0; angle < 360; angle += step) {
    const dx = Math.cos(angle * RAD);
    const dy = Math.sin(angle * RAD);
    angles.push({ angle, dx, dy });
  }

  return angles;
}

/**
 * Find the best pair of rays for label placement along a curved path.
 * Prefers horizontal rays and well-separated angles.
 */
export function findBestRayPair(rays: Ray[]): [Ray, Ray] {
  let bestPair: [Ray, Ray] | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < rays.length; i++) {
    const score1 = rays[i].length * scoreRayAngle(rays[i].angle);

    for (let j = i + 1; j < rays.length; j++) {
      const score2 = rays[j].length * scoreRayAngle(rays[j].angle);
      const pairScore = (score1 + score2) * scoreCurvature(rays[i].angle, rays[j].angle);

      if (pairScore > bestScore) {
        bestScore = pairScore;
        bestPair = [rays[i], rays[j]];
      }
    }
  }

  return bestPair!;
}
