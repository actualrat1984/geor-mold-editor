import { describe, expect, it } from "vitest";
import { toLists, toXY } from "@/model/graph/mesh";
import { groupCells, groupInstances, visibleRanges } from "./zones";

describe("Ge'or camera zones", () => {
  it("keeps a crossing cell visible on both sides of a seam and draws each vertex once", () => {
    const { zones, total } = groupCells(
      toXY([
        [2, 1],
        [3, 1],
        [155, 78]
      ]),
      toLists([
        [0, 1, 2],
        [1, 2, 3],
        [4, 5, 6]
      ]),
      toXY([
        [1, 0.5],
        [2.8, 0.5],
        [2.8, 2.2],
        [4, 1],
        [154, 77],
        [157, 78],
        [155, 79]
      ]),
      160,
      80
    );
    expect(zones).toHaveLength(8192);
    expect(total).toBe(9);
    expect(visibleRanges(zones, { x: 0, y: 0, scale: 1 }, 160, 80)).toEqual([{ first: 0, count: 9 }]);
    expect(visibleRanges(zones, { x: -27, y: 0, scale: 10 }, 25, 100)).toEqual([{ first: 0, count: 6 }]);
    expect(visibleRanges(zones, { x: -46300, y: -23300, scale: 300 }, 200, 200)).toEqual([{ first: 6, count: 3 }]);
    expect(visibleRanges(zones, { x: -309900, y: -155900, scale: 2000 }, 200, 200)).toEqual([{ first: 6, count: 3 }]);
  });

  it("groups relief instances into 2,048 zones and culls offscreen symbols at deep zoom", () => {
    const { zones, ids, total } = groupInstances(
      [
        { x: 1, y: 1, size: 1 },
        { x: 155, y: 78, size: 1 }
      ],
      160,
      80
    );
    expect(zones).toHaveLength(8192);
    expect(total).toBe(2);
    expect(ids[0]).toBe(129);
    expect(ids[1]).toBe(8060);
    expect(visibleRanges(zones, { x: -46300, y: -23300, scale: 300 }, 200, 200)).toEqual([{ first: 1, count: 1 }]);
  });
});
