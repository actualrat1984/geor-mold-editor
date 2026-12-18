// Ge'or: "Apply to worldmap" turns the cells whose state changed since the mold opened into atlas Studio claims
// (planet coordinates) and new Studio nations, and hands them to the atlas, or saves them as a file for it

import { color as d3color } from "d3";
import { cellPoint } from "@/model/graph/mesh";
import { Dialog } from "@/ui/dialog/dialog";
import { toast } from "@/ui/toasts";
import { getIsolines } from "@/utils/path-utils";
import { GEOR_TAG } from "./mold-politics";

type Point = [number, number];
type Ring = Point[];
type StudioItem = Record<string, unknown> & { id: string };
export type WorldPatch = { type: "geor-apply"; mold: string; name: string; title: string; put: StudioItem[] };

const END_YEAR = 610; // the atlas Studio's default end of an edit
const slug = (text: string) => text.replace(/[^a-z0-9]+/gi, "-").slice(0, 40);
const hex = (value: string | undefined, fallback = "#8a8a6a") => {
  const parsed = value ? d3color(value) : null;
  return parsed ? parsed.formatHex() : fallback;
};

/** Ring area sign aside, whether a point lies inside a ring (even-odd) */
function inside([x, y]: Point, ring: Ring): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

const area = (ring: Ring) =>
  Math.abs(
    ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0)
  ) / 2;

/** Boundary rings of one group into polygons with holes: a ring inside an odd number of others is a hole */
export function nestRings(rings: Ring[]): Ring[][] {
  const boxes = rings.map(ring => {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const [x, y] = ring[i];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    return [minX, minY, maxX, maxY] as const;
  });
  const inBox = (pt: Point, b: readonly [number, number, number, number]) =>
    pt[0] >= b[0] && pt[0] <= b[2] && pt[1] >= b[1] && pt[1] <= b[3];

  const depth = rings.map((ring, idx) => {
    const pt = ring[0];
    let count = 0;
    for (let j = 0; j < rings.length; j++) {
      if (j !== idx && inBox(pt, boxes[j]) && inside(pt, rings[j])) count++;
    }
    return count;
  });
  const outers: Ring[][] = [];
  const outerIdx: number[] = [];
  for (let i = 0; i < rings.length; i++) {
    if (!(depth[i] % 2)) {
      outers.push([rings[i]]);
      outerIdx.push(i);
    }
  }
  const outerAreas = outers.map(([outer]) => area(outer));
  for (let i = 0; i < rings.length; i++) {
    if (!(depth[i] % 2)) continue;
    const pt = rings[i][0];
    let best = -1;
    let bestArea = Infinity;
    for (let k = 0; k < outers.length; k++) {
      if (outerAreas[k] < bestArea && inBox(pt, boxes[outerIdx[k]]) && inside(pt, outers[k][0])) {
        best = k;
        bestArea = outerAreas[k];
      }
    }
    if (best >= 0) outers[best].push(rings[i]);
  }
  return outers;
}

export function canApply(): boolean {
  return !!options.map.geor;
}

/** The Studio items for every change since the mold opened, and removals of claims from an earlier apply */
export function buildWorldPatch(): WorldPatch {
  const geor = options.map.geor;
  if (!geor) throw new Error("This map has no world coordinates: open a mold from the Ge'or atlas or its region tool");
  const { cells, states } = pack;
  if (geor.origin.length !== cells.i.length) throw new Error("The map's cells were rebuilt since the mold opened");
  const [left, top, right, bottom] = geor.frame;
  const { width, height } = options.map.graph;
  const toWorld = ([x, y]: number[]): Point => [
    Math.round((left + (x / width) * (right - left)) * 1000) / 1000,
    Math.round((top + (y / height) * (bottom - top)) * 1000) / 1000
  ];
  const time = { start: geor.year, end: END_YEAR, plane: geor.plane };
  const base = `s-mold-${slug(geor.id)}`;
  const keyOf = (stateId: number) => {
    if (!stateId) return "";
    const tag = states[stateId].tags?.find(t => t.startsWith(GEOR_TAG));
    return tag ? tag.slice(GEOR_TAG.length) : `${base}-n${stateId}`;
  };

  const changed = (cell: number) => cells.h[cell] >= 20 && geor.origin[cell] !== cells.state[cell];
  const isolines = getIsolines(pack, cell => (changed(cell) ? `s${cells.state[cell]}` : null), { polygons: true });

  const put: StudioItem[] = [];
  const claims = new Set<string>();
  for (const [type, { polygons }] of Object.entries(isolines)) {
    if (!polygons?.length) continue;
    const stateId = Number(type.slice(1));
    const rings = polygons
      .map(points => {
        const ring: Ring = [];
        for (const p of points as number[][]) {
          const wp = toWorld(p);
          const prev = ring.at(-1);
          if (!prev || prev[0] !== wp[0] || prev[1] !== wp[1]) ring.push(wp);
        }
        if (ring.length >= 2 && (ring[0][0] !== ring.at(-1)![0] || ring[0][1] !== ring.at(-1)![1])) ring.push(ring[0]);
        return ring;
      })
      .filter(ring => ring.length >= 4);
    if (!rings.length) continue;
    const state = states[stateId];
    const owner = keyOf(stateId);
    const id = `${base}-c${stateId}`;
    claims.add(id);
    put.push({
      id,
      type: "claim",
      name: `${stateId ? state.name : "Unclaimed"} · ${geor.name}`.slice(0, 180),
      owner,
      fill: hex(stateId ? state.color : "#d9d2bf"),
      poly: nestRings(rings),
      layer: "layer-1",
      ...time
    });
    if (stateId && owner.startsWith(`${base}-n`)) {
      const pole = state.pole ?? cellPoint(cells, state.center);
      put.unshift({
        id: owner,
        type: "nation",
        name: state.name.slice(0, 180),
        fill: hex(state.color),
        pin: toWorld(pole),
        ...time
      });
    }
  }
  for (const id of geor.applied) if (!claims.has(id)) put.push({ id, remove: true });
  return { type: "geor-apply", mold: geor.id, name: geor.name, title: `Mold · ${geor.name}`, put };
}

function download(patch: WorldPatch): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(patch)], { type: "application/json" }));
  link.download = `${patch.name.replace(/[\\/:*?"<>|]+/g, " ").trim()} worldmap patch.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}

/** Send the changes to the atlas that opened this editor, or save them for the atlas's Backup & restore */
export function applyToWorldmap(): void {
  let patch: WorldPatch;
  try {
    patch = buildWorldPatch();
  } catch (error) {
    Dialog.message({ title: "Apply to worldmap", width: "28em", message: (error as Error).message });
    return;
  }
  const claims = patch.put.filter(item => item.type === "claim").length;
  if (!claims && !patch.put.length) {
    toast("No borders changed since the mold opened", "info");
    return;
  }
  const remember = () => {
    options.map.geor!.applied = patch.put.filter(item => item.type === "claim").map(item => item.id);
  };
  if (window.opener && !window.opener.closed) {
    window.opener.postMessage(patch, "*");
    remember();
    toast(`Sent ${claims} changed region${claims === 1 ? "" : "s"} to the atlas`, "success");
    return;
  }
  download(patch);
  remember();
  Dialog.message({
    title: "Apply to worldmap",
    width: "30em",
    message: `The atlas that opened this mold is closed, so the changes were saved as a file. In the atlas open
      <b>Explore → Backup & restore → Apply mold file</b> and choose it.`
  });
}
