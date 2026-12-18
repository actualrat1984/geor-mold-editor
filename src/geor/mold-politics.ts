// Ge'or: a mold is a blank slate. Physical generation skips political/economy/society steps,
// and atlas nations are materialized in a single batched pass instead of O(N * cells) per-state rebuilds.

import { DEFAULT_CULTURE_TYPE } from "@/data/culture-types";
import { Markets } from "@/model/economy/markets-generator";
import { cellNeighbors, cellPoint } from "@/model/graph/mesh";
import { Burgs } from "@/model/political/burgs-generator";
import { Provinces } from "@/model/political/provinces-generator";
import { noFinance, States } from "@/model/political/states-generator";
import { Cultures } from "@/model/society/cultures-generator";
import { Religions } from "@/model/society/religions-generator";
import { Layers } from "@/renderers/layers";
import type { HeraldicEmblem } from "@/types/emblems";
import { type Mold, Molds } from "./mold";

type Burg = (typeof pack.burgs)[number];
type State = (typeof pack.states)[number];

const MOLD_LAYERS = ["biomes", "relief", "rivers", "lakes", "coastline", "scaleBar", "vignette"]; // ice: thousands of shapes, one click away in Layers
const NATION_LAYERS = ["states", "borders", "labels"]; // capitals are placeholders the generator requires: no icons
export const PLACEHOLDER_TAG = "geor.placeholder"; // automatic capitals: drawn without icon or name
const ICON_DENSITY = 0.2; // trees and grass at 20%: the relief layer stays smooth to pan (mountains and hills unchanged)
export const GEOR_TAG = "geor."; // tags keep letters, digits, ._- and lowercase: atlas ids already fit

const living = <T extends { i: number; removed?: boolean }>(list: (T | undefined)[] | undefined): number[] =>
  (list ?? []).filter((item): item is T => !!item?.i && !item.removed).map(item => item.i);

/** Initialize minimal empty political/society structures when pipeline skips political generation */
export function initMoldPolitics(): void {
  const n = pack.cells.i.length;
  pack.cultures = [
    {
      i: 0,
      name: "Wildlands",
      base: "english",
      origins: [null],
      shield: "round",
      type: DEFAULT_CULTURE_TYPE,
      tags: []
    } as unknown as (typeof pack.cultures)[number]
  ];
  pack.religions = [{ i: 0, name: "No religion", origins: null } as unknown as (typeof pack.religions)[number]];
  pack.states = [{ i: 0, name: "Neutrals", economy: noFinance(), diplomacy: [], tags: [] } as unknown as State];
  pack.provinces = [{ i: 0 } as unknown as (typeof pack.provinces)[number]];
  pack.burgs = [{ i: 0 } as unknown as Burg];
  pack.routes = [];
  pack.markets = [];
  pack.deals = [];
  pack.markers = [];
  pack.zones = [];
  pack.events = [];
  pack.journeys = [];
  pack.relief = [];

  pack.cells.s = new Int16Array(n);
  pack.cells.pop = new Float32Array(n);
  pack.cells.culture = new Uint16Array(n);
  pack.cells.religion = new Uint16Array(n);
  pack.cells.state = new Uint16Array(n);
  pack.cells.province = new Uint16Array(n);
  pack.cells.burg = new Uint16Array(n);
  pack.cells.good = new Uint16Array(n);
  pack.cells.market = new Uint16Array(n);
  pack.cells.prosperity = new Uint8Array(n);
  pack.cells.development = new Uint8Array(n);
  pack.cells.routes = {};
}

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

/** Single-allocation BFS depth to find the innermost cell of each nation group */
function createInnermostFinder(totalCells: number) {
  const stamp = new Int32Array(totalCells);
  const depth = new Int32Array(totalCells);
  let mark = 0;

  return function innermost(group: number[]): number {
    const { cells } = pack;
    mark++;
    for (const cell of group) {
      stamp[cell] = mark;
      depth[cell] = -1;
    }
    const queue: number[] = [];
    for (const cell of group) {
      const neighbors = cellNeighbors(cells, cell);
      for (let i = 0; i < neighbors.length; i++) {
        if (stamp[neighbors[i]] !== mark) {
          depth[cell] = 0;
          queue.push(cell);
          break;
        }
      }
    }
    for (let head = 0; head < queue.length; head++) {
      const cell = queue[head];
      const d = depth[cell] + 1;
      const neighbors = cellNeighbors(cells, cell);
      for (let i = 0; i < neighbors.length; i++) {
        const n = neighbors[i];
        if (stamp[n] === mark && depth[n] === -1) {
          depth[n] = d;
          queue.push(n);
        }
      }
    }
    let best = group[0];
    let bestDepth = depth[best];
    for (let i = 1; i < group.length; i++) {
      const cell = group[i];
      if (depth[cell] > bestDepth) {
        best = cell;
        bestDepth = depth[cell];
      }
    }
    return best;
  };
}

