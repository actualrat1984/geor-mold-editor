// Ge'or: the hand-off from the atlas, which opens this editor (#atlas) and posts a mold to it

import { toast } from "@/ui/toasts";
import type { Mold } from "./mold";

/** The region a mold or a map made from one covers, to find its saves: plane and frame */
export const georRegion = (world?: { frame: number[]; plane?: string } | null): string | undefined =>
  world?.frame ? `${world.plane ?? ""}:${world.frame.map(n => Math.round(n * 1000) / 1000).join(",")}` : undefined;

/** Reopening a region should keep the same terrain and cell centres */
export const moldSeed = (mold: Mold): string | undefined =>
  mold.world ? `geor-${mold.world.frame.join("-")}` : undefined;

export type AtlasMold = { type: "geor-mold"; mold: Mold & { id?: number } };
let lastAtlasMold: number | undefined;

export const fromOpener = (event: MessageEvent) => !!window.opener && event.source === window.opener;
export const tellAtlasReady = () => {
  if (window.opener && !window.opener.closed) window.opener.postMessage({ type: "geor-mold-ready" }, "*");
};

/** A mold the atlas posted, checked and copied into the editor's own types: null when it cannot be read */
export function moldFromAtlas(sent: AtlasMold["mold"]): Mold | null {
  const { name, width, height, land, kmPerPixel, latitude, world, owners, nations } = sent;
  const size = width * height;
  if (!(width > 0 && height > 0) || land.length !== size || (owners && owners.length !== size)) return null;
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
  const points = Number(sent.points);
  if (Number.isFinite(points) && points > 0) mold.points = points;
  if (Array.isArray(sent.refine)) {
    mold.refine = sent.refine.filter(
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
  return mold;
}

/** A sent mold not seen before: the same hand-off can arrive twice */
export function newAtlasMold(event: MessageEvent): AtlasMold["mold"] | null {
  const data = event.data as AtlasMold | undefined;
  if (data?.type !== "geor-mold" || !data.mold?.land) return null;
  if (data.mold.id !== undefined && data.mold.id === lastAtlasMold) return null;
  lastAtlasMold = data.mold.id;
  return data.mold;
}

/**
 * Opened by the atlas (#atlas): the mold it is about to send, so start-up builds it at once instead of a random
 * map first (on the planet that map stood on screen for most of a minute). Null when the editor was opened
 * otherwise, or when nothing usable arrives within the wait.
 */
export function awaitAtlasMold(wait = 60_000): Promise<Mold | null> {
  if (location.hash !== "#atlas" || !window.opener || window.opener.closed) return Promise.resolve(null);
  return new Promise(resolve => {
    const done = (mold: Mold | null) => {
      window.removeEventListener("message", receive);
      clearTimeout(timer);
      resolve(mold);
    };
    const receive = (event: MessageEvent) => {
      if (!fromOpener(event)) return;
      const sent = newAtlasMold(event);
      if (!sent) return;
      const mold = moldFromAtlas(sent);
      if (!mold) toast("The atlas sent an unreadable mold", "error");
      done(mold);
    };
    const timer = setTimeout(() => done(null), wait);
    window.addEventListener("message", receive);
    tellAtlasReady();
  });
}
