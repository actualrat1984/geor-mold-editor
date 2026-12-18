// Ge'or: the map's ground drawn by the GPU every camera frame, straight from the map data, under the SVG.
// The browser repainting big SVG layers on every frame of a gesture was the lag, and grew with the cell count. Here
// ocean (with depth shading), land, biomes, relief icons, state fills and state/province borders are one WebGL2
// canvas below the SVG map: cells are triangles reading state, province, biome and height from a data texture,
// borders come from comparing neighbouring pixels (crisp, one width at any zoom), relief is one instanced draw from
// a texture of its symbols. Its cost depends on pixels, not on cells. Those SVG layers stay in the DOM but hidden,
// for the editors; exports show them again. Rivers, lakes, coastlines, names and icons stay SVG on top.

import { color as d3color } from "d3";
import { listOf } from "@/model/graph/mesh";
import { Rivers } from "@/model/physical/river-generator";
import { getReliefShapes } from "@/renderers/draw-relief-icons";
import { getRiversRevision } from "@/renderers/draw-rivers";
import { Layers } from "@/renderers/layers";
import { viewport } from "@/renderers/viewport/viewport";
import { log } from "@/utils/logger";
import { groupCells, groupInstances, visibleRanges, type Zone } from "./zones";

const MAP_CLASS = "geor-gl";
// With the SVG ocean, land and states hidden, nothing inside #viewbox would lie under the pointer, so the map's
// click, right-click and editing handlers (add a state, assign cells...) would never fire: this rect takes their place
const HIT_ID = "georHit";
const TEX_WIDTH = 2048;
const ATLAS_CELL = 128; // px per relief symbol in the atlas
const ATLAS_COLUMNS = 16;
const HIDDEN = [
  "#ocean",
  "#landmass",
  "#lakes",
  "#biomes",
  "#rivers",
  "#relief",
  "#statesBody",
  "#borders",
  "#coastline"
];

