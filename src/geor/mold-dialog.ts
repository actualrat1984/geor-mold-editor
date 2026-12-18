// Ge'or: the "Import mold" and "Generate mold" windows, and the hand-off from the Ge'or atlas

import { regenerateMap } from "@/app/lifecycle";
import { hideLoading, showLoading } from "@/app/loading";
import { Services } from "@/services";
import type { BrowserSave } from "@/services/io/browser-saves";
import { Dialog } from "@/ui/dialog/dialog";
import { toast } from "@/ui/toasts";
import { ensureEl } from "@/utils/node-utils";
import { escapeHtml } from "@/utils/string-utils";
import { fromOpener, georRegion, moldFromAtlas, moldSeed, newAtlasMold, tellAtlasReady } from "./atlas-handoff";
import {
  cleanMask,
  DEFAULT_MASK_SETTINGS,
  type MaskSettings,
  type Mold,
  Molds,
  maskFromImage,
  readImage
} from "./mold";

const SEA = [38, 72, 84];
const LAND = [233, 214, 172];

let pixels: ImageData | null = null;
let rawLand: Uint8Array | null = null; // before the user's clicks
let land: Uint8Array | null = null;
let settings: MaskSettings = { ...DEFAULT_MASK_SETTINGS, flips: [] };
let showMask = true;

/** Generate the mold map: FMG's own New Map flow, with the mold as the heightmap */
export function openMold(mold: Mold, ask = true): void {
  const start = () => {
    Dialog.close("releaseNotes");
    Molds.set(mold);
    regenerateMap({ ...Molds.mapSize(mold), seed: moldSeed(mold) });
  };
  if (!ask) {
    start();
    return;
  }
  Dialog.confirm({
    title: "Open mold",
    message: "The mold replaces the map on screen. Save the current map first if you want to keep it.",
    confirm: "Open mold",
    onConfirm: start
  });
}

function renderImportDialog(): void {
  if (document.getElementById("georMoldImport")) return;
  ensureEl("dialogs").insertAdjacentHTML(
    "beforeend",
    /* html */ `<div id="georMoldImport" class="dialog stable" style="display:none">
      <style>
        #georMoldImport { display: flex; flex-direction: column; gap: .5em; }
        #georMoldImport .row { display: flex; align-items: center; gap: .6em; flex-wrap: wrap; }
        #georMoldImport label { display: flex; align-items: center; gap: .3em; }
        #georMoldPreview { max-width: 100%; max-height: 52vh; cursor: crosshair; background: #223; display: block; margin: auto; image-rendering: pixelated; }
        #georMoldHint { opacity: .75; font-size: .9em; }
      </style>
      <div class="row">
        <button id="georMoldPick">Choose image…</button>
        <label>Name <input id="georMoldName" placeholder="Western Erisdar" style="width: 14em" /></label>
        <label title="Show the land and water the mold will use, or the original image"><input id="georMoldShowMask" type="checkbox" checked /> Show land/water</label>
      </div>
      <div class="row">
        <label title="Higher counts more of the image as sea">Sea sensitivity <input id="georMoldTolerance" type="range" min="0" max="100" value="${DEFAULT_MASK_SETTINGS.tolerance}" /></label>
        <label title="Land patches smaller than this become sea: removes labels and specks in the sea">Smallest island <input id="georMoldIsland" type="range" min="0" max="2000" value="${DEFAULT_MASK_SETTINGS.minIsland}" /></label>
        <label title="Water patches inside land smaller than this are filled">Smallest lake <input id="georMoldLake" type="range" min="0" max="2000" value="${DEFAULT_MASK_SETTINGS.minLake}" /></label>
        <button id="georMoldResetClicks" title="Undo every land/water click">Reset clicks</button>
      </div>
      <canvas id="georMoldPreview" width="10" height="10"></canvas>
      <div id="georMoldHint">Choose a map image whose land is surrounded by water. Click any area to switch it between land and water.</div>
      <input id="georMoldFile" type="file" accept="image/*" hidden />
    </div>`
  );

  ensureEl("georMoldPick").addEventListener("click", () => ensureEl<HTMLInputElement>("georMoldFile").click());
  ensureEl<HTMLInputElement>("georMoldFile").addEventListener("change", event => {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (file) void loadFile(file);
    (event.target as HTMLInputElement).value = "";
  });
  ensureEl<HTMLInputElement>("georMoldShowMask").addEventListener("change", event => {
    showMask = (event.target as HTMLInputElement).checked;
    draw();
  });
  const slider = (id: string, apply: (value: number) => void, full: boolean) =>
    ensureEl<HTMLInputElement>(id).addEventListener("change", event => {
      apply(+(event.target as HTMLInputElement).value);
      full ? analyse() : clean();
    });
  slider("georMoldTolerance", v => (settings.tolerance = v), true);
  slider("georMoldIsland", v => (settings.minIsland = v), false);
  slider("georMoldLake", v => (settings.minLake = v), false);
  ensureEl("georMoldResetClicks").addEventListener("click", () => {
    settings.flips = [];
    clean();
  });
  ensureEl<HTMLCanvasElement>("georMoldPreview").addEventListener("click", event => {
    if (!pixels) return;
    const canvas = event.currentTarget as HTMLCanvasElement;
    const box = canvas.getBoundingClientRect();
    const x = Math.floor(((event.clientX - box.left) / box.width) * pixels.width);
    const y = Math.floor(((event.clientY - box.top) / box.height) * pixels.height);
    settings.flips.push([x, y]);
    clean();
  });
}

