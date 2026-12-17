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

## GPU map layers

Biomes, relief icons, state fills and state/province borders are painted by the GPU from the map data instead of by
the browser from SVG paths (`src/geor/gl/map-gl.ts`). Cells are triangles in WebGL2 with each cell's state, province and
biome in a data texture; borders come from comparing neighbouring pixels, so they stay crisp and one width at any zoom;
relief symbols are rasterized once per size and stamped onto a canvas. Each settled view renders the visible area
(with a margin) into an `<image>` inside its layer, so layers keep their order, opacity and toggles, and a gesture only
scales the images. The SVG paths stay in the DOM, hidden, for the editors, and exports strip the images and show the
paths again.

On a 136,000-cell mold this cut main-thread work while panning from 0.52 s to 0.22 s and while zooming from 1.7 s to
0.5 s; most of the old cost was the 5,000 relief icons. The work moves to a short repaint when the view settles.
Relief icons cannot be clicked one by one while the GPU layers are on. Without WebGL2, or with
`localStorage.setItem("geor-gl", "off")`, the editor paints SVG as before.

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
- The map zooms to 60 (it was 20). A browser still on the old maximum of 20 moves to 60.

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
- `src/geor/gl/map-gl.ts` (GPU map layers), hooked in `layers.ts`, `zoom.ts`, `style-writer.ts`, `export.ts` and `draw-relief-icons.ts`.
- `vite.config.ts` (`--mode offline`) and `scripts/build-offline.mjs`.

Keep the hooks small so upstream releases merge cleanly: `git fetch upstream && git merge upstream/master`.