const CELL_VS = `#version 300 es
in vec2 aPos; in float aCell;
uniform vec4 uView; // scale, originX, originY, unused (origin in float64 map units limits deep-zoom float32 jitter)
uniform vec2 uSize; // css px
uniform highp sampler2D uCells; uniform sampler2D uPalette; uniform sampler2D uBiomes; uniform sampler2D uStates;
uniform int uMode; uniform float uBiomesAlpha; uniform float uStatesAlpha;
uniform vec3 uOcean; uniform vec3 uShallow; uniform vec3 uLand; uniform vec3 uLake; uniform bool uShowLakes;
flat out vec4 vColor;
out vec2 vMapPosition;
uniform bool uMold;
void main(){
  vec2 s=((aPos-uView.yz)*uView.x)/uSize;
  gl_Position=vec4(s.x*2.0-1.0,1.0-s.y*2.0,0.0,1.0);
  int id=int(aCell+0.5);
  vec4 c=texelFetch(uCells,ivec2(id%${TEX_WIDTH},id/${TEX_WIDTH}),0); // state (or lake flag when water), province, biome, height
  bool land=c.a>=20.0;
  vMapPosition=aPos;
  // Negative alpha selects the continuous ocean depth field in the fragment pass.
  vec4 waterColor=(uShowLakes&&c.r>0.5)?vec4(uLake,1.0):uMold?vec4(0.,0.,0.,-1.):vec4(mix(uOcean,uShallow,pow(clamp(c.a/19.0,0.0,1.0),3.0)*0.55),1.0);
  if(uMode==0){ // ground: ocean by depth (or lake), land plain
    vColor=land?vec4(uLand,1.0):waterColor;
  } else if(uMode==3){ // ids for borders & coastlines: state+1 and province, 16 bits each; water is 0
    float s=land?c.r+1.0:0.0, v=c.g;
    vColor=vec4(floor(s/256.0)/255.0,mod(s,256.0)/255.0,floor(v/256.0)/255.0,mod(v,256.0)/255.0);
  } else if(uMode>=4){ // Ge'or: fused ground + biomes (+ states when uMode==5) in one vertex pass
    if(!land){
      vColor=waterColor;
      return;
    }
    vec3 col=uLand;
    if(uBiomesAlpha>0.0){
      int bi=int(c.b+0.5);
      if(bi>0){
        vec4 b=texelFetch(uBiomes,ivec2(bi,0),0);
        float ba=b.a*uBiomesAlpha;
        col=b.rgb*ba+col*(1.0-ba);
      }
    }
    if(uMode==5&&uStatesAlpha>0.0){
      int si=int(c.r+0.5);
      if(si>0){
        vec4 st=texelFetch(uStates,ivec2(si,0),0);
        float sa=st.a*uStatesAlpha;
        col=st.rgb*sa+col*(1.0-sa);
      }
    }
    vColor=vec4(col,1.0);
  } else {
    int index=uMode==1?int(c.b+0.5):int(c.r+0.5);
    vColor=(!land||index==0)?vec4(0.0):texelFetch(uPalette,ivec2(index,0),0);
  }
}`;
const CELL_FS = `#version 300 es
precision highp float; flat in vec4 vColor;
in vec2 vMapPosition; uniform vec2 uMapSize;
uniform highp sampler2D uDepth; uniform vec3 uOcean; uniform vec3 uShallow;
uniform bool uRaw; uniform float uAlpha; out vec4 o;
void main(){
  if(uRaw){ o=vColor; return; }
  if(vColor.a<0.0){
    float depth=texture(uDepth,vMapPosition/uMapSize).r;
    o=vec4(mix(uOcean,uShallow,depth*depth*0.4),1.0);
    return;
  }
  if(vColor.a==0.0) discard;
  float a=vColor.a*uAlpha; o=vec4(vColor.rgb*a,a);
}`;
const QUAD_VS = `#version 300 es
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.0-1.0,0.0,1.0); }`;
// a pixel is on a border or coastline when a neighbour within the width has another state/province or water
const BORDER_FS = `#version 300 es
precision highp float; uniform sampler2D uIds; uniform int uStateW; uniform int uProvW; uniform int uCoastW;
uniform vec4 uStateColor; uniform vec4 uProvColor; uniform vec4 uCoastColor; out vec4 o;
float sid(vec4 v){ return floor(v.r*255.0+0.5)*256.0+floor(v.g*255.0+0.5); }
float pid(vec4 v){ return floor(v.b*255.0+0.5)*256.0+floor(v.a*255.0+0.5); }
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy); ivec2 size=textureSize(uIds,0);
  vec4 c=texelFetch(uIds,p,0); float s=sid(c); if(s==0.0) discard;
  float pv=pid(c); bool province=false; bool coast=false; int reach=max(max(uStateW,uProvW),uCoastW);
  if(reach==0) discard;
  for(int dy=-4;dy<=4;dy++) for(int dx=-4;dx<=4;dx++){
    int d=max(abs(dx),abs(dy)); if(d==0||d>reach) continue;
    vec4 n=texelFetch(uIds,clamp(p+ivec2(dx,dy),ivec2(0),size-1),0); float ns=sid(n);
    if(ns==0.0){ if(uCoastW>0&&d<=uCoastW) coast=true; continue; }
    if(uStateW>0&&ns>s&&d<=uStateW){ o=vec4(uStateColor.rgb*uStateColor.a,uStateColor.a); return; }
    if(ns==s&&uProvW>0&&d<=uProvW&&pid(n)>pv) province=true;
  }
  if(province){ o=vec4(uProvColor.rgb*uProvColor.a,uProvColor.a); return; }
  if(coast){ o=vec4(uCoastColor.rgb*uCoastColor.a,uCoastColor.a); return; }
  discard;
}`;
const RIVER_VS = `#version 300 es
in vec2 aPos;
uniform vec4 uView; uniform vec2 uSize;
void main(){
  vec2 s=((aPos-uView.yz)*uView.x)/uSize;
  gl_Position=vec4(s.x*2.0-1.0,1.0-s.y*2.0,0.0,1.0);
}`;
const RIVER_FS = `#version 300 es
precision highp float; uniform vec4 uColor; out vec4 o;
void main(){ o=vec4(uColor.rgb*uColor.a,uColor.a); }`;
const RELIEF_VS = `#version 300 es
in vec2 aCorner; in vec4 aIcon; // x, y, size (map units), atlas slot
uniform vec4 uView; uniform vec2 uSize; uniform float uColumns; uniform float uSlots;
out vec2 vUv;
void main(){
  vec2 m=aIcon.xy+aCorner*aIcon.z;
  vec2 s=((m-uView.yz)*uView.x)/uSize;
  gl_Position=vec4(s.x*2.0-1.0,1.0-s.y*2.0,0.0,1.0);
  float col=mod(aIcon.w,uColumns), row=floor(aIcon.w/uColumns);
  vUv=(vec2(col,row)+aCorner)/vec2(uColumns,ceil(uSlots/uColumns));
}`;
const RELIEF_FS = `#version 300 es
precision highp float; in vec2 vUv; uniform sampler2D uAtlas; uniform float uAlpha; out vec4 o;
void main(){ vec4 c=texture(uAtlas,vUv); if(c.a<0.01) discard; o=c*uAlpha; }`;

function rgb(value: string | null | undefined, fallback: [number, number, number]): [number, number, number] {
  const parsed = value ? d3color(value)?.rgb() : null;
  return parsed ? [parsed.r / 255, parsed.g / 255, parsed.b / 255] : fallback;
}
const opacity = (value: unknown, fallback = 1) => {
  const n = Number(value);
  return value === null || value === undefined || !Number.isFinite(n) ? fallback : n;
};

type TextureKey = "depth" | "cells" | "states" | "biomes" | "ids" | "atlas";

interface CachedStyle {
  oceanBase: [number, number, number];
  land: [number, number, number];
  lake: [number, number, number];
  biomesAlpha: number;
  reliefAlpha: number;
  statesAlpha: number;
  stateW: number;
  provW: number;
  coastW: number;
  stateColor: [number, number, number, number];
  provColor: [number, number, number, number];
  coastColor: [number, number, number, number];
  riverColor: [number, number, number, number];
}

