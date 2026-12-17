// Ge'or: builds dist-offline/Geor-Mold-Editor.html, one file that opens from disk (file://) in Brave or Chrome.
// Browsers refuse module scripts, fetch() and canvas reads of sibling files on file://, so the script, the styles
// and the public assets FMG loads by URL are inlined, and a small shim answers those URLs from memory.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

const OUT = "dist-offline";
const NAME = "Geor-Mold-Editor.html";
// Large textures stay out to keep the file small; the menu still lists them but they will not load offline
const SKIP = /textures\/(.*-big\.(jpg|png)|plaster\.jpg|soiled-paper-vertical\.png|gray-paper\.jpg)$|preview\.png$|dropbox|manifest|sw\.js/;
const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".avif": "image/avif", ".json": "application/json", ".webp": "image/webp" };

execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--mode", "offline"], { stdio: "inherit" });

const walk = dir => readdirSync(dir).flatMap(name => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]));
const assets = {};
for (const file of walk("public")) {
  const key = "./" + file.slice("public/".length).replace(/\\/g, "/");
  const type = MIME[extname(file)];
  if (!type || SKIP.test(key)) continue;
  const bytes = readFileSync(file);
  assets[key] = type === "application/json" ? bytes.toString("utf8") : `data:${type};base64,${bytes.toString("base64")}`;
}

const shim = `(() => {
  const assets = ${JSON.stringify(assets)};
  const key = url => { if (typeof url !== "string") return null; const k = url.replace(/[?#].*$/, ""); const n = k.startsWith("./") ? k : "./" + k; return n in assets ? n : null; };
  window.gerAsset = url => { const k = key(url); return k ? assets[k] : url; };
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const k = key(typeof input === "string" ? input : input && input.url);
    if (!k) return realFetch(input, init);
    const value = assets[k];
    return value.startsWith("data:") ? realFetch(value) : Promise.resolve(new Response(value, { headers: { "Content-Type": "application/json" } }));
  };
  const img = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", { ...img, set(v) { img.set.call(this, window.gerAsset(v)); } });
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if ((name === "href" || name === "xlink:href" || name === "src") && typeof value === "string") value = window.gerAsset(value);
    return setAttribute.call(this, name, value);
  };
  const setAttributeNS = Element.prototype.setAttributeNS;
  Element.prototype.setAttributeNS = function (ns, name, value) {
    if ((name === "href" || name === "xlink:href") && typeof value === "string") value = window.gerAsset(value);
    return setAttributeNS.call(this, ns, name, value);
  };
  if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.reject(new Error("offline file"));
})();`;

let html = readFileSync(join(OUT, "index.html"), "utf8");
const escape = code => code.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
html = html.replace(/<link rel="stylesheet"[^>]*href="\.\/([^"]+\.css)"[^>]*>/, (_, file) => `<style>${readFileSync(join(OUT, file), "utf8")}</style>`);
let script = "";
html = html.replace(/<script type="module"[^>]*src="\.\/([^"]+\.js)"[^>]*><\/script>/, (_, file) => {
  script = readFileSync(join(OUT, file), "utf8");
  return "";
});
if (!script) throw new Error("Entry script not found in index.html");
// Static <image href> and <link rel=icon> in the page template point at public files too
html = html.replace(/(href|src)="(\.?\/?(?:images|heightmaps)\/[^"]+)"/g, (whole, attr, url) => {
  const k = "./" + url.replace(/^\.?\//, "").replace(/[?#].*$/, "");
  return k in assets ? `${attr}="${assets[k]}"` : whole;
});
html = html.replace("</head>", () => `<script>${escape(shim)}</script>\n</head>`); // a function: the code holds "$" patterns
html = html.replace("</body>", () => `<script type="module">${escape(script)}</script>\n</body>`);
writeFileSync(join(OUT, NAME), html);
console.log(`${join(OUT, NAME)} ${(html.length / 1e6).toFixed(1)} MB, ${Object.keys(assets).length} assets inlined`);
