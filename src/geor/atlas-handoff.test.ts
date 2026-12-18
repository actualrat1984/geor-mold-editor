import { afterEach, describe, expect, it, vi } from "vitest";
import { awaitAtlasMold, georRegion, moldSeed } from "./atlas-handoff";

type Listener = (event: MessageEvent) => void;

/** A window opened by the atlas: its opener records what the editor posts, and messages can be sent from it */
function openedBy(hash: string) {
  const posted: unknown[] = [];
  const opener = { closed: false, postMessage: (message: unknown) => posted.push(message) };
  const listeners = new Set<Listener>();
  vi.stubGlobal("location", { hash });
  vi.stubGlobal("window", {
    opener,
    addEventListener: (_: string, f: Listener) => listeners.add(f),
    removeEventListener: (_: string, f: Listener) => listeners.delete(f)
  });
  const send = (data: unknown, source: unknown = opener) => {
    for (const f of [...listeners]) f({ data, source } as MessageEvent);
  };
  return { posted, listeners, send };
}

const sent = (id: number) => ({
  type: "geor-mold",
  mold: {
    id,
    name: "Ge’or",
    source: "atlas",
    width: 2,
    height: 1,
    land: new Uint8Array([1, 0]),
    owners: new Uint16Array([1, 0]),
    nations: [{ key: "w-1", name: "A", fill: "#abcdef" }],
    kmPerPixel: 6,
    world: { id: "w", frame: [0, 0, 8000, 4000], year: 597, plane: "surface" },
    points: 300000
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("start-up from the atlas", () => {
  it("tells the atlas it is ready and starts with the mold it sends", async () => {
    const atlas = openedBy("#atlas");
    const waiting = awaitAtlasMold();
    expect(atlas.posted).toEqual([{ type: "geor-mold-ready" }]);
    atlas.send(sent(7), {}); // another window: ignored
    atlas.send({ type: "geor-applied", claims: 1 }); // not a mold: ignored
    atlas.send(sent(7));
    const mold = await waiting;
    expect(mold?.name).toBe("Ge’or");
    expect(mold?.owners).toEqual(new Uint16Array([1, 0]));
    expect(mold?.points).toBe(300000);
    expect(moldSeed(mold!)).toBe("geor-0-0-8000-4000");
    expect(atlas.listeners.size).toBe(0);
  });

  it("generates as before when not opened by the atlas", async () => {
    const direct = openedBy("");
    expect(await awaitAtlasMold()).toBeNull();
    expect(direct.posted).toEqual([]);
  });

  it("falls back to a random map when the atlas sends nothing usable in time", async () => {
    vi.useFakeTimers();
    const atlas = openedBy("#atlas");
    const waiting = awaitAtlasMold(1000);
    vi.advanceTimersByTime(1000);
    expect(await waiting).toBeNull();
    expect(atlas.listeners.size).toBe(0);
  });
});

describe("regions of saved maps", () => {
  it("name a mold's plane and frame, the same for the mold and the map made from it", () => {
    const world = { id: "a", frame: [0, 0, 8000, 4000], year: 597, plane: "surface" };
    expect(georRegion(world)).toBe("surface:0,0,8000,4000");
    expect(georRegion({ ...world, frame: [0.0004, 0, 8000, 4000] })).toBe(georRegion(world)); // float noise
    expect(georRegion({ ...world, frame: [10, 0, 8000, 4000] })).not.toBe(georRegion(world));
    expect(georRegion(undefined)).toBeUndefined();
  });
});
