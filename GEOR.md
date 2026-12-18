# Ge'or Mold Editor

A private fork of [Azgaar's Fantasy Map Generator](https://github.com/Azgaar/Fantasy-Map-Generator) (MIT) for building
nations on Ge'or. It opens and works exactly like the generator, with three additions beside **New Map**:

- **Import mold**: choose a map image whose land is surrounded by water (for example Western Erisdar cut from the
  world map). The editor finds the sea from the image border and shows land and water. Adjust **Sea sensitivity**,
  **Smallest island** and **Smallest lake**, and click any area to switch it between land and water. **Create mold**
  generates the map.
- **Generate mold**: in the Ge'or atlas, select a nation and press **Generate mold**, or drag a rectangle with the
  dashed-square region tool. The atlas opens this editor in a new tab and sends the region: land and water, the owner
  of every pixel, the region's frame on the world map, its latitude band and its scale in km.
- **Apply to worldmap**: sends the cells whose state changed since the mold opened back to the atlas as territory
  claims in world coordinates, with any new nations. If the atlas is closed it saves a patch file for the atlas's
  Backup & restore.

A mold keeps the exact coastline and lakes, adds relief made with the generator's own hill and range tools, then its
usual rivers, biomes and ice. Generated states, provinces, towns, cultures, religions, routes, markets and markers are
removed. Atlas nations come back as locked states with their atlas names, colours and borders, tagged `geor.<atlas id>`
(each gets an automatic capital, as the generator requires). The mold's frame and each cell's original state are kept
in `options.map.geor`, so they are saved in the `.map` file and Apply to worldmap still works after reopening it.

Molds use 200,000 cells (the atlas asks for 300,000 for the whole planet), beyond the Points slider's 100,000, so
borders can be drawn at county scale. Generating a mold skips political/society/economy/military steps and materializes
atlas nations in one batched pass (`src/geor/mold-politics.ts`), taking ~1–2 s for a region and ~3–9 s end-to-end for
the whole 300k-cell planet (down from ~25 s / ~40 s). Trees and grass show at 20% density (none on the planet), the ice
layer starts off, `stateHalos` auto-disables on large molds (`> 80` nations or `> 100,000` cells), and labels and relief
redraw once a zoom settles (the "speed" performance preset, now the default), keeping panning smooth.

## GPU map ground

The ground of the map (ocean with depth shading, lakes, land, biomes, relief icons, state fills, rivers, state/province borders and coastlines)
is drawn by the GPU on a WebGL2 canvas under the SVG map, every camera frame, straight from the map data
(`src/geor/gl/map-gl.ts`). Cells are triangles reading state, province, biome and height from a data texture; borders
and coastlines come from comparing neighbouring pixels, so they stay crisp at any zoom; relief is one instanced draw
from a texture holding each symbol once; rivers are triangulated once on change; and ocean, lakes, land, biomes and states
fuse into a single vertex pass when relief is faded or off. Its cost depends on screen pixels, not on the number of cells.
Names, burgs and markers stay SVG on top (pre-decluttered analytically before DOM materialization). The SVG layers the
canvas replaces stay in the DOM, hidden, for the editors; exports show them again.

On your GPU (GTX 1050 Ti, headless Chromium with GPU rasterization) a 136,000-cell mold needs 0.18 s of main-thread
work while panning instead of 0.67 s, 0.24 s while zooming instead of 0.84 s, and no image loading after a gesture.
A WebGL emulated on the CPU (SwiftShader, llvmpipe) is refused and the editor paints SVG as before, as it does without
WebGL2 or with `localStorage.setItem("geor-gl", "off")`. Relief icons cannot be clicked one by one while it is on.

### Dense land in every mold

Every mold splits each land grid cell into side × side jittered cells (`2×2` default, `120k` points for regional molds; `Molds.landSubdivision`, kept in `map.graph.landSubdivision`), while whole-world molds pre-refine Central Erisdar and Grimmel Peninsula to `12×12` (with a `6×6` transition halo) so the planet opens with ~802,739 cells (~20.6 s, 417 canonical nations merged by atlas key). Sub-cells get a fixed jitter (the same map always gets the same cells) and heights interpolated from the neighbouring grid cells, so dense land slopes and drains; rivers take each cell's rain in proportion to its area. On a GTX 1050 Ti: 6-step wheel zoom 340–375 ms (46–47 ms at 300×), 40-step pan 155–162 ms.

### Add detail: finer cells where you work

The **Add detail** button (next to Apply to worldmap) lets you drag a box over any map, the whole world included, or click **Refine current view** when zoomed in (`>= 4x`), and pick a cell size (down to `~250 m–500 m`, up to `160 × 160` cells per land grid cell, `2.25M` cell cap: the tab crashed at 4M), with **Undo last detail** to revert the latest box you added (even when already at maximum detail; the boxes a mold arrives with, counted in `map.graph.refineFixed`, are never undone). The boxes are kept in `map.graph.refine` as `[left, top, right, bottom, side]` and replayed by `Pack.generate()` when a map loads, preserving existing `<= 16` (`1024/32` hash) and `<= 48` (`4096/64` hash) cell coordinates while `> 48` boxes use `65536/256` with a 2-ring smooth transition (`boxSideAt`). Inside a box the fine cells replace the atlas border pixels (`refineLand` in `detail.ts`, which also sub-divides tiny territories `<= 32` px into `3×3` cells), except on water. The map is rebuilt on the same grid by `MapRestoration.regraph()` (with shallow-copied read-only grid/pack geometry): nations, rivers, relief and edits carry over, and `map.geor.origin` is remapped so Apply to worldmap still sends only what you changed. A map without roads skips reconnecting capitals to roads, which took 47 s on the planet. Making a submap drops the boxes.

**Clean cell mesh (detail plan version 2).** A cell polygon keeps all its sides: the Voronoi builder used to stop at 20, and the sparse-ocean cells beside a fine coast have more, so their polygons were cut and the GPU ground showed straight lines across the sea. `planDetail` now (`version: 2` in `map.graph.detail`) keeps small islands (`< 1024` px) whole with a water ring, and lists open-sea pixels beside kept land as `shore`, which `refineLand` places only where the grid has sea too, so no river or land is cut. Pixel points get a small fixed jitter, so no collinear rows make needle cells. Without these, kept land pixels next to the sparse deep ocean ran out as land spikes hundreds of km long. Maps saved before have no `version` and rebuild exactly as before.

## Names and borders on every map

These apply to every map the editor opens, not only molds:

- Names never overlap. After each zoom or pan the names on screen are checked in order of importance (nations,
  added labels, provinces, capitals, cities, towns, rivers, routes; larger before smaller) and a name that would
  collide with one already placed is hidden until zooming gives it room (`src/renderers/labels/declutter.ts`).
- Names grow with the square root of the zoom (the labels style's zoom size defaults to "geometric"), so zooming in
  spreads them apart and reveals smaller nations. Nation names stay at every zoom (the state label group has no
  maximum zoom).
- Borders keep their width and dash pattern on screen at every zoom; the Style editor sets them as seen at zoom 1
  (`src/renderers/border-sizes.ts`).
- The map zooms to `2000` (5× deeper than `400`). Legacy default/capped limits (`20`, `50`, `60`, `200`, `400`) upgrade once to `2000` via `geor-zoom-upgraded-2000`, preserving any limit the user picks afterward. WebGL2 subtracts the float64 camera origin in JS (`uView.yz`) before float32 projection so `2000×` views remain rock-steady, state titles (`src/geor/titles.ts`) scale cleanly via cached anchor transforms, `MapBrush` + `PaintEditor` + `brush-circle.ts` scale brush radius smoothly for single-cell editing at `1500×..2000×`, `draw-scalebar.ts` displays ticks down to `50 m`, and `MapGLLayers` culls triangles and relief symbols across **8,192 (`128 × 64`) GPU camera zones** while fading oversized relief domes out between `16x` and `32x`.
- Scale Engine (dense & mold maps): land-to-land Voronoi edges subdivide deterministically (`landSubdivision`, ~283k pack cells on a 300k whole-world mold), heavy SVG ground layers (`biomes`, `states`, `borders`, `relief`) defer while `MapGLLayers.active` and flush before SVG export, paint overlays batch into per-color `<path>` elements above 250 cells, and `States.setCellsBatch()` + `redrawStateLabels()` update only affected states (~106 ms carve on 283k cells). Dense state labels shrink down to 16 map px inside their borders (`fit-state-label.ts`) using greedy Voronoi raycasts (`label-raycast.ts`), cull off-size screen labels (`5.5..90` px), and declutter analytically via `estimateLabelBox` without DOM reflows.

In molds the placeholder capitals carry the tag `geor.placeholder`: they draw no icon and no name.

## Build the offline file

```sh
npm ci
node scripts/build-offline.mjs
```

This writes `dist-offline/Geor-Mold-Editor.html`, one file (about 26 MB) that runs from disk in Brave or Chrome. Put
it in the same folder as `Geor-Atlas-*.html`. `npm run dev` still runs the normal web version.

## Where the changes are

- `src/geor/`: molds (`mold.ts`), politics and atlas nations (`mold-politics.ts`), the dialogs and the atlas hand-off
  (`mold-dialog.ts`), the world-map patch (`mold-apply.ts`).
- Small hooks marked `Ge'or` in `heightmap-generator.ts` (mold heights), `generation-pipeline.ts` (last step),
  `options-model.ts` (cell count, latitude, default performance preset), `draw-burg-icons.ts` (placeholder capitals), `labels-renderer.ts`, `draw-borders.ts`, `zoom.ts`, `labels-generator.ts` and `default-styles.json` (names and borders above), `options-schema.ts` (`map.geor`), `lifecycle.ts`, `options-panel.ts`, `shell.ts`, `index.html` (buttons)
  and `shell.ts` (`warnIfServerless` allows the offline file).
- `src/geor/detail-tool.ts` (Add detail), `map-restoration.ts` (`regraph`), `pack-generator.ts` and `resample.ts` (`map.graph.refine`).
- `src/geor/gl/map-gl.ts` (GPU map ground), hooked in `layers.ts`, `zoom.ts`, `style-writer.ts`, `export.ts` and `draw-relief-icons.ts`.
- `vite.config.ts` (`--mode offline`) and `scripts/build-offline.mjs`.

Keep the hooks small so upstream releases merge cleanly: `git fetch upstream && git merge upstream/master`.
