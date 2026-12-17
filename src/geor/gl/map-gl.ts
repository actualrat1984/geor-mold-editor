// Ge'or: biomes, state fills and borders painted by the GPU (WebGL2) straight from the map data.
// Painting those layers as SVG paths costs seconds per zoom on a 100,000-cell mold, and grows with the cell count.
// Here the cells are triangles on the GPU with their state, province and biome in a data texture; borders come
// from comparing neighbouring pixels. Each settled view renders the visible area (with a margin) at screen
// resolution into an <image> inside the layer, so the layer keeps its place in the stack, its style opacity and
// its toggle; a gesture only scales that image. The SVG paths stay in the DOM, hidden, for editors and export.

import { color as d3color } from "d3";
import { getReliefShapes } from "@/renderers/draw-relief-icons";
import { Layers } from "@/renderers/layers";
import { viewport } from "@/renderers/viewport/viewport";
import { log } from "@/utils/logger";

export type GLLayer = "biomes" | "relief" | "states" | "borders";
const LAYERS: GLLayer[] = ["biomes", "relief", "states", "borders"];
const ICON_SIZES = [8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256]; // symbol bitmaps are made at these pixel sizes
const MAP_CLASS = "geor-gl";
const DATA_ATTR = "data-geor-gl";
const TEX_WIDTH = 2048;
const MAX_SIDE = 2560; // pixels per rendered side: three such images stay within the browser's decoded-image cache
const MARGIN = 0.3; // extra view on each side, so a pan shows map until the next render
const SETTLE_MS = 180; // after the last zoom or pan step, so a gesture is not interrupted by renders

const FILL_VS = `#version 300 es
in vec2 aPos; in float aCell;
uniform vec4 uRegion; uniform highp sampler2D uCells; uniform sampler2D uPalette; uniform int uMode;
flat out vec4 vColor;
void main(){
  vec2 p=(aPos-uRegion.xy)/(uRegion.zw-uRegion.xy);
  gl_Position=vec4(p.x*2.0-1.0,1.0-p.y*2.0,0.0,1.0);
  int id=int(aCell+0.5);
  vec4 c=texelFetch(uCells,ivec2(id%${TEX_WIDTH},id/${TEX_WIDTH}),0);
  if(uMode==2){ // ids: state+1 and province, 16 bits each
    float s=c.r+1.0, v=c.g;
    vColor=vec4(floor(s/256.0)/255.0,mod(s,256.0)/255.0,floor(v/256.0)/255.0,mod(v,256.0)/255.0);
    return;
  }
  int index=uMode==0?int(c.b+0.5):int(c.r+0.5);
  vColor=(uMode==1&&index==0)?vec4(0.0):texelFetch(uPalette,ivec2(index,0),0);
}`;
const FILL_FS = `#version 300 es
precision highp float; flat in vec4 vColor; uniform bool uRaw; out vec4 o;
void main(){
  if(uRaw){ o=vColor; return; } // ids are data: no discard, no premultiplying
  if(vColor.a==0.0) discard;
  o=vec4(vColor.rgb*vColor.a,vColor.a);
}`;
const QUAD_VS = `#version 300 es
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.0-1.0,0.0,1.0); }`;
// a pixel is on a border when a neighbour within the width has another state (or province); only the side with the
// smaller id draws, so the line is as wide as asked
const BORDER_FS = `#version 300 es
precision highp float; uniform sampler2D uIds; uniform int uStateW; uniform int uProvW;
uniform vec4 uStateColor; uniform vec4 uProvColor; out vec4 o;
float sid(vec4 v){ return floor(v.r*255.0+0.5)*256.0+floor(v.g*255.0+0.5); }
float pid(vec4 v){ return floor(v.b*255.0+0.5)*256.0+floor(v.a*255.0+0.5); }
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy); ivec2 size=textureSize(uIds,0);
  vec4 c=texelFetch(uIds,p,0); float s=sid(c); if(s==0.0) discard;
  float pv=pid(c); bool province=false;
  for(int dy=-4;dy<=4;dy++) for(int dx=-4;dx<=4;dx++){
    int d=max(abs(dx),abs(dy)); if(d==0||d>max(uStateW,uProvW)) continue;
    ivec2 q=clamp(p+ivec2(dx,dy),ivec2(0),size-1); vec4 n=texelFetch(uIds,q,0); float ns=sid(n);
    if(ns==0.0) continue;
    if(ns>s&&d<=uStateW){ o=vec4(uStateColor.rgb*uStateColor.a,uStateColor.a); return; }
    if(ns==s&&uProvW>0&&d<=uProvW&&pid(n)>pv) province=true;
  }
  if(province){ o=vec4(uProvColor.rgb*uProvColor.a,uProvColor.a); return; }
  discard;
}`;

