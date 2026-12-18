import { describe, expect, it } from "vitest";
import { Grid } from "@/model/graph/grid-generator";
import { fromXY, toXY } from "@/model/graph/mesh";
import { Pack } from "@/model/graph/pack-generator";
import { Options } from "@/model/options/options-model";
import { mapSchema } from "@/model/options/options-schema";
import { boxSideAt, estimateAdded, remapOrigin, undoLastDetail } from "./detail-tool";

describe("Ge'or Add detail", () => {
  it("never undoes the detail boxes a mold came with", () => {
    const previous = globalThis.options;
    try {
      globalThis.options = Options.getDefaultOptions();
      const box: [number, number, number, number, number] = [0, 0, 10, 10, 12];
      options.map.graph.refine = [box];
      options.map.graph.refineFixed = 1;
      undoLastDetail();
      expect(options.map.graph.refine).toEqual([box]);
    } finally {
      globalThis.options = previous;
    }
  });

  it("keeps the finest box a user can add when the map is saved and loaded", () => {
    const graph = { ...Options.getDefaultOptions().map.graph, refine: [[0, 0, 10, 10, 160]] };
    expect(mapSchema.shape.graph.safeParse(graph).success).toBe(true);
  });

  it("splits only the land inside a box, keeps every cell outside it and counts what it adds", () => {
    const previous = { options: globalThis.options, grid: globalThis.grid, pack: globalThis.pack };
    try {
      globalThis.options = Options.getDefaultOptions();
      options.map.graph = { width: 200, height: 100, points: 400, sampling: "square", jitter: 0.9, landSubdivision: 2 };
      globalThis.grid = Grid.generate("detail-seed", options.map.graph);
      grid.cells.h = new Uint8Array(grid.points.length).fill(50);
      grid.cells.t = new Int8Array(grid.points.length).fill(2);
      grid.cells.f = new Uint16Array(grid.points.length).fill(1);
      globalThis.pack = {} as typeof pack;
      const inBox = ([x, y]: number[]) => x >= 50 && x <= 100 && y >= 25 && y <= 75;
      Pack.generate();
      const before = fromXY(pack.cells.xy).map(p => p.join());
      const outsideOf = () =>
        fromXY(pack.cells.xy)
          .filter((_, i) => !inBox(grid.points[pack.cells.g[i]]))
          .map(p => p.join());
      const outsideBefore = outsideOf();
      const box: [number, number, number, number] = [50, 25, 100, 75];
      const added = estimateAdded(box, 8);
      expect(added).toBeGreaterThan(0);

      options.map.graph.refine = [[...box, 8]];
      Pack.generate();
      expect(pack.cells.i.length).toBe(before.length + added);
      expect(outsideOf()).toEqual(outsideBefore);

      const again = fromXY(pack.cells.xy).map(p => p.join());
      Pack.generate();
      expect(fromXY(pack.cells.xy).map(p => p.join())).toEqual(again);
      expect(estimateAdded(box, 8)).toBe(0); // already at that detail
    } finally {
      Object.assign(globalThis, previous);
    }
  });

  it("keeps a cell's mold origin only where the user changed it", () => {
    const previous = globalThis.pack;
    try {
      const old = {
        xy: toXY([
          [0, 0],
          [10, 0]
        ]),
        h: [30, 30],
        state: [1, 2]
      };
      const origin = [1, 1]; // the second cell was taken from nation 1 by nation 2
      globalThis.pack = {
        cells: {
          i: [0, 1, 2, 3],
          xy: toXY([
            [0, 1],
            [1, 0],
            [9, 0],
            [11, 1]
          ]),
          h: [30, 30, 30, 30],
          state: [1, 1, 2, 2]
        }
      } as unknown as typeof pack;
      expect(remapOrigin(old, origin)).toEqual([1, 1, 1, 1]);
    } finally {
      globalThis.pack = previous;
    }
  });

  it("smooths edge cells on large fine (>16) boxes without affecting <=16 boxes", () => {
    expect(boxSideAt(12, 50, [10, 10, 90, 90, 32], 10, 2)).toBe(16);
    expect(boxSideAt(50, 50, [10, 10, 90, 90, 32], 10, 2)).toBe(32);
    expect(boxSideAt(12, 50, [10, 10, 90, 90, 16], 10, 2)).toBe(16);
    expect(boxSideAt(15, 50, [10, 10, 90, 90, 128], 10, 2)).toBe(32);
    expect(boxSideAt(25, 50, [10, 10, 90, 90, 128], 10, 2)).toBe(64);
    expect(boxSideAt(50, 50, [10, 10, 90, 90, 128], 10, 2)).toBe(128);
  });

  it("rebuilds fine (>48) detail boxes deterministically", () => {
    const previous = { options: globalThis.options, grid: globalThis.grid, pack: globalThis.pack };
    try {
      globalThis.options = Options.getDefaultOptions();
      options.map.graph = { width: 100, height: 100, points: 25, sampling: "square", jitter: 0.9, landSubdivision: 2 };
      globalThis.grid = Grid.generate("fine64-seed", options.map.graph);
      grid.cells.h = new Uint8Array(grid.points.length).fill(50);
      grid.cells.t = new Int8Array(grid.points.length).fill(2);
      grid.cells.f = new Uint16Array(grid.points.length).fill(1);
      globalThis.pack = {} as typeof pack;
      options.map.graph.refine = [[40, 40, 60, 60, 64]];
      Pack.generate();
      const first = fromXY(pack.cells.xy).map(p => p.join());
      expect(first.length).toBeGreaterThan(2000);
      Pack.generate();
      expect(fromXY(pack.cells.xy).map(p => p.join())).toEqual(first);
    } finally {
      Object.assign(globalThis, previous);
    }
  });
});