class MapGL {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private cellProgram: WebGLProgram | null = null;
  private borderProgram: WebGLProgram | null = null;
  private reliefProgram: WebGLProgram | null = null;
  private riverProgram: WebGLProgram | null = null;
  private cellLoc: Record<
    | "uView"
    | "uSize"
    | "uMode"
    | "uRaw"
    | "uAlpha"
    | "uBiomesAlpha"
    | "uStatesAlpha"
    | "uOcean"
    | "uShallow"
    | "uLand"
    | "uLake"
    | "uShowLakes"
    | "uCells"
    | "uPalette"
    | "uBiomes"
    | "uDepth"
    | "uMapSize"
    | "uMold"
    | "uStates",
    WebGLUniformLocation | null
  > | null = null;
  private cssW = 0;
  private cssH = 0;
  private borderLoc: Record<
    "uStateW" | "uProvW" | "uCoastW" | "uStateColor" | "uProvColor" | "uCoastColor" | "uIds",
    WebGLUniformLocation | null
  > | null = null;
  private reliefLoc: Record<
    "uView" | "uSize" | "uAlpha" | "uAtlas" | "uColumns" | "uSlots",
    WebGLUniformLocation | null
  > | null = null;
  private riverLoc: Record<"uView" | "uSize" | "uColor", WebGLUniformLocation | null> | null = null;
  private riverVao: WebGLVertexArrayObject | null = null;
  private riverBuffer: WebGLBuffer | null = null;
  private riverVertices = 0;
  private riversOf: unknown = null;
  private riversRev = -1;
  private cellUploadBuf = new Float32Array(0);
  private styleDirty = true;
  private cachedStyle: CachedStyle | null = null;
  private cellVao: WebGLVertexArrayObject | null = null;
  private cellBuffer: WebGLBuffer | null = null;
  private zones: Zone[] = [];
  private reliefZones: Zone[] = [];
  private reliefIconLoc = -1;
  private reliefVao: WebGLVertexArrayObject | null = null;
  private reliefBuffer: WebGLBuffer | null = null;
  private reliefCount = 0;
  private reliefOf: unknown = null;
  private reliefPaint = "";
  private reliefBuilding = false;
  private textures: Record<TextureKey, WebGLTexture | null> = {
    depth: null,
    cells: null,
    states: null,
    biomes: null,
    ids: null,
    atlas: null
  };
  private idFbo: WebGLFramebuffer | null = null;
  private idSize = [0, 0];
  private geometryOf: unknown = null;
  private dataDirty = true;
  private frame = 0;
  failed = false;
  stats = { vertices: 0, totalVertices: 0, zones: 0, visibleZones: 0, frames: 0, uploads: 0, lastFrameMs: 0 }; // read by tests and the console (globalThis.georMapGL)

  get active(): boolean {
    return !!this.gl && !this.failed;
  }

