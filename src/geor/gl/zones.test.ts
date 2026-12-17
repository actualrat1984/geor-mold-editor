import { describe, expect, it } from "vitest";
import { groupCells, visibleRanges } from "./zones";

describe("Ge'or camera zones", () => {
  it("keeps a crossing cell visible on both sides of a seam and draws each vertex once", () => {
    const { zones, total } = groupCells(
      [
        [9, 5],
        [12, 5],
        [150, 75]
      ],
      [
        [0, 1, 2],
        [1, 2, 3],
        [4, 5, 6]
      ],
      [
        [7, 2],
        [11, 2],
        [11, 9],
        [14, 5],
        [148, 72],
        [153, 74],
        [150, 77]
      ],
      160,
      80
    );
    expect(zones).toHaveLength(128);
    expect(total).toBe(9);
    expect(visibleRanges(zones, { x: 0, y: 0, scale: 1 }, 160, 80)).toEqual([{ first: 0, count: 9 }]);
    expect(visibleRanges(zones, { x: -101, y: 0, scale: 10 }, 25, 100)).toEqual([{ first: 0, count: 6 }]);
    expect(visibleRanges(zones, { x: -1450, y: -700, scale: 10 }, 100, 100)).toEqual([{ first: 6, count: 3 }]);
  });
});
