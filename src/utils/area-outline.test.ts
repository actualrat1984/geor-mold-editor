// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { Grid } from "@/model/graph/grid-generator";
import { cellPoint } from "@/model/graph/mesh";
import { Pack } from "@/model/graph/pack-generator";
import { Options } from "@/model/options/options-model";
import { areaOutline } from "./path-utils";

const previous = { options: globalThis.options, grid: globalThis.grid, pack: globalThis.pack };
afterEach(() => Object.assign(globalThis, previous));

it("traces an area from its cells when no path is drawn for it, as where WebGL2 draws the states", () => {
  globalThis.options = Options.getDefaultOptions();
  options.map.graph = { width: 100, height: 100, points: 400, sampling: "square", jitter: 0.9 };
  globalThis.grid = Grid.generate("outline", options.map.graph);
  grid.cells.h.fill(30);
  grid.cells.t = new Int8Array(grid.points.length).fill(2);
  grid.cells.f = new Uint16Array(grid.points.length).fill(1);
  globalThis.pack = {} as typeof pack;
  Pack.generate();
  pack.cells.f = new Uint16Array(pack.cells.i.length).fill(1);
  pack.features = [{ i: 0 }, { i: 1, type: "island", land: true }] as unknown as typeof pack.features;
  const state = Uint16Array.from(pack.cells.i, cell => (cellPoint(pack.cells, cell)[0] < 50 ? 1 : 2));
  const typeOf = (cell: number) => state[cell];

  const traced = areaOutline(null, typeOf, 1);
  expect(traced).toMatch(/^M/);
  expect(areaOutline(undefined, typeOf, 1)).toBe(traced);
  expect(areaOutline(document.createElementNS("http://www.w3.org/2000/svg", "path"), typeOf, 1)).toBe(traced);
  const drawn = document.createElementNS("http://www.w3.org/2000/svg", "path");
  drawn.setAttribute("d", "M1,1L2,2Z");
  expect(areaOutline(drawn, typeOf, 1)).toBe("M1,1L2,2Z");
  expect(areaOutline(null, typeOf, 9)).toBe(""); // no such area
});