  /** Start once; false when the browser has no WebGL2 or it is switched off (the SVG layers then paint as before) */
  init(): boolean {
    if (this.gl || this.failed) return !this.failed;
    const svg = document.getElementById("map");
    try {
      if (localStorage.getItem("geor-gl") === "off") throw new Error("off");
      if (!svg?.parentElement) throw new Error("no map");
      const canvas = document.createElement("canvas");
      canvas.id = "georMapCanvas";
      canvas.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;";
      const gl = canvas.getContext("webgl2", {
        antialias: true,
        alpha: false,
        premultipliedAlpha: true,
        failIfMajorPerformanceCaveat: true // a WebGL emulated on the CPU would be slower than the SVG
      });
      if (!gl) throw new Error("hardware WebGL2 unavailable");
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
      if (/swiftshader|llvmpipe|software/i.test(renderer)) throw new Error(`software WebGL (${renderer})`);
      this.gl = gl;
      this.cellProgram = this.program(CELL_VS, CELL_FS);
      this.borderProgram = this.program(QUAD_VS, BORDER_FS);
      this.reliefProgram = this.program(RELIEF_VS, RELIEF_FS);
      this.riverProgram = this.program(RIVER_VS, RIVER_FS);
      this.cellLoc = {
        uView: gl.getUniformLocation(this.cellProgram, "uView"),
        uSize: gl.getUniformLocation(this.cellProgram, "uSize"),
        uMode: gl.getUniformLocation(this.cellProgram, "uMode"),
        uRaw: gl.getUniformLocation(this.cellProgram, "uRaw"),
        uAlpha: gl.getUniformLocation(this.cellProgram, "uAlpha"),
        uBiomesAlpha: gl.getUniformLocation(this.cellProgram, "uBiomesAlpha"),
        uStatesAlpha: gl.getUniformLocation(this.cellProgram, "uStatesAlpha"),
        uOcean: gl.getUniformLocation(this.cellProgram, "uOcean"),
        uShallow: gl.getUniformLocation(this.cellProgram, "uShallow"),
        uLand: gl.getUniformLocation(this.cellProgram, "uLand"),
        uLake: gl.getUniformLocation(this.cellProgram, "uLake"),
        uShowLakes: gl.getUniformLocation(this.cellProgram, "uShowLakes"),
        uCells: gl.getUniformLocation(this.cellProgram, "uCells"),
        uPalette: gl.getUniformLocation(this.cellProgram, "uPalette"),
        uBiomes: gl.getUniformLocation(this.cellProgram, "uBiomes"),
        uDepth: gl.getUniformLocation(this.cellProgram, "uDepth"),
        uMapSize: gl.getUniformLocation(this.cellProgram, "uMapSize"),
        uMold: gl.getUniformLocation(this.cellProgram, "uMold"),
        uStates: gl.getUniformLocation(this.cellProgram, "uStates")
      };
      this.borderLoc = {
        uStateW: gl.getUniformLocation(this.borderProgram, "uStateW"),
        uProvW: gl.getUniformLocation(this.borderProgram, "uProvW"),
        uCoastW: gl.getUniformLocation(this.borderProgram, "uCoastW"),
        uStateColor: gl.getUniformLocation(this.borderProgram, "uStateColor"),
        uProvColor: gl.getUniformLocation(this.borderProgram, "uProvColor"),
        uCoastColor: gl.getUniformLocation(this.borderProgram, "uCoastColor"),
        uIds: gl.getUniformLocation(this.borderProgram, "uIds")
      };
      this.reliefLoc = {
        uView: gl.getUniformLocation(this.reliefProgram, "uView"),
        uSize: gl.getUniformLocation(this.reliefProgram, "uSize"),
        uAlpha: gl.getUniformLocation(this.reliefProgram, "uAlpha"),
        uAtlas: gl.getUniformLocation(this.reliefProgram, "uAtlas"),
        uColumns: gl.getUniformLocation(this.reliefProgram, "uColumns"),
        uSlots: gl.getUniformLocation(this.reliefProgram, "uSlots")
      };
      this.riverLoc = {
        uView: gl.getUniformLocation(this.riverProgram, "uView"),
        uSize: gl.getUniformLocation(this.riverProgram, "uSize"),
        uColor: gl.getUniformLocation(this.riverProgram, "uColor")
      };
      for (const key of Object.keys(this.textures) as TextureKey[]) this.textures[key] = gl.createTexture();
      this.idFbo = gl.createFramebuffer();
      svg.parentElement.insertBefore(canvas, svg);
      this.canvas = canvas;
      const style = document.head.appendChild(document.createElement("style"));
      style.textContent = `svg#map.${MAP_CLASS} { background: transparent !important; }
        ${HIDDEN.map(id => `svg#map.${MAP_CLASS} ${id}`).join(", ")} { display: none !important; }
        svg#map.${MAP_CLASS} #vignette, svg#map.${MAP_CLASS} #fogging, svg#map.${MAP_CLASS} #debug { pointer-events: none; }
        svg#map:not(.${MAP_CLASS}) #${HIT_ID} { display: none; }`;
      svg.classList.add(MAP_CLASS);
      this.cssW = svg.clientWidth || window.innerWidth;
      this.cssH = svg.clientHeight || window.innerHeight;
      new ResizeObserver(entries => {
        const rect = entries[0]?.contentRect;
        if (rect?.width && rect?.height) {
          this.cssW = Math.round(rect.width);
          this.cssH = Math.round(rect.height);
        } else {
          this.cssW = svg.clientWidth || window.innerWidth;
          this.cssH = svg.clientHeight || window.innerHeight;
        }
        this.request();
      }).observe(svg);
      return true;
    } catch (error) {
      if ((error as Error).message !== "off") log.warn("GPU map layers unavailable, painting SVG", error);
      this.failed = true;
      this.gl = null;
      svg?.classList.remove(MAP_CLASS);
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

  /** A layer was redrawn: its data may have changed */
  drawn(): void {
    this.dataDirty = true;
    this.styleDirty = true;
    this.request();
  }

  /** Draw on the next animation frame (several requests in one frame draw once) */
  request(): void {
    this.styleDirty = true;
    if (!this.init() || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  /** Draw now: the camera moved this frame */
  drawNow(): void {
    if (!this.init()) return;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.draw();
  }

  private texture(
    key: TextureKey,
    internal: number,
    format: number,
    type: number,
    w: number,
    h: number,
    data: ArrayBufferView | null
  ): void {
    const gl = this.gl!;
    gl.bindTexture(gl.TEXTURE_2D, this.textures[key]);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
  }

  /** Every cell as a fan of triangles carrying its id */
  private buildGeometry(): void {
    const gl = this.gl!;
    const { cells, vertices } = pack;
    const { width, height } = options.map.graph;
    const { zones, ids, total } = groupCells(cells.xy, cells.v, vertices.xy, width, height);
    this.zones = zones;
    this.stats.zones = zones.length;
    this.stats.totalVertices = total;
    const data = new Float32Array(total * 3);
    const offsets = zones.map(z => z.first * 3);
    const { offsets: rings, values: ring } = cells.v;
    const vxy = vertices.xy;
    for (const i of cells.i) {
      let at = offsets[ids[i]];
      const first = rings[i];
      const ax = vxy[2 * ring[first]];
      const ay = vxy[2 * ring[first] + 1];
      for (let k = first + 1; k < rings[i + 1] - 1; k++) {
        const bx = vxy[2 * ring[k]];
        const by = vxy[2 * ring[k] + 1];
        const cx = vxy[2 * ring[k + 1]];
        const cy = vxy[2 * ring[k + 1] + 1];
        data[at++] = ax;
        data[at++] = ay;
        data[at++] = i;
        data[at++] = bx;
        data[at++] = by;
        data[at++] = i;
        data[at++] = cx;
        data[at++] = cy;
        data[at++] = i;
      }
      offsets[ids[i]] = at;
    }
    this.cellVao ??= gl.createVertexArray();
    this.cellBuffer ??= gl.createBuffer();
    gl.bindVertexArray(this.cellVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cellBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const program = this.cellProgram!;
    const pos = gl.getAttribLocation(program, "aPos");
    const cell = gl.getAttribLocation(program, "aCell");
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(cell);
    gl.vertexAttribPointer(cell, 1, gl.FLOAT, false, 12, 8);
    gl.bindVertexArray(null);
    // Interpolate on the regular grid so large open-ocean triangles never show through.
    if (options.map.graph.detail) {
      const { cellsX, cellsY, cells: terrain } = grid;
      const depth = terrain.h.map((h, i) => {
        let sum = Math.min(h, 19);
        const neighbors = listOf(terrain.c, i);
        for (const n of neighbors) sum += Math.min(terrain.h[n], 19);
        return Math.round((255 * sum) / (19 * (neighbors.length + 1)));
      });
      this.texture("depth", gl.R8, gl.RED, gl.UNSIGNED_BYTE, cellsX, cellsY, depth);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    } else this.texture("depth", gl.R8, gl.RED, gl.UNSIGNED_BYTE, 1, 1, null);
    this.geometryOf = cells.v;
  }

  private uploadData(): void {
    const gl = this.gl!;
    const { cells, features, states, biomes } = pack;
    const n = cells.i.length;
    const rows = Math.max(1, Math.ceil(n / TEX_WIDTH));
    const needed = TEX_WIDTH * rows * 4;
    if (this.cellUploadBuf.length < needed) this.cellUploadBuf = new Float32Array(needed);
    const data = this.cellUploadBuf.subarray(0, needed);
    data.fill(0, n * 4);
    for (let i = 0; i < n; i++) {
      const h = cells.h[i];
      data[i * 4] = h >= 20 ? (cells.state?.[i] ?? 0) : features?.[cells.f?.[i]]?.type === "lake" ? 1 : 0;
      data[i * 4 + 1] = cells.province?.[i] ?? 0;
      data[i * 4 + 2] = cells.biome?.[i] ?? 0;
      data[i * 4 + 3] = h;
    }
    this.texture("cells", gl.RGBA32F, gl.RGBA, gl.FLOAT, TEX_WIDTH, rows, data);
    const palette = (list: ({ color?: string; removed?: boolean } | undefined)[]) => {
      const bytes = new Uint8Array(Math.max(1, list.length) * 4);
      list.forEach((item, i) => {
        if (!item || item.removed) return;
        const [r, g, b] = rgb(item.color, [0.5, 0.5, 0.5]);
        bytes.set([r * 255, g * 255, b * 255, 255], i * 4);
      });
      return bytes;
    };
    const stateBytes = palette(states as { color?: string; removed?: boolean }[]);
    this.texture("states", gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, stateBytes.length / 4, 1, stateBytes);
    const biomeBytes = palette(biomes as { color?: string }[]);
    this.texture("biomes", gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, biomeBytes.length / 4, 1, biomeBytes);
    this.dataDirty = false;
    this.stats.uploads++;
  }

  /** The relief icons as instances, with a texture holding each symbol once (rebuilt when the icons or style change) */
  private async buildRelief(): Promise<void> {
    const shapes = getReliefShapes();
    const layer = document.getElementById("relief");
    const paint = ["stroke", "fill", "stroke-width"]
      .map(name => [name, layer?.getAttribute(name)])
      .filter(([, value]) => value)
      .map(([name, value]) => `${name}="${value}"`)
      .join(" ");
    const key = shapes[0] ?? null;
    if (this.reliefBuilding) return;
    if (this.reliefOf === key && this.reliefPaint === paint && this.reliefCount === shapes.length) return;
    this.reliefBuilding = true;
    try {
      const hrefs = [...new Set(shapes.map(s => s.href))];
      const slots = new Map(hrefs.map((href, i) => [href, i]));
      const columns = Math.min(ATLAS_COLUMNS, Math.max(1, hrefs.length));
      const atlas = document.createElement("canvas");
      atlas.width = columns * ATLAS_CELL;
      atlas.height = Math.max(1, Math.ceil(hrefs.length / columns)) * ATLAS_CELL;
      const context = atlas.getContext("2d")!;
      await Promise.all(
        hrefs.map(async (href, i) => {
          const symbol = href.startsWith("#") ? document.getElementById(href.slice(1)) : null;
          if (!symbol) return;
          const own = [...symbol.attributes]
            .filter(attr => attr.name !== "id" && attr.name !== "viewBox")
            .map(attr => `${attr.name}="${attr.value.replace(/"/g, "&quot;")}"`)
            .join(" ");
          const viewBox = symbol.getAttribute("viewBox") ?? `0 0 ${ATLAS_CELL} ${ATLAS_CELL}`;
          const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ATLAS_CELL}" height="${ATLAS_CELL}" viewBox="${viewBox}" ${paint}><g ${own}>${symbol.innerHTML}</g></svg>`;
          const image = new Image();
          image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
          try {
            await image.decode();
            const x = (i % columns) * ATLAS_CELL;
            context.drawImage(image, x, Math.floor(i / columns) * ATLAS_CELL, ATLAS_CELL, ATLAS_CELL);
          } catch {
            /* a symbol that cannot be drawn leaves its slot empty */
          }
        })
      );
      const gl = this.gl!;
      gl.bindTexture(gl.TEXTURE_2D, this.textures.atlas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      const { zones, ids } = groupInstances(shapes, options.map.graph.width, options.map.graph.height);
      const offsets = zones.map(z => z.first * 4);
      const instances = new Float32Array(shapes.length * 4);
      shapes.forEach((s, i) => {
        const at = offsets[ids[i]];
        instances.set([s.x, s.y, s.size, slots.get(s.href) ?? 0], at);
        offsets[ids[i]] = at + 4;
      });
      this.reliefZones = zones;
      const program = this.reliefProgram!;
      this.reliefVao ??= gl.createVertexArray();
      gl.bindVertexArray(this.reliefVao);
      const corners = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, corners);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
      const corner = gl.getAttribLocation(program, "aCorner");
      gl.enableVertexAttribArray(corner);
      gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
      this.reliefBuffer ??= gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.reliefBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, instances, gl.STATIC_DRAW);
      const icon = gl.getAttribLocation(program, "aIcon");
      this.reliefIconLoc = icon;
      gl.enableVertexAttribArray(icon);
      gl.vertexAttribPointer(icon, 4, gl.FLOAT, false, 16, 0);
      gl.vertexAttribDivisor(icon, 1);
      gl.bindVertexArray(null);
      gl.useProgram(program);
      gl.uniform1f(this.reliefLoc!.uColumns, columns);
      gl.uniform1f(this.reliefLoc!.uSlots, Math.max(1, hrefs.length));
      this.reliefOf = key;
      this.reliefPaint = paint;
      this.reliefCount = shapes.length;
    } finally {
      this.reliefBuilding = false;
    }
    this.request();
  }

  /** Ge'or: river ribbons triangulated once on change so pan/zoom draws them in one GPU call */
  private buildRivers(): void {
    const rev = getRiversRevision();
    if (this.riversOf === pack.rivers && this.riversRev === rev) return;
    const gl = this.gl!;
    const verts: number[] = [];
    for (const river of pack.rivers ?? []) {
      if (!river?.cells || river.cells.length < 2) continue;
      const pts = river.points?.length === river.cells.length ? river.points : null;
      const points = Rivers.addMeandering(river.cells, pts);
      if (points.length < 2) continue;
      let flux = 0;
      let lxPrev = 0;
      let lyPrev = 0;
      let rxPrev = 0;
      let ryPrev = 0;
      for (let idx = 0; idx < points.length; idx++) {
        const [x0, y0] = points[idx - 1] || points[idx];
        const [x1, y1, pointFlux] = points[idx];
        const [x2, y2] = points[idx + 1] || points[idx];
        if (pointFlux > flux) flux = pointFlux;
        const offset = Rivers.getDrawOffset({
          flux,
          pointIndex: idx,
          widthFactor: river.widthFactor,
          startingWidth: river.sourceWidth
        });
        const angle = Math.atan2(y0 - y2, x0 - x2);
        const s = Math.sin(angle) * offset;
        const c = Math.cos(angle) * offset;
        const lx = x1 - s;
        const ly = y1 + c;
        const rx = x1 + s;
        const ry = y1 - c;
        if (idx > 0) {
          verts.push(lxPrev, lyPrev, rxPrev, ryPrev, lx, ly, lx, ly, rxPrev, ryPrev, rx, ry);
        }
        lxPrev = lx;
        lyPrev = ly;
        rxPrev = rx;
        ryPrev = ry;
      }
    }
    this.riverVertices = verts.length / 2;
    if (this.riverVertices > 0) {
      this.riverVao ??= gl.createVertexArray();
      this.riverBuffer ??= gl.createBuffer();
      gl.bindVertexArray(this.riverVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.riverBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
      const pos = gl.getAttribLocation(this.riverProgram!, "aPos");
      gl.enableVertexAttribArray(pos);
      gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 8, 0);
      gl.bindVertexArray(null);
    }
    this.riversOf = pack.rivers;
    this.riversRev = rev;
  }

  private getStyle(ratio: number): CachedStyle {
    if (!this.styleDirty && this.cachedStyle) return this.cachedStyle;
    const groups = styles.borders?.groups ?? {};
    const stateAttrs = groups.stateBorders?.attrs ?? {};
    const provinceAttrs = groups.provinceBorders?.attrs ?? {};
    const coastAttrs = styles.coastline?.groups?.sea_island?.attrs ?? {};
    const riverAttrs =
      styles.rivers?.groups?.regular?.attrs ?? Object.values(styles.rivers?.groups ?? {})[0]?.attrs ?? {};
    const px = (value: unknown) => Math.max(1, Math.min(4, Math.round((Number(value) || 1) * ratio)));
    const stateColor = rgb(stateAttrs.stroke, [0.34, 0.34, 0.43]);
    const provinceColor = rgb(provinceAttrs.stroke, [0.34, 0.34, 0.43]);
    const coastColor = rgb(coastAttrs.stroke, [0.12, 0.12, 0.12]);
    const riverColor = rgb(riverAttrs.fill, [0.36, 0.59, 0.73]);
    this.cachedStyle = {
      oceanBase: rgb(document.getElementById("oceanBase")?.getAttribute("fill"), [0.27, 0.43, 0.67]),
      land: rgb(document.getElementById("landmass")?.getAttribute("fill"), [0.93, 0.96, 0.98]),
      lake: rgb(styles.lakes?.groups?.freshwater?.attrs?.fill, [0.65, 0.76, 0.99]),
      biomesAlpha: opacity(styles.biomes?.attrs?.opacity),
      reliefAlpha: opacity(document.getElementById("relief")?.getAttribute("opacity")),
      statesAlpha: opacity(styles.states?.groups?.statesBody?.attrs?.opacity, 0.4),
      stateW: px(stateAttrs["stroke-width"]),
      provW: Number(provinceAttrs["stroke-width"]) > 0 ? Math.max(1, Math.round(ratio)) : 0,
      coastW: Math.max(1, Math.min(3, Math.round(ratio))),
      stateColor: [...stateColor, opacity(stateAttrs.opacity)],
      provColor: [...provinceColor, opacity(provinceAttrs.opacity) * 0.6],
      coastColor: [...coastColor, opacity(coastAttrs.opacity, 0.75)],
      riverColor: [...riverColor, opacity(riverAttrs.opacity, 0.9)]
    };
    this.styleDirty = false;
    return this.cachedStyle;
  }

  /** The transparent rect under the map content that receives the pointer where the GPU paints */
  private hitArea(): void {
    const viewbox = document.getElementById("viewbox");
    if (!viewbox) return;
    const rect = document.getElementById(HIT_ID) ?? document.createElementNS("http://www.w3.org/2000/svg", "rect");
    if (!rect.id) {
      rect.id = HIT_ID;
      rect.setAttribute("fill", "none");
      rect.setAttribute("pointer-events", "all");
    }
    if (viewbox.firstChild !== rect) viewbox.prepend(rect);
    const { width, height } = options.map.graph;
    if (rect.getAttribute("width") !== String(width)) rect.setAttribute("width", String(width));
    if (rect.getAttribute("height") !== String(height)) rect.setAttribute("height", String(height));
  }

  private draw(): void {
    if (!this.active || !pack?.cells?.i?.length) return;
    this.hitArea();
    const started = performance.now();
    const gl = this.gl!;
    const canvas = this.canvas!;
    try {
      const cssW = this.cssW || viewport.width || window.innerWidth;
      const cssH = this.cssH || viewport.height || window.innerHeight;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.round(cssW * ratio);
      const height = Math.round(cssH * ratio);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
      }
      if (this.geometryOf !== pack.cells.v) {
        this.buildGeometry();
        this.dataDirty = true;
      }
      if (this.dataDirty) this.uploadData();
      if (Layers.isOn("relief")) void this.buildRelief();

      const ranges = visibleRanges(this.zones, viewport, cssW, cssH);
      this.stats.visibleZones = ranges.length;
      this.stats.vertices = ranges.reduce((n, z) => n + z.count, 0);
      const style = this.getStyle(ratio);
      const { oceanBase, land } = style;
      gl.viewport(0, 0, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clearColor(oceanBase[0], oceanBase[1], oceanBase[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      const cl = this.cellLoc!;
      const camX = -viewport.x / viewport.scale;
      const camY = -viewport.y / viewport.scale;
      const bAlpha = Layers.isOn("biomes") ? style.biomesAlpha : 0;
      const sAlpha = Layers.isOn("states") ? style.statesAlpha : 0;
      const showLakes = Layers.isOn("lakes") ? 1 : 0;
      const cells = (mode: number, alpha = 1, raw = false) => {
        gl.useProgram(this.cellProgram!);
        gl.uniform4f(cl.uView, viewport.scale, camX, camY, 0);
        gl.uniform2f(cl.uSize, cssW, cssH);
        gl.uniform1i(cl.uMode, mode);
        gl.uniform1i(cl.uRaw, raw ? 1 : 0);
        gl.uniform1f(cl.uAlpha, alpha);
        gl.uniform1f(cl.uBiomesAlpha, bAlpha);
        gl.uniform1f(cl.uStatesAlpha, sAlpha);
        gl.uniform3f(cl.uOcean, ...oceanBase);
        gl.uniform3f(cl.uShallow, 0.93, 0.95, 0.98);
        gl.uniform3f(cl.uLand, ...land);
        gl.uniform3f(cl.uLake, ...style.lake);
        gl.uniform1i(cl.uShowLakes, showLakes);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.textures.cells);
        gl.uniform1i(cl.uCells, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, mode === 1 ? this.textures.biomes : this.textures.states);
        gl.uniform1i(cl.uPalette, 1);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.textures.biomes);
        gl.uniform1i(cl.uBiomes, 2);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.textures.states);
        gl.uniform1i(cl.uStates, 3);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, this.textures.depth);
        gl.uniform1i(cl.uDepth, 4);
        gl.uniform1i(cl.uMold, options.map.graph.detail ? 1 : 0);
        gl.uniform2f(cl.uMapSize, options.map.graph.width, options.map.graph.height);
        gl.bindVertexArray(this.cellVao);
        for (const { first, count } of ranges) gl.drawArrays(gl.TRIANGLES, first, count);
        gl.bindVertexArray(null);
      };

      const reliefFade = Math.max(0, Math.min(1, (32 - viewport.scale) / 16));
      const reliefRanges =
        Layers.isOn("relief") && this.reliefCount && reliefFade > 0
          ? visibleRanges(this.reliefZones, viewport, cssW, cssH)
          : [];
      if (reliefRanges.length) {
        cells(4); // ocean + lakes + land + biomes in one pass, relief on top, then states
        const rl = this.reliefLoc!;
        gl.useProgram(this.reliefProgram!);
        gl.uniform4f(rl.uView, viewport.scale, camX, camY, 0);
        gl.uniform2f(rl.uSize, cssW, cssH);
        gl.uniform1f(rl.uAlpha, style.reliefAlpha * reliefFade);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.textures.atlas);
        gl.uniform1i(rl.uAtlas, 0);
        gl.bindVertexArray(this.reliefVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.reliefBuffer);
        for (const { first, count } of reliefRanges) {
          gl.vertexAttribPointer(this.reliefIconLoc, 4, gl.FLOAT, false, 16, first * 16);
          gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
        }
        gl.bindVertexArray(null);
        if (sAlpha > 0) cells(2, sAlpha);
      } else {
        cells(5); // Ge'or: ocean + lakes + land + biomes + states in a single vertex pass
      }
      if (Layers.isOn("rivers")) {
        this.buildRivers();
        if (this.riverVertices > 0) {
          const rvl = this.riverLoc!;
          gl.useProgram(this.riverProgram!);
          gl.uniform4f(rvl.uView, viewport.scale, camX, camY, 0);
          gl.uniform2f(rvl.uSize, cssW, cssH);
          gl.uniform4f(rvl.uColor, ...style.riverColor);
          gl.bindVertexArray(this.riverVao);
          gl.drawArrays(gl.TRIANGLES, 0, this.riverVertices);
          gl.bindVertexArray(null);
        }
      }
      if (Layers.isOn("borders") || Layers.isOn("coastline")) this.drawBorders(width, height, style, cells);

      this.stats.frames++;
      this.stats.lastFrameMs = performance.now() - started;
    } catch (error) {
      log.error("GPU map layers failed, painting SVG", error);
      this.failed = true;
      document.getElementById("map")?.classList.remove(MAP_CLASS);
      canvas.remove();
      Layers.flushDeferredSvg();
    }
  }

