// Ge'or: a mold is a blank slate. After FMG generates the physical world, every state, town, province, religion,
// culture, route, market, marker and zone is removed through the model's own operations, so the editors work as usual

import { Markets } from "@/model/economy/markets-generator";
import { Burgs } from "@/model/political/burgs-generator";
import { Provinces } from "@/model/political/provinces-generator";
import { States } from "@/model/political/states-generator";
import { Cultures } from "@/model/society/cultures-generator";
import { Religions } from "@/model/society/religions-generator";
import { fitStateLabel } from "@/renderers/labels/fit-state-label";
import { getGroupStyle } from "@/renderers/labels/label-groups";
import { Layers } from "@/renderers/layers";
import { type Mold, Molds } from "./mold";

const MOLD_LAYERS = ["biomes", "relief", "rivers", "lakes", "coastline", "scaleBar", "vignette"]; // ice: thousands of shapes, one click away in Layers
const NATION_LAYERS = ["states", "borders", "labels"]; // capitals are placeholders the generator requires: no icons
// Nation names fit inside their nation (however small) and appear at the first zoom where they are readable
const NAME_ZOOMS = [1, 2, 4, 8, 16];
const READABLE_PX = 9;
const ICON_DENSITY = 0.2; // trees and grass at 20%: the relief layer stays smooth to pan (mountains and hills unchanged)
export const GEOR_TAG = "geor."; // tags keep letters, digits, ._- and lowercase: atlas ids already fit

const living = <T extends { i: number; removed?: boolean }>(list: (T | undefined)[] | undefined): number[] =>
  (list ?? []).filter((item): item is T => !!item?.i && !item.removed).map(item => item.i);

export function clearPolitics(): void {
  Markets.releasePlazas();
  pack.markets = [];
  pack.deals = [];

  for (const id of living(pack.states).reverse()) States.remove(id);
  for (const id of living(pack.provinces).reverse()) if (!pack.provinces[id]?.removed) Provinces.remove(id);
  for (const id of living(pack.burgs).reverse()) Burgs.remove(id);
  for (const id of living(pack.religions).reverse()) Religions.remove(id);
  for (const id of living(pack.cultures).reverse()) Cultures.remove(id);

  pack.routes = [];
  pack.cells.routes = {};
  pack.markers = [];
  pack.zones = [];
}

/** The pack cell of a group farthest from its edge, to seat the capital */
function innermost(group: number[]): number {
  const { cells } = pack;
  const inside = new Set(group);
  const depth = new Map<number, number>();
  let queue = group.filter(cell => cells.c[cell].some(n => !inside.has(n)));
  for (const cell of queue) depth.set(cell, 0);
  for (let level = 1; queue.length; level++) {
    const next: number[] = [];
    for (const cell of queue)
      for (const n of cells.c[cell])
        if (inside.has(n) && !depth.has(n)) {
          depth.set(n, level);
          next.push(n);
        }
    queue = next;
  }
  return group.reduce((best, cell) => ((depth.get(cell) ?? 0) > (depth.get(best) ?? 0) ? cell : best), group[0]);
}

/** Atlas nations become locked states with their atlas names, colours and borders, tagged with their atlas ids */
function createNations(mold: Mold): void {
  const { cells } = pack;
  const { width, height } = options.map.graph;
  const groups = new Map<number, number[]>();
  for (const cell of cells.i) {
    if (cells.h[cell] < 20) continue;
    const owner = Molds.ownerAt(mold, cells.p[cell][0] / width, cells.p[cell][1] / height);
    if (!owner) continue;
    if (!groups.has(owner)) groups.set(owner, []);
    groups.get(owner)!.push(cell);
  }
  for (const [owner, group] of groups) {
    const nation = mold.nations?.[owner - 1];
    if (!nation) continue;
    const [x, y] = cells.p[innermost(group)];
    const id = States.add(x, y);
    if (group.length > 1) States.setCells(id, group);
    States.rename(id, nation.name);
    States.setFullName(id, nation.name); // the atlas name as it stands, without a generated "Duchy of"
    if (/^#[0-9a-f]{6}$/i.test(nation.fill)) States.recolor(id, nation.fill);
    States.setTags(id, [GEOR_TAG + nation.key]);
    States.setLocked(id, true);
  }
}

/** Group every nation name by the zoom at which its fitted size becomes readable; hide the placeholder capitals' names */
function tierNames(): void {
  const { groups } = options.map.labels;
  const groupOf = (zoom: number) => `mold-z${zoom}`;
  for (const zoom of NAME_ZOOMS) {
    const name = groupOf(zoom);
    if (!groups.some(group => group.name === name))
      groups.push({ name, type: "state", zoom: { min: zoom === 1 ? null : zoom, max: null } });
    if (!styles.labels.groups[name] && styles.labels.groups.state)
      styles.labels.groups[name] = structuredClone(styles.labels.groups.state);
  }
  const base = Number.parseFloat(getGroupStyle({ name: groupOf(1), type: "state" }).attrs["font-size"]) || 22;
  const screen = Math.min(
    1,
    window.innerWidth / options.map.graph.width,
    window.innerHeight / options.map.graph.height
  );
  for (const state of pack.states) {
    if (!state.i || state.removed) continue;
    const { fontSize } = fitStateLabel(state, groupOf(1));
    const needed = READABLE_PX / ((base * fontSize) / 100) / screen;
    const zoom = NAME_ZOOMS.find(z => z >= needed) ?? NAME_ZOOMS[NAME_ZOOMS.length - 1];
    state.label = { ...state.label, group: groupOf(zoom) };
  }
  for (const state of pack.states) {
    const capital = state.i && !state.removed ? pack.burgs[state.capital] : undefined;
    if (capital) capital.label = { ...capital.label, hidden: true }; // only these: later maps keep their capitals' names
  }
}

/** The last generation step: empty the politics of a mold, then let the next "New Map" be an ordinary one */
export function finishMold(): void {
  const mold = Molds.active;
  if (!mold) return;
  clearPolitics();
  options.map.lore.name = mold.name;
  const icons = (mold.points ?? 0) > 250_000 ? 0 : ICON_DENSITY; // a world-scale mold keeps mountains and hills only
  for (const biome of pack.biomes) biome.iconsDensity = Math.round(biome.iconsDensity * icons);
  options.app.performance.viewportRedraw = "settled"; // redraw labels and relief once a zoom ends, not on every frame
  if (mold.owners && mold.nations?.length) {
    createNations(mold);
    tierNames();
  }
  if (mold.world) {
    const { id, frame, year, plane } = mold.world;
    options.map.geor = { id, name: mold.name, frame, year, plane, origin: Array.from(pack.cells.state), applied: [] };
  }
  // a mold is read by its terrain; atlas nations add their borders and names (drawn right after)
  const active = mold.nations?.length ? [...MOLD_LAYERS, ...NATION_LAYERS] : MOLD_LAYERS;
  Layers.restore({ order: Layers.state.order, active });
  if (mold.kmPerPixel) {
    // the atlas knows its scale: keep distances true to Ge'or
    options.map.units.distance = { unit: "km", scale: (mold.kmPerPixel * mold.width) / options.map.graph.width };
  }
  Molds.set(null);
}
