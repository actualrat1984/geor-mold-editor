// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { MapGLLayers } from "./map-gl";

describe("GPU map layers", () => {
  it("leave exports with the SVG layers shown", () => {
    document.body.innerHTML = `<svg id="map" class="geor-gl"><g id="biomes"><path d="M0 0"/></g></svg>`;
    const clone = document.getElementById("map")!.cloneNode(true) as Element;
    MapGLLayers.prepareExport(clone);
    expect(clone.classList.contains("geor-gl")).toBe(false);
    expect(document.getElementById("map")!.classList.contains("geor-gl")).toBe(true); // the live map keeps it
  });

  it("stay off without WebGL2, so the SVG layers paint as before", () => {
    document.body.innerHTML = `<svg id="map"></svg>`;
    expect(MapGLLayers.init()).toBe(false);
    expect(document.getElementById("map")!.classList.contains("geor-gl")).toBe(false);
    expect(document.getElementById("georMapCanvas")).toBeNull();
  });
});
