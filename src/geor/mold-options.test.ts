// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { Options } from "@/model/options/options-model";

describe("Ge'or mold record in a .map file", () => {
  it("survives loading the saved settings", () => {
    globalThis.options = Options.getDefaultOptions();
    const geor = {
      id: "grimmel-republic-abc",
      name: "Grimmel Republic",
      frame: [4595.5, 1352.1, 4833, 1687.7] as [number, number, number, number],
      year: 597,
      plane: "surface",
      origin: [0, 3, 3, 0, 7],
      applied: ["s-mold-grimmel-republic-abc-c7"]
    };
    const detail = { width: 4, height: 2, pixels: [-1, 2, 6], subpixels: [1], version: 3, landRuns: [1, 2, 5, 6] };
    const map = Options.getDefaultOptions().map;
    Options.applyLoaded(JSON.parse(JSON.stringify({ ...map, graph: { ...map.graph, detail }, geor })));
    expect(options.map.graph.detail).toEqual(detail);
    Options.persist();
    const stored = JSON.parse(localStorage.getItem("fmg-options")!);
    expect(stored.map.graph.detail).toBeUndefined();
    expect(stored.map.geor).toBeUndefined();
    expect(options.map.graph.detail).toEqual(detail);
    expect(options.map.geor).toEqual(geor);
  });

  it("keeps the planet's 8 × 8 land subdivision, and refuses more", () => {
    globalThis.options = Options.getDefaultOptions();
    const map = Options.getDefaultOptions().map;
    Options.applyLoaded(JSON.parse(JSON.stringify({ ...map, graph: { ...map.graph, landSubdivision: 8 } })));
    expect(options.map.graph.landSubdivision).toBe(8);
    Options.applyLoaded(JSON.parse(JSON.stringify({ ...map, graph: { ...map.graph, landSubdivision: 9 } })));
    expect(options.map.graph.landSubdivision).not.toBe(9);
  });

  it("upgrades old default/capped zoom limits (20, 50, 60, 200, 400, 2000) once to 5000 and preserves user-picked limits afterwards", () => {
    localStorage.clear();
    for (const oldMax of [20, 50, 60, 200, 400, 2000]) {
      localStorage.removeItem("geor-zoom-upgraded-5000");
      localStorage.setItem("fmg-options", JSON.stringify({ app: { zoomExtent: { min: 1, max: oldMax } } }));
      Options.restore();
      expect(options.app.zoomExtent.max).toBe(5000);
    }

    Options.restore();
    expect(options.app.zoomExtent.max).toBe(5000);

    localStorage.removeItem("geor-zoom-upgraded-5000");
    localStorage.setItem("geor-zoom-upgraded-2000", "1");
    localStorage.setItem("fmg-options", JSON.stringify({ app: { zoomExtent: { min: 1, max: 60 } } }));
    Options.restore();
    expect(options.app.zoomExtent.max).toBe(60);

    localStorage.setItem("fmg-options", JSON.stringify({ app: { zoomExtent: { min: 1, max: 500 } } }));
    Options.restore();
    expect(options.app.zoomExtent.max).toBe(500);
  });
});
