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
    Options.applyLoaded(JSON.parse(JSON.stringify({ ...Options.getDefaultOptions().map, geor })));
    expect(options.map.geor).toEqual(geor);
  });
});
