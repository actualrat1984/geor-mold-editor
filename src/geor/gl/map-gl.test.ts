// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { MapGLLayers } from "./map-gl";

describe("GPU map layers", () => {
  it("leave exports with the SVG paths and without their images", () => {
    document.body.innerHTML = `<svg id="map" class="geor-gl"><g id="biomes"><path d="M0 0"/><image data-geor-gl="biomes"/></g>
      <g id="statesBody"><path id="state1"/><image data-geor-gl="states"/></g></svg>`;
    const clone = document.getElementById("map")!.cloneNode(true) as Element;
    MapGLLayers.prepareExport(clone);
    expect(clone.classList.contains("geor-gl")).toBe(false);
    expect(clone.querySelectorAll("[data-geor-gl]").length).toBe(0);
    expect(clone.querySelectorAll("path").length).toBe(2);
    expect(document.querySelectorAll("[data-geor-gl]").length).toBe(2); // the live map keeps them
  });

  it("stay off without WebGL2, so the SVG layers paint as before", () => {
    expect(MapGLLayers.init()).toBe(false);
    expect(document.getElementById("map")!.classList.contains("geor-gl")).toBe(false);
  });
});
