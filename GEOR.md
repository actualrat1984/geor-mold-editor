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

Every mold splits each land grid cell into side × side jittered cells (`2×2` default, `120k` points for regional molds; `8×8`, about 8 km, for the atlas planet; `Molds.landSubdivision`, kept in `map.graph.landSubdivision`), while whole-world molds pre-refine Central Erisdar and Grimmel Peninsula to `12×12` (with a `6×6` transition halo) so the planet opens with 417 canonical nations merged by atlas key. Sub-cells get a fixed jitter (the same map always gets the same cells) and heights interpolated from the neighbouring grid cells, so dense land slopes and drains; rivers take each cell's rain in proportion to its area. Sides above 3 (only the planet) number their jitter `i * 1024 + a * 32 + b` and drop any repeated site before triangulation, so maps saved with `2×2` or `3×3` keep their cells. Their rivers gather flux in floats: a planet cell's rain is below 1, which the Uint16 flux array dropped (443 rivers instead of 2,380).

### Millions of cells: the flat mesh

The Voronoi lists (`cells.xy`, `cells.v`, `cells.c`, `vertices.xy`, `vertices.c`, `vertices.v`) are flat typed arrays (`src/model/graph/mesh.ts`), read through accessors such as `cellNeighbors(cells, i)` or `vertexPoint(vertices, v)`. Typed arrays live outside V8's 4 GB pointer-compressed heap, which arrays of small arrays filled at ~600 bytes a cell (the tab crashed at 4M cells). The build gives exactly the cells and vertices the nested arrays gave, so saved maps load unchanged; `MapRestoration` and the WebGL layer read the arrays directly. Measure heap with CDP `Runtime.getHeapUsage`: `performance.memory.usedJSHeapSize` counts typed arrays too.

On a GTX 1050 Ti (headless Chromium, the atlas planet): 1,057,332 cells went from 1,076 MB of V8 heap and 21.7 s to open to 152 MB and 14.8 s. The `8×8` planet has 4,820,033 cells, opens in 45 s with 138 MB of V8 heap and 1.17 GB of typed arrays, and costs 90–108 ms for a 6-step wheel zoom and 103–113 ms for a 40-step pan.

### Add detail: finer cells where you work

The **Add detail** button (next to Apply to worldmap) lets you drag a box over any map, the whole world included, or click **Refine current view** when zoomed in (`>= 4x`), and pick a cell size (down to `~250 m–500 m`, up to `160 × 160` cells per land grid cell, `8.5M` cell cap: at 8.3M cells the planet used 0.55 GB of V8 heap and 3.6 of the GTX 1050 Ti's 4 GB of video memory, and the box took 70 s), with **Undo last detail** to revert the latest box you added (even when already at maximum detail; the boxes a mold arrives with, counted in `map.graph.refineFixed`, are never undone). The boxes are kept in `map.graph.refine` as `[left, top, right, bottom, side]` and replayed by `Pack.generate()` when a map loads, preserving existing `<= 16` (`1024/32` hash) and `<= 48` (`4096/64` hash) cell coordinates while `> 48` boxes use `65536/256` with a 2-ring smooth transition (`boxSideAt`). Inside a box the fine cells replace the atlas border pixels (`refineLand` in `detail.ts`, which also sub-divides tiny territories `<= 32` px into `3×3` cells), except on water. The map is rebuilt on the same grid by `MapRestoration.regraph()` (with shallow-copied read-only grid/pack geometry): nations, rivers, relief and edits carry over, and `map.geor.origin` is remapped so Apply to worldmap still sends only what you changed. A map without roads skips reconnecting capitals to roads, which took 47 s on the planet. Making a submap drops the boxes.

**Atlas coastlines and rivers (detail plan v3)**

New atlas molds store the land mask as half-open pixel runs in `map.graph.detail.landRuns`. Both sides of a political boundary get sites. Water surrounds small islands and faces coastal land, even when the coarse climate grid disagrees. Real sites around the perimeter keep the clipped ocean inside the mesh. SVG uses the shared shoreline vertices and WebGL interpolates depth over the climate grid. Generated rivers stop at their shared coastal edge. Channel width follows flow and source pixel size, so extra samples along a river no longer widen it.

The file stores the full plan and the original ownership array. Browser preferences omit both to stay within local storage limits. Existing unversioned and v2 plans keep their previous point placement, jitter and conditional shore rules. Generate a new mold for v3 geometry. The 8.5 million cell ceiling and protection for built-in refinement boxes still apply.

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
- The editor zooms to `5000×`. The former `2000×` ceiling upgrades once. Previously migrated custom limits and subsequent choices persist. WebGL2 uses camera-relative projection and culls off-screen geometry across 8,192 GPU camera zones. Use Add detail for finer editing cells.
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