/** Atlas nations become locked states in a single batched pass (1 pole/neighbor/stats pass total) */
function createNations(mold: Mold): void {
  const { cells, states, burgs } = pack;
  const { width, height } = options.map.graph;
  const groups = new Map<string, { nation: NonNullable<Mold["nations"]>[number]; cells: number[] }>();

  for (const cell of cells.i) {
    if (cells.h[cell] < 20) continue;
    const owner = Molds.ownerAt(mold, cellPoint(cells, cell)[0] / width, cellPoint(cells, cell)[1] / height);
    const nation = owner ? mold.nations?.[owner - 1] : undefined;
    if (!nation) continue;
    let entry = groups.get(nation.key);
    if (!entry) {
      entry = { nation, cells: [] };
      groups.set(nation.key, entry);
    }
    entry.cells.push(cell);
  }

  if (!groups.size) return;
  const findInnermost = createInnermostFinder(cells.i.length);

  for (const { nation, cells: group } of groups.values()) {
    const stateId = states.length;
    const center = findInnermost(group);
    const [x, y] = cellPoint(cells, center);
    const burgId = burgs.length;
    const fill = /^#[0-9a-f]{6}$/i.test(nation.fill) ? nation.fill : "#9a9a7a";
    // a plain field in the nation's colour: the emblem renderer needs a field tincture
    const coa = (): HeraldicEmblem => ({ t1: fill, shield: "round" });

    const burg: Burg = {
      i: burgId,
      cell: center,
      x,
      y,
      name: nation.name,
      state: stateId,
      culture: cells.culture[center] ?? 0,
      feature: cells.f[center],
      capital: 1,
      port: 0,
      population: 1,
      type: "Generic",
      group: "capital",
      coa: coa(),
      label: { hidden: true },
      tags: [PLACEHOLDER_TAG]
    };
    burgs.push(burg);
    cells.burg[center] = burgId;

    for (let i = 0; i < group.length; i++) {
      cells.state[group[i]] = stateId;
    }

    const state: State = {
      i: stateId,
      name: nation.name,
      fullName: nation.name,
      form: "None",
      formName: "",
      color: fill,
      expansionism: 0.5,
      capital: burgId,
      type: "Generic",
      center,
      culture: cells.culture[center] ?? 0,
      provinces: [],
      military: [],
      diplomacy: [],
      alert: 1,
      coa: coa(),
      economy: noFinance(),
      tags: [GEOR_TAG + nation.key],
      lock: true
    };
    states.push(state);
  }

  // Build NxN diplomacy matrix once
  const total = states.length;
  for (let i = 1; i < total; i++) {
    const row = new Array<string>(total).fill("Neutral");
    row[0] = "x";
    row[i] = "x";
    states[i].diplomacy = row as State["diplomacy"];
  }

  States.getPoles();
  States.findNeighbors();
  States.collectStatistics();
}

/** The capitals the generator requires are placeholders: no names, and their icons are skipped (draw-burg-icons.ts) */
function hideCapitals(): void {
  for (const state of pack.states) {
    const capital = state.i && !state.removed ? pack.burgs[state.capital] : undefined;
    if (!capital) continue;
    capital.label = { ...capital.label, hidden: true };
    capital.tags = [...new Set([...(capital.tags ?? []), PLACEHOLDER_TAG])];
  }
}

/** The last generation step: empty the politics of a mold, then let the next "New Map" be an ordinary one */
export function finishMold(): void {
  const mold = Molds.active;
  if (!mold) return;
  if ((pack.states?.length ?? 0) > 1 || (pack.provinces?.length ?? 0) > 1 || (pack.burgs?.length ?? 0) > 1) {
    clearPolitics();
  }
  options.map.lore.name = mold.name;
  const isLargeMold = (mold.nations?.length ?? 0) > 80 || (mold.points ?? 0) > 100_000;
  const icons = (mold.points ?? 0) > 250_000 ? 0 : ICON_DENSITY; // a world-scale mold keeps mountains and hills only
  for (const biome of pack.biomes) biome.iconsDensity = Math.round(biome.iconsDensity * icons);
  options.app.performance.viewportRedraw = "settled"; // redraw labels and relief once a zoom ends, not on every frame
  if (isLargeMold) options.app.performance.stateHalos = false; // avoid 500+ SVG clipPaths lagging pan/zoom
  if (mold.owners && mold.nations?.length) {
    createNations(mold);
    hideCapitals();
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
