// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { Grid } from "@/model/graph/grid-generator";
import { cellPoint, fromXY, toLists, toXY } from "@/model/graph/mesh";
import { Pack } from "@/model/graph/pack-generator";
import { Options } from "@/model/options/options-model";
import { Rivers } from "@/model/physical/river-generator";
import { States } from "@/model/political/states-generator";
import { declutterLabels } from "@/renderers/labels/declutter";
import { fitStateLabel } from "@/renderers/labels/fit-state-label";
import { planDetail } from "./detail";
import { cleanMask, DEFAULT_MASK_SETTINGS, type Mold, Molds, maskFromImage } from "./mold";
import { nestRings } from "./mold-apply";
import { initMoldPolitics } from "./mold-politics";

/** A sea-blue image with a parchment island, a dark coastline, a lake and a black label in the sea */
function picture(width = 120, height = 80) {
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x: number, y: number, [r, g, b]: number[]) => data.set([r, g, b, 255], (y * width + x) * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.hypot((x - 60) / 40, (y - 40) / 26);
      const shade = 140 + Math.round((x / width) * 30); // a gradient sea, like shallow water fading out
      if (d < 0.94) paint(x, y, Math.hypot(x - 60, y - 40) < 5 ? [150, 175, 190] : [214, 196, 140]);
      else if (d < 1) paint(x, y, [70, 50, 30]);
      else paint(x, y, [shade - 20, shade, shade + 25]);
    }
  }
  for (let x = 5; x < 9; x++) for (let y = 5; y < 8; y++) paint(x, y, [10, 10, 10]); // a sea label
  return { width, height, data, colorSpace: "srgb" } as ImageData;
}

