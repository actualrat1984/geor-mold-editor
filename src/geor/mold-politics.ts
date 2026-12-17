// Ge'or: a mold is a blank slate. After FMG generates the physical world, every state, town, province, religion,
// culture, route, market, marker and zone is removed through the model's own operations, so the editors work as usual

import { Markets } from "@/model/economy/markets-generator";
import { Burgs } from "@/model/political/burgs-generator";
import { Provinces } from "@/model/political/provinces-generator";
import { States } from "@/model/political/states-generator";
import { Cultures } from "@/model/society/cultures-generator";
import { Religions } from "@/model/society/religions-generator";
import { Layers } from "@/renderers/layers";
import { Molds } from "./mold";

const MOLD_LAYERS = ["biomes", "relief", "rivers", "lakes", "coastline", "ice", "scaleBar", "vignette"];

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

/** The last generation step: empty the politics of a mold, then let the next "New Map" be an ordinary one */
export function finishMold(): void {
  const mold = Molds.active;
  if (!mold) return;
  clearPolitics();
  options.map.lore.name = mold.name;
  // a mold is read by its terrain: biomes, relief icons, rivers and lakes, no political layers (drawn right after)
  Layers.restore({ order: Layers.state.order, active: MOLD_LAYERS });
  if (mold.kmPerPixel) {
    // the atlas knows its scale: keep distances true to Ge'or
    options.map.units.distance = { unit: "km", scale: (mold.kmPerPixel * mold.width) / options.map.graph.width };
  }
  Molds.set(null);
}