  private drawBorders(
    width: number,
    height: number,
    style: CachedStyle,
    cells: (mode: number, alpha?: number, raw?: boolean) => void
  ): void {
    const gl = this.gl!;
    if (this.idSize[0] !== width || this.idSize[1] !== height) {
      this.texture("ids", gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, width, height, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.idFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.textures.ids, 0);
      this.idSize = [width, height];
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.idFbo);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    cells(3, 1, true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.BLEND);

    const bl = this.borderLoc!;
    const showBorders = Layers.isOn("borders");
    const showCoast = Layers.isOn("coastline");
    gl.useProgram(this.borderProgram!);
    gl.uniform1i(bl.uStateW, showBorders ? style.stateW : 0);
    gl.uniform1i(bl.uProvW, showBorders ? style.provW : 0);
    gl.uniform1i(bl.uCoastW, showCoast ? style.coastW : 0);
    gl.uniform4f(bl.uStateColor, ...style.stateColor);
    gl.uniform4f(bl.uProvColor, ...style.provColor);
    gl.uniform4f(bl.uCoastColor, ...style.coastColor);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.ids);
    gl.uniform1i(bl.uIds, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** An export copy paints the SVG layers again */
  prepareExport(clone: Element): void {
    clone.classList.remove(MAP_CLASS);
    clone.querySelector(`#${HIT_ID}`)?.remove();
  }
}

export const MapGLLayers = new MapGL();
(globalThis as Record<string, unknown>).georMapGL = MapGLLayers;
