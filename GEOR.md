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
borders can be drawn at county scale. Generating takes longer: about 25 s for a nation's region and 40 s for the
planet. Trees and grass show at 20% density (none on the planet), the ice layer starts off, and labels and relief
redraw once a zoom settles (the "speed" performance preset, now the default), which keeps panning smooth.

Nation names fit inside their nation however small it is (mold label groups may shrink below the generator's usual
minimum) and appear at the first zoom where they are readable: groups `mold-z1`, `mold-z2`, `mold-z4`, `mold-z8` and
`mold-z16`. Change their ranges in the Labels editor, or move a nation's name to another group. The placeholder capitals
have no icons and no names.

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
  `options-model.ts` (cell count, latitude, default performance preset), `fit-state-label.ts` (smaller minimum for mold names), `options-schema.ts` (`map.geor`), `lifecycle.ts`, `options-panel.ts`, `shell.ts`, `index.html` (buttons)
  and `shell.ts` (`warnIfServerless` allows the offline file).
- `vite.config.ts` (`--mode offline`) and `scripts/build-offline.mjs`.

Keep the hooks small so upstream releases merge cleanly: `git fetch upstream && git merge upstream/master`.
