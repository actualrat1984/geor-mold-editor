# Ge'or Mold Editor

A private fork of [Azgaar's Fantasy Map Generator](https://github.com/Azgaar/Fantasy-Map-Generator) (MIT) for building
nations on Ge'or. It opens and works exactly like the generator, with two additions beside **New Map**:

- **Import mold**: choose a map image whose land is surrounded by water (for example Western Erisdar cut from the
  world map). The editor finds the sea from the image border and shows land and water. Adjust **Sea sensitivity**,
  **Smallest island** and **Smallest lake**, and click any area to switch it between land and water. **Create mold**
  generates the map.
- **Generate mold**: in the Ge'or atlas, select a nation and press **Generate mold**. The atlas opens this editor in a
  new tab and sends that nation's region: land and water from its own rasters, the latitude band and the scale in km.

A mold is a blank slate: the exact coastline and lakes, relief made with the generator's own hill and range tools,
then its usual rivers, biomes and ice. Every state, province, town, culture, religion, route, market and marker is
removed. Draw nations with the States, Provinces and Paint tools and save a `.map` file as usual.

## Build the offline file

```sh
npm ci
node scripts/build-offline.mjs
```

This writes `dist-offline/Geor-Mold-Editor.html`, one file (about 26 MB) that runs from disk in Brave or Chrome. Put
it in the same folder as `Geor-Atlas-*.html`. `npm run dev` still runs the normal web version.

## Where the changes are

- `src/geor/`: molds (`mold.ts`), clearing politics (`mold-politics.ts`), the dialogs and the atlas hand-off
  (`mold-dialog.ts`).
- Small hooks marked `Ge'or` in `heightmap-generator.ts` (mold heights), `generation-pipeline.ts` (last step),
  `options-model.ts` (cell density and latitude), `lifecycle.ts`, `options-panel.ts`, `shell.ts`, `index.html` (buttons)
  and `shell.ts` (`warnIfServerless` allows the offline file).
- `vite.config.ts` (`--mode offline`) and `scripts/build-offline.mjs`.

Keep the hooks small so upstream releases merge cleanly: `git fetch upstream && git merge upstream/master`.
