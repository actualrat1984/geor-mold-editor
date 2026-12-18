// Ge'or "Add detail": drag a box and the land inside gets finer cells, so counties and small nations fit anywhere.
// The cells are rebuilt on the same grid and the map's data carries over (MapRestoration.regraph).

import { pointer, quadtree } from "d3";
import { MapRestoration } from "@/model/map-restoration";
import { Layers } from "@/renderers/layers";
import { undraw } from "@/renderers/undraw";
import { viewport } from "@/renderers/viewport/viewport";
import { Dialog } from "@/ui/dialog/dialog";
import { toast } from "@/ui/toasts";
import { log } from "@/utils/logger";
import { ensureEl } from "@/utils/node-utils";
import { boxSideAt, type DetailBox } from "./detail";

export { boxSideAt, type DetailBox };

const MAX_SIDE = 160;
// measured on the planet (GTX 1050 Ti): 8.3M cells took 0.55 GB of V8 heap, 1.9 GB of typed arrays and 3.6 of 4 GB VRAM
const MAX_CELLS = 8_500_000;
const TARGETS_KM = [16, 8, 4, 2, 1, 0.5, 0.25];

let overlay: HTMLDivElement | null = null;

/** Land grid cells per side each cell inside the box is split into, now */
function currentSide(x: number, y: number): number {
  const base = options.map.graph.landSubdivision ?? 1;
  let side = base;
  for (const box of options.map.graph.refine ?? []) {
    const n = boxSideAt(x, y, box, grid.spacing, base);
    if (n > side) side = n;
  }
  return side;
}

/** Packed cells the box adds at `side` */
export function estimateAdded(box: [number, number, number, number], side: number): number {
  const [l, t, r, b] = box;
  const base = options.map.graph.landSubdivision ?? 1;
  const candidate: DetailBox = [l, t, r, b, side];
  let added = 0;
  for (const i of grid.cells.i) {
    const [x, y] = grid.points[i];
    if (x < l || x > r || y < t || y > b || grid.cells.h[i] < 20) continue;
    const now = currentSide(x, y);
    const next = boxSideAt(x, y, candidate, grid.spacing, base);
    if (next > now) added += next * next - now * now;
  }
  return added;
}

/** A new cell is unchanged since the mold opened when the old cell under it was, else it keeps that cell's origin */
export function remapOrigin(
  old: { xy: Float64Array; h: ArrayLike<number>; state: ArrayLike<number> },
  origin: number[]
) {
  const land: number[] = [];
  for (let i = 0; i < old.h.length; i++) if (old.h[i] >= 20) land.push(i);
  const tree = quadtree<number>()
    .x(i => old.xy[2 * i])
    .y(i => old.xy[2 * i + 1])
    .addAll(land);
  const { cells } = pack;
  return Array.from(cells.i, c => {
    if (cells.h[c] < 20) return cells.state[c];
    const src = tree.find(cells.xy[2 * c], cells.xy[2 * c + 1]);
    return src === undefined || old.state[src] === origin[src] ? cells.state[c] : origin[src];
  });
}

export function addDetail(box: [number, number, number, number], side: number): void {
  const started = performance.now();
  const before = pack.cells.i.length;
  const geor = options.map.geor;
  const old = geor ? { xy: pack.cells.xy, h: pack.cells.h, state: pack.cells.state } : null;
  try {
    undraw();
    MapRestoration.regraph(() => {
      options.map.graph.refine = [...(options.map.graph.refine ?? []), [...box, side]];
    });
    if (old && options.map.geor) options.map.geor.origin = remapOrigin(old, options.map.geor.origin);
  } catch (error) {
    log.error(error);
    Layers.drawAll();
    toast(`Could not add detail: ${(error as Error).message}. The map is unchanged`, "error");
    return;
  }
  Layers.drawAll();
  const added = pack.cells.i.length - before;
  const secs = ((performance.now() - started) / 1000).toFixed(1);
  toast(`Added ${added.toLocaleString()} cells in ${secs} s`, "success");
}

/** Boxes before this index came with the mold (the planet's pre-refined regions) and are not undone */
const addedFrom = () => options.map.graph.refineFixed ?? 0;
const canUndo = () => (options.map.graph.refine?.length ?? 0) > addedFrom();

export function undoLastDetail(): void {
  const refine = options.map.graph.refine;
  if (!refine || refine.length <= addedFrom()) return;
  const started = performance.now();
  const geor = options.map.geor;
  const old = geor ? { xy: pack.cells.xy, h: pack.cells.h, state: pack.cells.state } : null;
  try {
    undraw();
    MapRestoration.regraph(() => {
      const next = refine.slice(0, -1);
      if (next.length) options.map.graph.refine = next;
      else delete options.map.graph.refine;
    });
    if (old && options.map.geor) options.map.geor.origin = remapOrigin(old, options.map.geor.origin);
  } catch (error) {
    log.error(error);
    Layers.drawAll();
    toast(`Could not undo detail: ${(error as Error).message}. The map is unchanged`, "error");
    return;
  }
  Layers.drawAll();
  const secs = ((performance.now() - started) / 1000).toFixed(1);
  toast(`Removed last detail box in ${secs} s`, "success");
}

