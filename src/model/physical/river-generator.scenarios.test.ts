import { beforeAll, expect, it, vi } from "vitest";
import { fromXY } from "@/model/graph/mesh";
import { Pack } from "@/model/graph/pack-generator";
import { Features } from "@/model/physical/features-generator";
import { Rivers } from "@/model/physical/river-generator";
import { log } from "@/utils/logger";
import { generateMap } from "../real-map.testing";

beforeAll(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }));

it("sets the heights back when depressions stop resolving", async () => {
  await generateMap({ seed: "stalled-depressions", template: "pangea", points: 10000 });
  const { h, t, i: cells } = pack.cells;
  const p = fromXY(pack.cells.xy);
  const [x, y] = p[Array.from(cells).reduce((a, b) => (t[b] > t[a] ? b : a))];
  for (const i of cells) {
    if (h[i] < 20) continue;
    const distance = Math.hypot(p[i][0] - x, p[i][1] - y);
    const inBowl = distance < 40; // a closed bowl whose pool grows each pass
    h[i] = inBowl ? 30 : 99;
    t[i] = inBowl ? Math.round(distance * 3) + 1 : 127; // outside altered heights reach 100
  }
  const heights = Rivers.alterHeights();
  const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
  Rivers.resolveDepressions(heights);
  expect(heights).toEqual(Rivers.alterHeights());
  expect(warn).toHaveBeenCalledWith("Unresolved depressions: 1. Edit heightmap to fix");
});

it("gathers the rain of the planet's 8 × 8 land, each cell's share below 1, into rivers", async () => {
  await generateMap({ seed: "fine-rain", template: "pangea", points: 10000 });
  const coarse = { rivers: pack.rivers.length, flux: Math.max(...pack.rivers.map(river => river.discharge ?? 0)) };
  options.map.graph.landSubdivision = 8;
  Pack.generate();
  Features.markupPack();
  Rivers.generate(false);
  expect(pack.cells.fl).toBeInstanceOf(Uint16Array); // stored rounded, as saved maps keep it
  expect(pack.rivers.length).toBeGreaterThan(coarse.rivers / 2);
  expect(Math.max(...pack.rivers.map(river => river.discharge ?? 0))).toBeGreaterThan(coarse.flux / 2);
});
