// Ge'or: names never overlap. After the labels on screen are placed, the more important of two overlapping names
// stays and the other is hidden until zooming gives it room. With screen-sized labels, zooming in reveals more names.

const PADDING = 2; // px kept between names
const RANK_BY_PREFIX: [string, number][] = [
  ["stateLabel", 0],
  ["addedLabel", 1],
  ["provinceLabel", 2],
  ["burgLabel", 3],
  ["riverLabel", 6],
  ["routeLabel", 7]
];
const BURG_RANK: Record<string, number> = { capital: 3, city: 4 };

function rank(text: SVGTextElement): number {
  const entry = RANK_BY_PREFIX.find(([prefix]) => text.id.startsWith(prefix));
  if (!entry) return 8;
  if (entry[1] !== 3) return entry[1];
  return BURG_RANK[(text.parentElement as HTMLElement | null)?.dataset.group ?? ""] ?? 5;
}

const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right + PADDING && b.left < a.right + PADDING && a.top < b.bottom + PADDING && b.top < a.bottom + PADDING;

/** Hide every name that would overlap a more important or larger one; names off screen are left alone */
export function declutterLabels(container: Element): void {
  const texts = [...container.querySelectorAll<SVGTextElement>(":scope > g > text")];
  for (const text of texts) text.style.removeProperty("visibility");
  const vw = window.innerWidth || 1920;
  const vh = window.innerHeight || 1080;
  const items = texts
    .map(text => ({ text, box: text.getBoundingClientRect(), rank: rank(text) }))
    .filter(
      ({ box }) =>
        box.width > 0 && box.height > 0 && box.right >= 0 && box.left <= vw && box.bottom >= 0 && box.top <= vh
    )
    .sort((a, b) => a.rank - b.rank || b.box.height - a.box.height || b.box.width - a.box.width);

  // a coarse grid of placed boxes keeps the check cheap for hundreds of names
  const CELL = 120;
  const grid = new Map<string, DOMRect[]>();
  const keys = (box: DOMRect) => {
    const out: string[] = [];
    for (let x = Math.floor(box.left / CELL); x <= Math.floor(box.right / CELL); x++)
      for (let y = Math.floor(box.top / CELL); y <= Math.floor(box.bottom / CELL); y++) out.push(`${x},${y}`);
    return out;
  };
  for (const { text, box } of items) {
    const cells = keys(box);
    if (cells.some(key => grid.get(key)?.some(other => overlaps(box, other)))) {
      text.style.visibility = "hidden";
      continue;
    }
    for (const key of cells) {
      const list = grid.get(key);
      if (list) list.push(box);
      else grid.set(key, [box]);
    }
  }
}