describe("Ge'or molds", () => {
  it("finds the island, its lake, and drops specks in the sea", () => {
    const image = picture();
    const land = maskFromImage(image, { ...DEFAULT_MASK_SETTINGS, minIsland: 30, minLake: 20 });
    const at = (x: number, y: number) => land[y * image.width + x];
    expect(at(30, 40)).toBe(1); // island
    expect(at(60, 40)).toBe(0); // lake
    expect(at(2, 2)).toBe(0); // sea
    expect(at(6, 6)).toBe(0); // the label became sea
    const share = land.reduce((sum, v) => sum + v, 0) / land.length;
    expect(share).toBeGreaterThan(0.3);
    expect(share).toBeLessThan(0.45);
  });

  it("switches a clicked region between land and water", () => {
    const land = new Uint8Array([0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0]);
    const flipped = cleanMask(land, 4, 4, { ...DEFAULT_MASK_SETTINGS, minIsland: 0, minLake: 0, flips: [[1, 1]] });
    expect(flipped.every(v => v === 0)).toBe(true);
  });

  it("places a mold on Ge'or's latitudes and keeps its proportions", () => {
    const mold: Mold = {
      name: "Test",
      source: "atlas",
      width: 300,
      height: 200,
      land: new Uint8Array(60000),
      latitude: { north: 60, span: 18 }
    };
    const geography = Molds.geography(mold);
    expect(geography.mapSize).toBeCloseTo(10);
    expect(geography.latitude).toBeCloseTo((30 / 162) * 100);
    expect(Molds.geography({ ...mold, latitude: { north: 90, span: 180 } })).toEqual({
      mapSize: 100,
      latitude: 50,
      longitude: 50
    });
    const { width, height } = Molds.mapSize(mold);
    expect(width / height).toBeCloseTo(1.5, 2);
  });

  it("nests boundary rings into polygons with holes, keeping islands inside holes as polygons", () => {
    const square = (a: number, b: number): [number, number][] => [
      [a, a],
      [b, a],
      [b, b],
      [a, b],
      [a, a]
    ];
    const polygons = nestRings([square(0, 10), square(2, 8), square(4, 6), square(20, 22)]);
    expect(polygons.map(p => p.length).sort()).toEqual([1, 1, 2]);
    expect(polygons.find(p => p.length === 2)![1]).toEqual(square(2, 8));
  });

  it("initializes required pack arrays and Wildlands defaults in initMoldPolitics", () => {
    const prevPack = globalThis.pack;
    try {
      globalThis.pack = { cells: { i: [0, 1, 2, 3] } } as unknown as typeof pack;
      initMoldPolitics();
      expect(pack.cells.s).toBeInstanceOf(Int16Array);
      expect(pack.cells.s).toHaveLength(4);
      expect(pack.cells.good).toBeInstanceOf(Uint16Array);
      expect(pack.cells.market).toBeInstanceOf(Uint16Array);
      expect(pack.cells.prosperity).toBeInstanceOf(Uint8Array);
      expect(pack.cells.development).toBeInstanceOf(Uint8Array);
      expect(pack.events).toEqual([]);
      expect(pack.journeys).toEqual([]);
      expect(pack.relief).toEqual([]);
      expect(pack.cultures[0].base).toBe("english");
      expect(pack.cultures[0].type).toBe("Generic");
    } finally {
      globalThis.pack = prevPack;
    }
  });

  it("keeps a straight coast through contrary coarse terrain, while v2 retains its old sites", () => {
    const saved = { options: globalThis.options, grid: globalThis.grid, pack: globalThis.pack };
    try {
      const land = Uint8Array.from({ length: 10000 }, (_, i) => Number(i % 100 < 50));
      const detail = planDetail({
        width: 100,
        height: 100,
        name: "shore",
        source: "atlas",
        owners: Uint16Array.from(land),
        land,
        nations: [{ key: "r-a", name: "A", fill: "#ababab" }]
      })!;
      globalThis.options = Options.getDefaultOptions();
      options.map.graph = {
        width: 100,
        height: 100,
        points: 400,
        sampling: "square",
        jitter: 0.9,
        detail,
        landSubdivision: 2
      };
      globalThis.grid = Grid.generate("shore", options.map.graph);
      grid.cells.h.fill(40);
      grid.cells.t = new Int8Array(grid.points.length).fill(2);
      grid.cells.f = new Uint16Array(grid.points.length).fill(1);
      globalThis.pack = {} as typeof pack;
      Pack.generate();
      const { h } = pack.cells;
      const p = fromXY(pack.cells.xy);
      expect(p.every(([x], i) => h[i] >= 20 === x < 50)).toBe(true);
      const old = { width: 100, height: 100, pixels: [5050], shore: [5051], version: 2 };
      options.map.graph.detail = old;
      Pack.generate();
      expect(pack.cells.h.every(v => v >= 20)).toBe(true);
      const legacy = fromXY(pack.cells.xy);
      options.map.graph.detail = { ...old, landRuns: detail.landRuns };
      Pack.generate();
      expect(fromXY(pack.cells.xy)).toEqual(legacy);
      expect(pack.cells.h.every(v => v >= 20)).toBe(true);
    } finally {
      Object.assign(globalThis, saved);
    }
  });

  it("ends generated rivers at the shoreline without shifting custom anchors", () => {
    const saved = { options: globalThis.options, pack: globalThis.pack };
    try {
      globalThis.options = Options.getDefaultOptions();
      options.map.graph.detail = { width: 100, height: 100, pixels: [], landRuns: [], version: 3 };
      globalThis.pack = {
        cells: {
          xy: toXY([
            [1, 1],
            [2, 1],
            [4, 1]
          ]),
          h: [25, 22, 10],
          v: toLists([[0], [1, 2, 3], [3, 2, 4]])
        },
        vertices: {
          xy: toXY([
            [0, 0],
            [1, 1],
            [3, 0],
            [3, 2],
            [4, 3]
          ])
        }
      } as unknown as typeof pack;
      expect(Rivers.getCourse([0, 1, 2]).points).toEqual([
        [1, 1],
        [2, 1],
        [3, 1]
      ]);
      expect(Rivers.getCourse([0, 1, 2], fromXY(pack.cells.xy)).points).toEqual([
        [1, 1],
        [2, 1],
        [4, 1]
      ]);
    } finally {
      Object.assign(globalThis, saved);
    }
  });

  it("bounds a river by the source scale without widening it when the same course gets more samples", () => {
    const previous = globalThis.options;
    try {
      globalThis.options = Options.getDefaultOptions();
      options.map.graph.detail = { width: 8000, height: 4000, pixels: [], version: 2 };
      const args = { flux: 64000, startingWidth: 1, widthFactor: 2, pointIndex: 20 };
      const offset = Rivers.getDrawOffset(args);
      expect(offset).toBeGreaterThan(0);
      expect(offset).toBeLessThanOrEqual((options.map.graph.width / 8000) * 0.12);
      expect(Rivers.getDrawOffset({ ...args, pointIndex: 10000 })).toBe(offset);
      delete options.map.graph.detail;
      expect(Rivers.getDrawOffset(args)).toBe(Rivers.getOffset(args));
    } finally {
      globalThis.options = previous;
    }
  });

  it("preserves a one-pixel island, adjacent water and fine cells after reconstruction", () => {
    const owners = new Uint16Array(10000);
    owners[5050] = 1;
    const detail = planDetail({
      width: 100,
      height: 100,
      name: "island",
      source: "atlas",
      owners,
      land: Uint8Array.from(owners),
      nations: [{ key: "s-a", name: "A", fill: "#abcdff" }]
    });
    expect(detail?.pixels).toEqual([5051, -4950, -4951, -4952, -5050, -5052, -5150, -5151, -5152]);
    expect(detail?.landRuns).toEqual([5050, 5051]);
    expect(detail?.subpixels).toEqual([5050]);
    expect(detail?.version).toBe(3);
    const previous = { options: globalThis.options, grid: globalThis.grid, pack: globalThis.pack };
    try {
      globalThis.options = Options.getDefaultOptions();
      options.map.graph = {
        width: 100,
        height: 100,
        points: 400,
        sampling: "square",
        jitter: 0.9,
        detail,
        landSubdivision: 2
      };
      globalThis.grid = Grid.generate("island", options.map.graph);
      grid.cells.h.fill(10);
      grid.cells.t = new Int8Array(grid.points.length).fill(-1);
      grid.cells.f = new Uint16Array(grid.points.length).fill(1);
      globalThis.pack = {} as typeof pack;
      Pack.generate();
      const before = fromXY(pack.cells.xy);
      expect(pack.cells.h.filter(h => h >= 20)).toHaveLength(9);
      expect(pack.cells.h[Pack.findCell(50.5, 50.5)!]).toBe(20);
      expect(pack.cells.h[Pack.findCell(49.5, 50.5)!]).toBeLessThan(20);
      options.map.graph = JSON.parse(JSON.stringify(options.map.graph));
      Pack.generate();
      expect(fromXY(pack.cells.xy)).toEqual(before);
      // a map saved before version 2 keeps its pixel centres on the lattice
      options.map.graph.detail = { width: 100, height: 100, pixels: [5051], subpixels: [5050] };
      Pack.generate();
      const island = fromXY(pack.cells.xy).filter((_, i) => pack.cells.h[i] >= 20);
      expect(island.map(([x, y]) => [Math.round(x * 3 - 0.5), Math.round(y * 3 - 0.5)]).sort()).toEqual(
        [150, 151, 152].flatMap(x => [150, 151, 152].map(y => [x, y])).sort()
      );
      const offLattice = (v: number) => Math.abs(v * 3 - 0.5 - Math.round(v * 3 - 0.5));
      for (const [x, y] of island) expect(offLattice(x) + offLattice(y)).toBeLessThan(1e-9);
    } finally {
      Object.assign(globalThis, previous);
    }
  });

  it("splits land in every mold (3 for the planet) and subdivides land deterministically in Pack.generate()", () => {
    const oceanMold: Mold = {
      name: "OceanWorld",
      source: "atlas",
      width: 100,
      height: 50,
      land: new Uint8Array(5000).map((_, i) => (i < 1000 ? 1 : 0))
    };
    expect(Molds.landShare(oceanMold)).toBeCloseTo(0.2);
    expect(Molds.landSubdivision(oceanMold)).toBe(2);
    expect(Molds.landSubdivision({ ...oceanMold, land: new Uint8Array(5000).fill(1) })).toBe(2);
    expect(Molds.landSubdivision({ ...oceanMold, points: 300_000 })).toBe(3);
    expect(Molds.landSubdivision({ ...oceanMold, points: 300_000, owners: new Uint16Array(5000) })).toBe(8);

    const prevGrid = globalThis.grid;
    const prevPack = globalThis.pack;
    const prevOptions = globalThis.options;
    try {
      globalThis.options = Options.getDefaultOptions();
      options.map.graph = { width: 200, height: 100, points: 400, sampling: "square", jitter: 0.9 };
      globalThis.grid = Grid.generate("subdiv-seed", options.map.graph);
      grid.cells.h = new Uint8Array(grid.points.length).fill(50);
      grid.cells.t = new Int8Array(grid.points.length).fill(2);
      grid.cells.f = new Uint16Array(grid.points.length).fill(1);
      globalThis.pack = {} as typeof pack;

      options.map.graph.landSubdivision = 1;
      Pack.generate();
      const baseCount = pack.cells.i.length;

      options.map.graph.landSubdivision = 2;
      Pack.generate();
      const subdividedPointsA = fromXY(pack.cells.xy).map(([x, y]) => [x, y]);
      expect(subdividedPointsA.length).toBeGreaterThan(baseCount * 3); // 2×2 per land cell

      Pack.generate();
      expect(fromXY(pack.cells.xy)).toEqual(subdividedPointsA);

      // the 5M-cell planet: 8 × 8 distinct cells per land grid cell, inside it
      options.map.graph.landSubdivision = 8;
      Pack.generate();
      const fine = fromXY(pack.cells.xy);
      expect(new Set(fine.map(String)).size).toBe(fine.length);
      const inner = grid.cells.i.find(i => !grid.cells.b[i])!;
      const [gx, gy] = grid.points[inner];
      const own = fine.filter((_, i) => pack.cells.g[i] === inner);
      expect(own).toHaveLength(64);
      for (const [x, y] of own) expect(Math.max(Math.abs(x - gx), Math.abs(y - gy))).toBeLessThan(grid.spacing * 0.55);
    } finally {
      globalThis.grid = prevGrid;
      globalThis.pack = prevPack;
      globalThis.options = prevOptions;
    }
  });

  it("updates only affected poles in States.getPoles(onlyIds) and batches changes in States.setCellsBatch()", () => {
    const prevGrid = globalThis.grid;
    const prevPack = globalThis.pack;
    const prevOptions = globalThis.options;
    try {
      globalThis.options = Options.getDefaultOptions();
      options.map.graph = { width: 200, height: 100, points: 64, sampling: "square", jitter: 0 };
      globalThis.grid = Grid.generate("batch-seed", options.map.graph);
      grid.cells.h = new Uint8Array(grid.points.length).fill(50);
      grid.cells.t = new Int8Array(grid.points.length).fill(2);
      grid.cells.f = new Uint16Array(grid.points.length).fill(1);
      globalThis.pack = {} as typeof pack;
      Pack.generate();
      const n = pack.cells.i.length;
      pack.cells.f = new Uint16Array(n).fill(1);
      pack.cells.state = new Uint16Array(n).map((_, i) => (cellPoint(pack.cells, i)[0] < 100 ? 1 : 2));
      pack.cells.province = new Uint16Array(n);
      pack.cells.burg = new Uint16Array(n);
      pack.cells.pop = new Float32Array(n).fill(1);
      pack.features = [{ i: 0 }, { i: 1, type: "island", land: true }] as unknown as typeof pack.features;
      pack.burgs = [{ i: 0 }] as unknown as typeof pack.burgs;
      pack.provinces = [{ i: 0 }] as unknown as typeof pack.provinces;
      const center1 = pack.cells.i.find(i => pack.cells.state[i] === 1)!;
      const center2 = pack.cells.i.find(i => pack.cells.state[i] === 2)!;
      const swapCell = pack.cells.i.find(i => pack.cells.state[i] === 1 && i !== center1)!;
      pack.states = [
        { i: 0, name: "Neutrals" },
        { i: 1, name: "Alpha", center: center1, pole: [999, 999], neighbors: [] },
        { i: 2, name: "Beta", center: center2, pole: [888, 888], neighbors: [] }
      ] as unknown as typeof pack.states;

      const affected = States.setCellsBatch(new Map([[swapCell, 2]]));
      expect([...affected].sort()).toEqual([1, 2]);
      expect(pack.cells.state[swapCell]).toBe(2);
      expect(pack.states[1].pole).not.toEqual([999, 999]);
      expect(pack.states[2].pole).not.toEqual([888, 888]);
    } finally {
      globalThis.grid = prevGrid;
      globalThis.pack = prevPack;
      globalThis.options = prevOptions;
    }
  });

  it("shrinks state labels below 40% on dense maps and declutters analytically without getBoundingClientRect", () => {
    const prevPack = globalThis.pack;
    const prevOptions = globalThis.options;
    const prevStyles = globalThis.styles;
    try {
      globalThis.options = Options.getDefaultOptions();
      globalThis.styles = {
        labels: { options: { zoomSize: "geometric" }, groups: { state: { attrs: { "font-size": "22" } } } }
      } as unknown as typeof styles;
      options.map.graph = { width: 200, height: 100, points: 100, sampling: "square", jitter: 0.9 };
      globalThis.pack = {
        cells: {
          i: [0, 1],
          xy: toXY([
            [50, 50],
            [80, 50]
          ]),
          f: [1, 1],
          state: new Uint16Array([1, 2]),
          find: () => 0
        },
        features: [{ i: 0 }, { i: 1, type: "island", shoreline: [] }],
        states: Array.from({ length: 45 }, (_, i) => ({
          i,
          name: i === 1 ? "Long Kingdom Name" : `S${i}`,
          fullName: i === 1 ? "Long Kingdom Name" : `S${i}`,
          center: 0,
          pole: [50, 50],
          cells: 4,
          area: 12
        }))
      } as unknown as typeof pack;
      Pack.findCell = (x: number, y: number) => (Math.hypot(x - 50, y - 50) <= 5 ? 0 : 1);

      const fitted = fitStateLabel(pack.states[1], "state");
      expect(fitted.fontSize).toBeLessThan(40);

      const container = document.createElement("g");
      const group = document.createElement("g");
      group.dataset.group = "state";
      const t1 = document.createElement("text");
      t1.id = "stateLabel1";
      const t2 = document.createElement("text");
      t2.id = "stateLabel2";
      t1.getBoundingClientRect = () => {
        throw new Error("should not force layout");
      };
      t2.getBoundingClientRect = () => {
        throw new Error("should not force layout");
      };
      group.append(t1, t2);
      container.append(group);

      const scene = new Map([
        [
          "stateLabel1",
          {
            id: "stateLabel1",
            entityId: 1,
            type: "state" as const,
            group: "state",
            text: "Big State",
            fontSize: 100,
            anchor: [100, 100] as [number, number]
          }
        ],
        [
          "stateLabel2",
          {
            id: "stateLabel2",
            entityId: 2,
            type: "state" as const,
            group: "state",
            text: "Small State",
            fontSize: 50,
            anchor: [100, 100] as [number, number]
          }
        ]
      ]);
      declutterLabels(container, scene);
      expect(t1.style.visibility).toBe("");
      expect(t2.style.visibility).toBe("hidden");
    } finally {
      globalThis.pack = prevPack;
      globalThis.options = prevOptions;
      globalThis.styles = prevStyles;
    }
  });
});