async function loadFile(file: File): Promise<void> {
  const bitmap = await createImageBitmap(file);
  pixels = readImage(bitmap);
  bitmap.close();
  const name = ensureEl<HTMLInputElement>("georMoldName");
  if (!name.value) name.value = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
  settings.flips = [];
  analyse();
}

function analyse(): void {
  if (!pixels) return;
  rawLand = maskFromImage(pixels, { ...settings, flips: [] });
  clean();
}

function clean(): void {
  if (!pixels || !rawLand) return;
  land = cleanMask(rawLand, pixels.width, pixels.height, settings);
  draw();
}

function draw(): void {
  const canvas = ensureEl<HTMLCanvasElement>("georMoldPreview");
  if (!pixels) return;
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const context = canvas.getContext("2d")!;
  if (!showMask || !land) {
    context.putImageData(pixels, 0, 0);
    return;
  }
  const image = context.createImageData(pixels.width, pixels.height);
  for (let i = 0; i < land.length; i++) {
    const [r, g, b] = land[i] ? LAND : SEA;
    // keep a trace of the source so labels and borders stay recognisable
    const source = (pixels.data[i * 4] + pixels.data[i * 4 + 1] + pixels.data[i * 4 + 2]) / 765;
    const shade = 0.82 + source * 0.18;
    image.data.set([r * shade, g * shade, b * shade, 255], i * 4);
  }
  context.putImageData(image, 0, 0);
}

export function openImportMold(): void {
  renderImportDialog();
  Dialog.open("georMoldImport", {
    title: "Import mold",
    width: "min(92vw, 980px)",
    resizable: true,
    buttons: [
      {
        label: "Create mold",
        onClick: () => {
          if (!pixels || !land) return toast("Choose an image first", "warn");
          if (!land.some(v => v === 1)) return toast("The mold has no land: lower the sea sensitivity", "warn");
          const name = ensureEl<HTMLInputElement>("georMoldName").value.trim() || "Mold";
          const mold: Mold = { name, source: "image", width: pixels.width, height: pixels.height, land };
          Dialog.close("georMoldImport"); // clears the dialog's own copies
          openMold(mold);
        }
      },
      { label: "Cancel", onClick: () => Dialog.close("georMoldImport") }
    ],
    onClose: () => {
      pixels = rawLand = land = null; // the dialog keeps no map data once closed
      settings = { ...DEFAULT_MASK_SETTINGS, flips: [] };
    }
  });
}