type Region = { x0: number; y0: number; x1: number; y1: number; width: number; height: number };

function rgba(value: string | null | undefined, alpha = 1): [number, number, number, number] {
  const parsed = value ? d3color(value)?.rgb() : null;
  return parsed ? [parsed.r / 255, parsed.g / 255, parsed.b / 255, alpha] : [0.4, 0.4, 0.45, alpha];
}

class MapGL {
  private canvas: OffscreenCanvas | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private fill: WebGLProgram | null = null;
  private border: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private buffer: WebGLBuffer | null = null;
  private vertexCount = 0;
  private cellTex: WebGLTexture | null = null;
  private stateTex: WebGLTexture | null = null;
  private biomeTex: WebGLTexture | null = null;
  private idTex: WebGLTexture | null = null;
  private idFbo: WebGLFramebuffer | null = null;
  private geometryOf: unknown = null; // the pack.cells.v the geometry was built from
  private dataDirty = true;
  private timer = 0;
  private generation = 0;
  private reliefCanvas: OffscreenCanvas | null = null;
  private symbols = new Map<string, Promise<ImageBitmap | null>>();
  private symbolPaint = "";
  failed = false;
  stats = { renders: 0, requests: 0, drawn: 0 }; // read by tests and the console (globalThis.georMapGL)

  get active(): boolean {
    return !!this.gl && !this.failed;
  }

