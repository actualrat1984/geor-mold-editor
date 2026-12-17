import { describe, expect, it } from "vitest";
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
});