export function openGenerateMold(): void {
  if (window.opener && !window.opener.closed) {
    window.opener.postMessage({ type: "geor-mold-request" }, "*");
    toast("Asked the Ge'or atlas for its selected nation", "info");
    return;
  }
  Dialog.message({
    title: "Generate mold",
    width: "30em",
    message: `Open the Ge'or atlas, select a nation and press <b>Generate mold</b>. The editor opens here with a mold
      of that nation's region.<br><br>A mold image saved from the atlas can also be opened with <b>Import mold</b>.`
  });
}

/** The atlas opens this file and posts a mold; tell it we are ready, and build whatever it sends */
export function listenToAtlas(): void {
  window.addEventListener("message", event => {
    if (!fromOpener(event)) return; // only the atlas window that opened this editor
    const reply = event.data as { type?: string; claims?: number; error?: string } | undefined;
    if (reply?.type === "geor-applied")
      return toast(`The atlas applied ${reply.claims} region(s) to the world map`, "success");
    if (reply?.type === "geor-apply-failed")
      return toast(`The atlas could not apply the mold: ${reply.error}`, "error");
    const sent = newAtlasMold(event);
    if (!sent) return;
    const mold = moldFromAtlas(sent);
    if (!mold) return toast("The atlas sent an unreadable mold", "error");
    void offerSavedWorld(mold, () => openMold(mold, false), true);
  });
  tellAtlasReady();
}

/** Saves in this browser of the region a mold covers, newest first. Saves made before regions were kept match by name */
export async function savesOfMold(mold: Mold): Promise<BrowserSave[]> {
  const region = georRegion(mold.world);
  const saves = await Services.BrowserSaves.list();
  return saves.filter(save => (save.region ? save.region === region : !!save.name && save.name === mold.name));
}

/**
 * A mold of a region saved here before: Generate mold builds a fresh map, so offer the save first (its economy,
 * armies and edits), a .map file, or the fresh build; with a map already open, keeping it too.
 * Without a save the mold is built at once.
 */
export async function offerSavedWorld(mold: Mold, build: () => unknown, current: boolean): Promise<void> {
  const saves = await savesOfMold(mold).catch(() => []);
  if (!saves.length) {
    await build();
    return;
  }
  const last = saves[0];
  const when = last.savedAt ? ` from ${new Date(last.savedAt).toLocaleString()}` : "";
  const name = escapeHtml(mold.name);
  let chosen = false;
  const choose = (action: () => unknown) => () => {
    chosen = true;
    void action();
  };
  const reopen = async () => {
    const blob = await Services.BrowserSaves.read(last.id);
    if (blob) await Services.Load.uploadMap(blob);
    else toast("The save could not be read", "error");
  };
  hideLoading(); // opened by the atlas, the start-up splash still covers the window
  Dialog.message({
    id: "georReopen",
    title: `${mold.name} was saved before`,
    width: "30em",
    modal: true,
    message: `This browser keeps a save of <b>${escapeHtml(last.name || mold.name)}</b>${when}, with its economy,
      armies and every edit. <b>Reopen</b> it, open a saved <b>.map file</b>, or <b>build</b> ${name} fresh from the
      atlas: a fresh build leaves the saves in Load.`,
    buttons: [
      { label: "Reopen save", onClick: choose(reopen) },
      {
        label: "Open .map file",
        onClick: () => {
          document.getElementById("mapToLoad")?.click(); // the app's map-file input closes this window and loads the file
          return false;
        }
      },
      { label: "Build fresh", onClick: choose(build) },
      ...(current ? [{ label: "Keep current map", onClick: choose(() => undefined) }] : [])
    ],
    onClose: () => {
      if (!chosen && !current) void build(); // closed at start-up without a choice: there is no map yet
    }
  });
}

/** Start-up opened by the atlas: build its mold behind the splash */
export async function buildAtlasMoldOnLoad(mold: Mold, generate: () => Promise<void>): Promise<void> {
  showLoading();
  try {
    Molds.set(mold);
    await generate();
  } finally {
    hideLoading();
  }
}
