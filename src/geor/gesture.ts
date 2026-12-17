import { Layers } from "@/renderers/layers";
import { viewport } from "@/renderers/viewport/viewport";

// On SVG-only systems keep labels live over a cheap terrain preview during navigation.
let canvas: HTMLCanvasElement | undefined;
let tile: { surface: HTMLCanvasElement; x: number; y: number; scale: number } | undefined;
const cache = new WeakMap<SVGPathElement, { d: string; path: Path2D; box: DOMRect }>();

function setup(map: Element) {
  const el = document.createElement("canvas");
  el.id = "moldPreview";
  el.style.cssText = "position:absolute;left:0;top:0;pointer-events:none";
  map.before(el);
  const style = document.createElement("style");
  style.textContent = `#map.moldMoving {background:transparent!important}
    #map.moldMoving #labels, #map.moldMoving #labels * {filter:none!important}
    #map.moldMoving #viewbox > :is(#ocean,#landmass,#biomes,#states,#coastline,#lakes,#relief,#rivers,#borders){display:none!important}`;
  document.head.append(style);
  return el;
}

export function previewTerrain() {
  if (!options.map?.geor || options.app.mode || typeof Path2D === "undefined") return;
  const map = document.getElementById("map");
  if (!map) return;
  canvas ??= setup(map);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height, x, y, scale } = viewport;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    tile = undefined;
  }
  const ratio = tile ? scale / tile.scale : 1;
  const dx = tile ? x - tile.x * ratio : 0;
  const dy = tile ? y - tile.y * ratio : 0;
  if (
    !tile ||
    ratio > 3 ||
    dx > 0 ||
    dy > 0 ||
    dx + tile.surface.width * ratio < width ||
    dy + tile.surface.height * ratio < height
  ) {
    const surface = tile?.surface ?? document.createElement("canvas");
    surface.width = Math.ceil(width * 1.6);
    surface.height = Math.ceil(height * 1.6);
    tile = { surface, x: x + width * 0.3, y: y + height * 0.3, scale };
    renderTile(tile);
  }
  const k = scale / tile.scale;
  ctx.setTransform(k, 0, 0, k, x - tile.x * k, y - tile.y * k);
  ctx.drawImage(tile.surface, 0, 0);
  canvas.hidden = false;
  map.classList.add("moldMoving");
}

function renderTile({ surface, x, y, scale }: NonNullable<typeof tile>) {
  const { width, height } = surface;
  const ctx = surface.getContext("2d");
  if (!ctx) return;
  const ocean = document.getElementById("oceanBase")?.getAttribute("fill") || "#7796bd";
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, width, height);
  ctx.setTransform(scale, 0, 0, scale, x, y);
  const paint = (selector: string, opacity: number, feature = false) => {
    ctx.globalAlpha = opacity;
    for (const el of document.querySelectorAll<SVGPathElement>(selector)) {
      const d = el.getAttribute("d");
      if (!d) continue;
      let shape = cache.get(el);
      if (!shape || shape.d !== d) {
        shape = { d, path: new Path2D(d), box: el.getBBox() };
        cache.set(el, shape);
      }
      const { box, path } = shape;
      if (
        box.right * scale + x < 0 ||
        box.left * scale + x > width ||
        box.bottom * scale + y < 0 ||
        box.top * scale + y > height
      )
        continue;
      if (feature) ctx.fillStyle = pack.features[Number(el.dataset.f)]?.land ? "#ebe7cd" : ocean;
      else ctx.fillStyle = el.getAttribute("fill") || "#e4dfc8";
      ctx.fill(path, "evenodd");
      if (!feature && selector.startsWith("#states") && Layers.isOn("borders")) {
        ctx.strokeStyle = "#393846";
        ctx.lineWidth = 1 / scale;
        ctx.stroke(path);
      }
    }
  };
  paint("#featurePaths path", 1, true);
  if (Layers.isOn("biomes")) paint('#biomes path[fill]:not([fill="none"])', Number(styles.biomes.attrs.opacity ?? 1));
  if (Layers.isOn("states"))
    paint('#statesBody path[fill]:not([fill="none"])', Number(styles.states.groups.statesBody.attrs.opacity ?? 0.4));
}

export function endPreview() {
  tile = undefined;
  if (!canvas || canvas.hidden) return;
  document.getElementById("map")?.classList.remove("moldMoving");
  canvas.hidden = true;
}
