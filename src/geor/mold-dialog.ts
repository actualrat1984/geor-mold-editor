// Ge'or: the "Import mold" and "Generate mold" windows, and the hand-off from the Ge'or atlas

import { regenerateMap } from "@/app/lifecycle";
import { Dialog } from "@/ui/dialog/dialog";
import { toast } from "@/ui/toasts";
import { ensureEl } from "@/utils/node-utils";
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
    const size = Molds.mapSize(mold);
    // Reopening a region should keep the same terrain and cell centres.
    const seed = mold.world ? `geor-${mold.world.frame.join("-")}` : undefined;
    regenerateMap({ ...size, seed });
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

type AtlasMold = { type: "geor-mold"; mold: Mold & { id?: number } };
let lastAtlasMold: number | undefined;

/** The atlas opens this file and posts a mold; tell it we are ready, and build whatever it sends */
export function listenToAtlas(): void {
  window.addEventListener("message", event => {
    if (!window.opener || event.source !== window.opener) return; // only the atlas window that opened this editor
    const reply = event.data as { type?: string; claims?: number; error?: string } | undefined;
    if (reply?.type === "geor-applied")
      return toast(`The atlas applied ${reply.claims} region(s) to the world map`, "success");
    if (reply?.type === "geor-apply-failed")
      return toast(`The atlas could not apply the mold: ${reply.error}`, "error");
    const data = event.data as AtlasMold | undefined;
    if (data?.type !== "geor-mold" || !data.mold?.land) return;
    if (data.mold.id !== undefined && data.mold.id === lastAtlasMold) return; // the same hand-off delivered twice
    lastAtlasMold = data.mold.id;
    const { name, width, height, land, kmPerPixel, latitude, world, owners, nations } = data.mold;
    const size = width * height;
    if (!(width > 0 && height > 0) || land.length !== size || (owners && owners.length !== size))
      return toast("The atlas sent an unreadable mold", "error");
    const mold: Mold = {
      name,
      source: "atlas",
      width,
      height,
      land: land instanceof Uint8Array ? land : Uint8Array.from(land),
      kmPerPixel,
      latitude
    };
    if (world) mold.world = world;
    const points = Number(data.mold.points);
    if (Number.isFinite(points) && points > 0) mold.points = points;
    if (Array.isArray(data.mold.refine)) {
      mold.refine = data.mold.refine.filter(
        (b): b is [number, number, number, number, number] =>
          Array.isArray(b) && b.length === 5 && b.every(n => Number.isFinite(n))
      );
    }
    if (owners && Array.isArray(nations)) {
      mold.owners = owners instanceof Uint16Array ? owners : Uint16Array.from(owners);
      mold.nations = nations.map(n => ({
        key: String(n.key),
        name: String(n.name).slice(0, 180),
        fill: String(n.fill)
      }));
    }
    openMold(mold, false);
  });
  if (window.opener && !window.opener.closed) window.opener.postMessage({ type: "geor-mold-ready" }, "*");
}