function askSize(box: [number, number, number, number]): void {
  const { unit, scale } = options.map.units.distance;
  const spacing = grid.spacing * scale;
  const choices = new Map<number, number>(); // side -> cells added
  for (const km of TARGETS_KM) {
    const side = Math.min(MAX_SIDE, Math.max(2, Math.ceil(spacing / km)));
    if (!choices.has(side)) choices.set(side, estimateAdded(box, side));
  }
  const usable = [...choices].filter(([, added]) => added > 0);
  if (!usable.length && !canUndo()) {
    toast("No land in the box, or it is already at the finest detail", "info");
    return;
  }
  const total = pack.cells.i.length;
  const form = document.createElement("div");
  form.innerHTML = usable.length
    ? /* html */ `<p style="margin-top:0">Land in the box gets finer cells. Nations, rivers and your edits are kept.</p>
    <label>Cell size <select id="georDetailSide">${usable
      .map(([side, added], k) => {
        const cellKm = spacing / side;
        const sizeLabel =
          cellKm < 1 && unit === "km"
            ? `${Math.round(cellKm * 1000)} m`
            : `${cellKm < 1 ? cellKm.toFixed(2) : Math.round(cellKm)} ${unit}`;
        return `<option value="${side}" ${k === Math.min(1, usable.length - 1) ? "selected" : ""} ${total + added > MAX_CELLS ? "disabled" : ""}>about ${sizeLabel} (+${added.toLocaleString()} cells)</option>`;
      })
      .join("")}</select></label>
    <p style="opacity:.75;font-size:.9em">The map has ${total.toLocaleString()} cells. Save it first if you may want it back as it is.</p>`
    : /* html */ `<p style="margin-top:0">This area is already at the finest detail (${total.toLocaleString()} cells total).</p>`;
  Dialog.message({
    id: "georDetail",
    title: "Add detail",
    width: "26em",
    message: form,
    buttons: [
      ...(usable.length
        ? [
            {
              label: "Add detail",
              onClick: () => {
                const side = Number(ensureEl<HTMLSelectElement>("georDetailSide").value);
                toast("Adding detail…", "info");
                setTimeout(() => addDetail(box, side), 30); // let the toast paint
              }
            }
          ]
        : []),
      ...(canUndo()
        ? [
            {
              label: "Undo last detail",
              onClick: () => {
                toast("Removing last detail…", "info");
                setTimeout(undoLastDetail, 30);
              }
            }
          ]
        : []),
      { label: "Cancel" }
    ]
  });
}

function stop(): void {
  overlay?.remove();
  overlay = null;
  window.removeEventListener("keydown", onKey, true);
}

function onKey(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  event.stopPropagation();
  stop();
}

/** Let the user drag the box. The wheel still zooms the map under it */
export function startDetailTool(): void {
  if (overlay) {
    stop();
    return;
  }
  const map = ensureEl("map");
  const viewbox = ensureEl("viewbox") as unknown as SVGGElement;
  const area = map.getBoundingClientRect();
  overlay = document.createElement("div");
  overlay.id = "georDetailOverlay";
  overlay.style.cssText = `position:fixed;left:${area.left}px;top:${area.top}px;width:${area.width}px;height:${area.height}px;cursor:crosshair;z-index:5`;
  const rect = document.createElement("div");
  rect.style.cssText =
    "position:absolute;border:2px dashed #fff;background:#fff3;box-shadow:0 0 0 1px #0008;display:none";
  overlay.append(rect);
  if (viewport.scale >= 4) {
    const viewBtn = document.createElement("button");
    viewBtn.id = "georDetailView";
    viewBtn.textContent = "Refine current view";
    viewBtn.style.cssText =
      "position:absolute;top:12px;left:50%;transform:translateX(-50%);padding:6px 14px;border-radius:4px;border:1px solid #fff8;background:rgba(20,26,30,.88);color:#fff;cursor:pointer;z-index:2;font:13px/1.3 sans-serif";
    viewBtn.addEventListener("pointerdown", e => e.stopPropagation());
    viewBtn.addEventListener("click", e => {
      e.stopPropagation();
      const { width, height } = options.map.graph;
      const pad = grid.spacing * 0.75;
      const box: [number, number, number, number] = [
        Math.max(0, -viewport.x / viewport.scale - pad),
        Math.max(0, -viewport.y / viewport.scale - pad),
        Math.min(width, (viewport.width - viewport.x) / viewport.scale + pad),
        Math.min(height, (viewport.height - viewport.y) / viewport.scale + pad)
      ];
      stop();
      askSize(box);
    });
    overlay.append(viewBtn);
  }
  document.body.append(overlay);
  window.addEventListener("keydown", onKey, true);
  toast("Drag a box over the land that needs finer cells. Esc cancels", "info");

  let start: { x: number; y: number; map: [number, number] } | null = null;
  overlay.addEventListener("wheel", event => {
    event.preventDefault();
    map.dispatchEvent(new WheelEvent("wheel", event));
  });
  overlay.addEventListener("pointerdown", event => {
    overlay!.setPointerCapture(event.pointerId);
    start = { x: event.clientX, y: event.clientY, map: pointer(event, viewbox) };
  });
  overlay.addEventListener("pointermove", event => {
    if (!start) return;
    const [x0, x1] = [start.x, event.clientX].sort((a, b) => a - b);
    const [y0, y1] = [start.y, event.clientY].sort((a, b) => a - b);
    Object.assign(rect.style, {
      display: "block",
      left: `${x0 - area.left}px`,
      top: `${y0 - area.top}px`,
      width: `${x1 - x0}px`,
      height: `${y1 - y0}px`
    });
  });
  overlay.addEventListener("pointerup", event => {
    if (!start) return;
    const end = pointer(event, viewbox);
    const small = Math.abs(event.clientX - start.x) < 8 || Math.abs(event.clientY - start.y) < 8;
    const { width, height } = options.map.graph;
    const box: [number, number, number, number] = [
      Math.max(0, Math.min(start.map[0], end[0])),
      Math.max(0, Math.min(start.map[1], end[1])),
      Math.min(width, Math.max(start.map[0], end[0])),
      Math.min(height, Math.max(start.map[1], end[1]))
    ];
    stop();
    if (small) toast("Drag a larger box", "info");
    else askSize(box);
  });
}