  /** Start once; false when the browser has no WebGL2 (the SVG layers then paint as before) */
  init(): boolean {
    if (this.gl || this.failed) return !this.failed;
    try {
      if (localStorage.getItem("geor-gl") === "off" || typeof OffscreenCanvas === "undefined") throw new Error("off");
      this.canvas = new OffscreenCanvas(16, 16);
      const gl = this.canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false });
      if (!gl) throw new Error("WebGL2 unavailable");
      this.gl = gl;
      this.fill = this.program(FILL_VS, FILL_FS);
      this.border = this.program(QUAD_VS, BORDER_FS);
      this.cellTex = gl.createTexture();
      this.stateTex = gl.createTexture();
      this.biomeTex = gl.createTexture();
      this.idTex = gl.createTexture();
      this.idFbo = gl.createFramebuffer();
      const style = document.head.appendChild(document.createElement("style"));
      style.textContent = `svg#map.${MAP_CLASS} #biomes > path, svg#map.${MAP_CLASS} #statesBody > path,
        svg#map.${MAP_CLASS} #stateBorders > path, svg#map.${MAP_CLASS} #provinceBorders > path { display: none; }
        svg#map.${MAP_CLASS} #relief > use { display: none; }`;
      document.getElementById("map")?.classList.add(MAP_CLASS);
      return true;
    } catch (error) {
      if ((error as Error).message !== "off") log.warn("GPU map layers unavailable, painting SVG", error);
      this.failed = true;
      this.gl = null;
      document.getElementById("map")?.classList.remove(MAP_CLASS);
      return false;
    }
  }

  private program(vs: string, fs: string): WebGLProgram {
    const gl = this.gl!;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
      return shader;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
    return program;
  }

  /** A layer's SVG was redrawn: its data may have changed */
  drawn(): void {
    this.stats.drawn++;
    this.dataDirty = true;
    this.request(0);
  }

  /** Render the current view once the camera settles */
  request(delay = SETTLE_MS): void {
    this.stats.requests++;
    if (!this.init()) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.render(), delay);
  }

  private buildGeometry(): void {
    const gl = this.gl!;
    const { cells, vertices } = pack;
    let floats = 0;
    for (const i of cells.i) if (cells.h[i] >= 20) floats += Math.max(0, cells.v[i].length - 2) * 9;
    const data = new Float32Array(floats);
    let at = 0;
    for (const i of cells.i) {
      if (cells.h[i] < 20) continue;
      const ring = cells.v[i];
      const [ax, ay] = vertices.p[ring[0]];
      for (let k = 1; k < ring.length - 1; k++) {
        const [bx, by] = vertices.p[ring[k]];
        const [cx, cy] = vertices.p[ring[k + 1]];
        data.set([ax, ay, i, bx, by, i, cx, cy, i], at);
        at += 9;
      }
    }
    this.vertexCount = at / 3;
    this.vao ??= gl.createVertexArray();
    this.buffer ??= gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const program = this.fill!;
    const pos = gl.getAttribLocation(program, "aPos");
    const cell = gl.getAttribLocation(program, "aCell");
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(cell);
    gl.vertexAttribPointer(cell, 1, gl.FLOAT, false, 12, 8);
    gl.bindVertexArray(null);
    this.geometryOf = cells.v;
  }

  private texture(
    tex: WebGLTexture,
    internal: number,
    format: number,
    type: number,
    w: number,
    h: number,
    data: ArrayBufferView
  ): void {
    const gl = this.gl!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
  }

  private uploadData(): void {
    const gl = this.gl!;
    const { cells, states, biomes } = pack;
    const n = cells.i.length;
    const rows = Math.max(1, Math.ceil(n / TEX_WIDTH));
    const data = new Float32Array(TEX_WIDTH * rows * 4);
    for (let i = 0; i < n; i++) {
      data[i * 4] = cells.state?.[i] ?? 0;
      data[i * 4 + 1] = cells.province?.[i] ?? 0;
      data[i * 4 + 2] = cells.biome?.[i] ?? 0;
      data[i * 4 + 3] = cells.h[i] >= 20 ? 1 : 0;
    }
    this.texture(this.cellTex!, gl.RGBA32F, gl.RGBA, gl.FLOAT, TEX_WIDTH, rows, data);
    const palette = (list: { color?: string; removed?: boolean }[]) => {
      const bytes = new Uint8Array(Math.max(1, list.length) * 4);
      list.forEach((item, i) => {
        const [r, g, b] = rgba(item?.removed ? null : item?.color);
        bytes.set([r * 255, g * 255, b * 255, item && !item.removed ? 255 : 0], i * 4);
      });
      return bytes;
    };
    const stateBytes = palette(states as { color?: string; removed?: boolean }[]);
    this.texture(this.stateTex!, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, stateBytes.length / 4, 1, stateBytes);
    const biomeBytes = palette(biomes as { color?: string }[]);
    this.texture(this.biomeTex!, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, biomeBytes.length / 4, 1, biomeBytes);
    this.dataDirty = false;
  }

  /** The visible map with a margin, clamped to the map, at screen resolution (capped) */
  private region(): Region | null {
    const { width: mapW, height: mapH } = options.map.graph;
    const k = viewport.scale || 1;
    const vx0 = -viewport.x / k;
    const vy0 = -viewport.y / k;
    const vw = (viewport.width || window.innerWidth) / k;
    const vh = (viewport.height || window.innerHeight) / k;
    const x0 = Math.max(0, vx0 - vw * MARGIN);
    const y0 = Math.max(0, vy0 - vh * MARGIN);
    const x1 = Math.min(mapW, vx0 + vw * (1 + MARGIN));
    const y1 = Math.min(mapH, vy0 + vh * (1 + MARGIN));
    if (x1 <= x0 || y1 <= y0) return null;
    let perUnit = k * Math.min(1.5, window.devicePixelRatio || 1);
    perUnit = Math.min(perUnit, MAX_SIDE / (x1 - x0), MAX_SIDE / (y1 - y0));
    return {
      x0,
      y0,
      x1,
      y1,
      width: Math.max(1, Math.round((x1 - x0) * perUnit)),
      height: Math.max(1, Math.round((y1 - y0) * perUnit))
    };
  }

  private async render(): Promise<void> {
    if (!this.active || !pack?.cells?.i?.length) return;
    const gl = this.gl!;
    const generation = ++this.generation;
    this.stats.renders++;
    try {
      if (this.geometryOf !== pack.cells.v) {
        this.buildGeometry();
        this.dataDirty = true;
      }
      if (this.dataDirty) this.uploadData();
      const region = this.region();
      if (!region) return;
      const canvas = this.canvas!;
      canvas.width = region.width;
      canvas.height = region.height;
      for (const layer of LAYERS) {
        if (!Layers.isOn(layer)) continue;
        let blob: Blob | null;
        if (layer === "relief") blob = await this.drawRelief(region);
        else {
          this.draw(layer, region);
          blob = await canvas.convertToBlob({ type: "image/png" });
        }
        if (!blob) continue;
        if (generation !== this.generation) return; // a newer view replaced this one
        this.place(layer, region, URL.createObjectURL(blob));
        if (generation !== this.generation) return;
        gl.viewport(0, 0, region.width, region.height); // the canvas keeps its size between layers
      }
    } catch (error) {
      log.error("GPU map layers failed, painting SVG", error);
      this.failed = true;
      document.getElementById("map")?.classList.remove(MAP_CLASS);
      for (const element of document.querySelectorAll(`[${DATA_ATTR}]`)) element.remove();
    }
  }

  private draw(layer: GLLayer, region: Region): void {
    const gl = this.gl!;
    const fill = this.fill!;
    gl.viewport(0, 0, region.width, region.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    const drawCells = (mode: number) => {
      gl.useProgram(fill);
      gl.uniform4f(gl.getUniformLocation(fill, "uRegion"), region.x0, region.y0, region.x1, region.y1);
      gl.uniform1i(gl.getUniformLocation(fill, "uMode"), mode);
      gl.uniform1i(gl.getUniformLocation(fill, "uRaw"), mode === 2 ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.cellTex);
      gl.uniform1i(gl.getUniformLocation(fill, "uCells"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, mode === 0 ? this.biomeTex : this.stateTex);
      gl.uniform1i(gl.getUniformLocation(fill, "uPalette"), 1);
      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount);
      gl.bindVertexArray(null);
    };

    if (layer !== "borders") {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      drawCells(layer === "biomes" ? 0 : 1);
      return;
    }

    // ids into a texture, then the border lines from it
    gl.bindTexture(gl.TEXTURE_2D, this.idTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, region.width, region.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.idFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.idTex, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    drawCells(2);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const border = this.border!;
    gl.useProgram(border);
    const groups = styles.borders?.groups ?? {};
    const width = (value: unknown) => Math.max(0, Math.min(4, Math.round(Number(value) || 0)));
    const stateAttrs = groups.stateBorders?.attrs ?? {};
    const provinceAttrs = groups.provinceBorders?.attrs ?? {};
    const showProvinces = Layers.isOn("borders") && Number(provinceAttrs["stroke-width"]) > 0;
    gl.uniform1i(gl.getUniformLocation(border, "uStateW"), Math.max(1, width(stateAttrs["stroke-width"])));
    gl.uniform1i(gl.getUniformLocation(border, "uProvW"), showProvinces ? 1 : 0);
    gl.uniform4f(
      gl.getUniformLocation(border, "uStateColor"),
      ...rgba(stateAttrs.stroke, Number(stateAttrs.opacity ?? 1))
    );
    gl.uniform4f(
      gl.getUniformLocation(border, "uProvColor"),
      ...rgba(provinceAttrs.stroke, Number(provinceAttrs.opacity ?? 1) * 0.6)
    );
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.idTex);
    gl.uniform1i(gl.getUniformLocation(border, "uIds"), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** A symbol as a bitmap at a pixel size, coloured as the relief layer colours its icons */
  private symbol(href: string, size: number, paint: string): Promise<ImageBitmap | null> {
    const key = `${href}@${size}`;
    let made = this.symbols.get(key);
    if (made) return made;
    made = (async () => {
      const symbol = href.startsWith("#") ? document.getElementById(href.slice(1)) : null;
      if (!symbol) return null;
      const viewBox = symbol.getAttribute("viewBox") ?? `0 0 ${size} ${size}`;
      const own = [...symbol.attributes]
        .filter(attr => attr.name !== "id" && attr.name !== "viewBox")
        .map(attr => `${attr.name}="${attr.value.replace(/"/g, "&quot;")}"`)
        .join(" ");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${viewBox}" ${paint}><g ${own}>${symbol.innerHTML}</g></svg>`;
      const image = new Image();
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      try {
        await image.decode();
        return await createImageBitmap(image);
      } catch {
        return null;
      }
    })();
    this.symbols.set(key, made);
    return made;
  }

  /** The relief icons in the region stamped onto one bitmap, in their drawing order */
  private async drawRelief(region: Region): Promise<Blob | null> {
    const shapes = getReliefShapes();
    if (!shapes.length) return null;
    const layer = document.getElementById("relief");
    const paint = ["stroke", "fill", "stroke-width"]
      .map(name => [name, layer?.getAttribute(name)])
      .filter(([, value]) => value)
      .map(([name, value]) => `${name}="${value}"`)
      .join(" ");
    if (paint !== this.symbolPaint) {
      this.symbols.clear();
      this.symbolPaint = paint;
    }
    const perUnit = region.width / (region.x1 - region.x0);
    const visible = shapes.filter(
      s => s.x1 >= region.x0 && s.x0 <= region.x1 && s.y1 >= region.y0 && s.y0 <= region.y1
    );
    const sizeOf = (px: number) => ICON_SIZES.find(size => size >= px) ?? ICON_SIZES[ICON_SIZES.length - 1];
    const bitmaps = new Map<string, ImageBitmap | null>();
    await Promise.all(
      [...new Set(visible.map(s => `${s.href}@${sizeOf(s.size * perUnit)}`))].map(async key => {
        const at = key.lastIndexOf("@");
        bitmaps.set(key, await this.symbol(key.slice(0, at), Number(key.slice(at + 1)), paint));
      })
    );
    const canvas = (this.reliefCanvas ??= new OffscreenCanvas(1, 1));
    canvas.width = region.width;
    canvas.height = region.height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of visible) {
      const px = s.size * perUnit;
      const bitmap = bitmaps.get(`${s.href}@${sizeOf(px)}`);
      if (bitmap) context.drawImage(bitmap, (s.x - region.x0) * perUnit, (s.y - region.y0) * perUnit, px, px);
    }
    return canvas.convertToBlob({ type: "image/png" });
  }

  /** Swap the layer's image once the new one has loaded, so nothing flickers */
  private place(layer: GLLayer, region: Region, url: string): void {
    const parent = layer === "states" ? document.getElementById("statesBody") : document.getElementById(layer);
    if (!parent) {
      URL.revokeObjectURL(url);
      return;
    }
    const image = document.createElementNS("http://www.w3.org/2000/svg", "image");
    image.setAttribute(DATA_ATTR, layer);
    image.setAttribute("x", String(region.x0));
    image.setAttribute("y", String(region.y0));
    image.setAttribute("width", String(region.x1 - region.x0));
    image.setAttribute("height", String(region.y1 - region.y0));
    image.setAttribute("preserveAspectRatio", "none");
    image.setAttribute("pointer-events", "none");
    image.addEventListener(
      "load",
      () => {
        for (const old of parent.querySelectorAll(`:scope > image[${DATA_ATTR}]`)) {
          if (old === image) continue;
          URL.revokeObjectURL(old.getAttribute("href") ?? "");
          old.remove();
        }
      },
      { once: true }
    );
    image.setAttribute("href", url);
    parent.appendChild(image);
  }

  /** An export copy paints the SVG paths again, without the GPU images */
  prepareExport(clone: Element): void {
    clone.classList.remove(MAP_CLASS);
    for (const element of clone.querySelectorAll(`[${DATA_ATTR}]`)) element.remove();
  }
}

export const MapGLLayers = new MapGL();
(globalThis as Record<string, unknown>).georMapGL = MapGLLayers;
