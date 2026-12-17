import { sizeTitle } from "@/geor/titles";
import type { LabelGroup, LabelType } from "@/model/annotations/labels-generator";
import type { LabelData } from "@/renderers/labels/labels";
import { Layers } from "@/renderers/layers";
import { viewport, zoomFontSize } from "@/renderers/viewport/viewport";
import { Scene, ViewportLayers, type ViewportRenderContext } from "@/renderers/viewport/viewport-renderer";
import { log } from "@/utils/logger";
import { findEl } from "@/utils/node-utils";
import { declutterLabels, selectDeclutteredIds } from "./declutter";
import { buildStateLabelData, getLabelsData } from "./label-data";
import { renderLabelGroups } from "./label-groups";
import { createLabelElements } from "./label-markup";

const scene = new Scene<LabelData>();
const layer = ViewportLayers.register({ id: "labels", render: reconcileLabels });
const labelsByGroup = new Map<string, LabelData[]>();

export function drawLabels(): void {
  if (!Layers.isOn("labels")) return void removeLabels();

  log.time("drawLabels");
  renderLabelGroups();
  findEl("textPaths")?.replaceChildren();
  scene.replace(getLabelsData());
  indexLabelsByGroup();
  layer.render();
  log.timeEnd("drawLabels");
}

export function removeLabels(): void {
  scene.invalidate();
  labelsByGroup.clear();
  const labels = findElement(document, "labels");
  if (labels) labels.replaceChildren();
  const textPaths = findElement(document, "textPaths");
  if (textPaths) textPaths.replaceChildren();
}

// Re-materialize a single edited label, leaving the rest of the layer untouched
export function redrawLabel(label: LabelData): void {
  if (!scene.valid || !Layers.isOn("labels")) return;

  const previous = scene.get(label.id);
  if (previous) unindexLabel(previous);
  removeMaterialized(label.id, document);

  const stored = { ...label };
  scene.set(stored);
  indexLabel(stored);
  materializeLabel(stored, ViewportLayers.getContext());
}

/** Ge'or: incrementally refit and redraw only the affected states' labels instead of rebuilding every label */
export function redrawStateLabels(stateIds: Iterable<number>): void {
  if (!Layers.isOn("labels")) return;
  if (!scene.valid) return void drawLabels();

  for (const stateId of stateIds) {
    if (!stateId) continue;
    const id = `stateLabel${stateId}`;
    const previous = scene.get(id);
    if (previous) {
      unindexLabel(previous);
      scene.remove(id);
    }
    removeMaterialized(id, document);
    const state = pack.states[stateId];
    const next = state && !state.removed ? buildStateLabelData(state) : undefined;
    if (next) {
      scene.set(next);
      indexLabel(next);
    }
  }
  layer.render();
}

export function getSceneLabel(type: LabelType, id: number): LabelData | undefined {
  return scene.get(`${type}Label${id}`);
}

export function getVisibleLabels(): LabelData[] {
  if (!scene.valid || !Layers.isOn("labels")) return [];
  const bounds = ViewportLayers.getVisibleBounds();
  const visibleGroups = new Set(
    options.map.labels.groups.filter(group => isGroupVisible({ group, bounds })).map(({ name }) => name)
  );
  return [...scene.values()].filter(label => visibleGroups.has(label.group) && isLabelVisible(bounds, label));
}

function materializeLabel(label: LabelData, context: ViewportRenderContext): void {
  const groupOptions = options.map.labels.groups.find(({ name }) => name === label.group);
  if (!groupOptions || !isGroupVisible({ group: groupOptions, bounds: context.bounds })) return;
  if (!isLabelVisible(context.bounds, label)) return;

  const group = findElement(context.root, "labels")?.querySelector(
    `:scope > [data-group="${CSS.escape(label.group)}"]`
  );
  const textPaths = findElement(context.root, "textPaths");
  if (!group || !textPaths) return;

  materialize(label, group, textPaths, context.bounds.scale);
}

function materialize(label: LabelData, group: Element, textPaths: Element, zoom: number): void {
  const { text, path } = createLabelElements(label, group.ownerDocument);
  sizeTitle(text, label, zoom);
  if (path) textPaths.appendChild(path);
  group.appendChild(text);
}

function reconcileLabels(context: ViewportRenderContext): void {
  if (!scene.valid || !Layers.isOn("labels")) return;
  const labels = findElement(context.root, "labels");
  const textPaths = findElement(context.root, "textPaths");
  if (!labels || !textPaths) return;

  if (context.root === document && !options.app.labels.showAll) {
    const perGroup = new Map<string, LabelData[]>();
    const allCandidates: LabelData[] = [];
    for (const group of options.map.labels.groups) {
      const isVisible = isGroupVisible({ group, bounds: context.bounds });
      const list = isVisible
        ? (labelsByGroup.get(group.name) || []).filter(label => isLabelVisible(context.bounds, label, group))
        : [];
      perGroup.set(group.name, list);
      for (const label of list) allCandidates.push(label);
    }
    const kept = selectDeclutteredIds(allCandidates, context.bounds.scale || 1, viewport.x, viewport.y);
    for (const group of options.map.labels.groups) {
      const visibleLabels = (perGroup.get(group.name) || []).filter(label => kept.has(label.id));
      reconcileGroup(labels, textPaths, group.name, context, visibleLabels);
    }
    return;
  }

  for (const group of options.map.labels.groups) reconcileGroup(labels, textPaths, group.name, context);
  if (context.root === document) declutterLabels(labels, scene); // Ge'or: overlapping names give way without forced reflow
}

function reconcileGroup(
  labels: Element,
  textPaths: Element,
  groupName: string,
  context: ViewportRenderContext,
  preFiltered?: LabelData[]
): void {
  const group = labels.querySelector<SVGGElement>(`:scope > [data-group="${CSS.escape(groupName)}"]`);
  const groupOptions = options.map.labels.groups.find(group => group.name === groupName);
  if (!group || !groupOptions) return;

  const visibleLabels =
    preFiltered ??
    (isGroupVisible({ group: groupOptions, bounds: context.bounds })
      ? (labelsByGroup.get(groupName) || []).filter(label => isLabelVisible(context.bounds, label, groupOptions))
      : []);
  const visibleIds = new Set(visibleLabels.map(label => label.id));

  const existing = new Map<string, SVGTextElement>();
  for (const child of Array.from(group.children)) {
    if (visibleIds.has(child.id)) existing.set(child.id, child as SVGTextElement);
    else removeMaterialized(child.id, context.root);
  }

  for (const label of visibleLabels) {
    const isMaterialized = existing.get(label.id);
    if (isMaterialized) sizeTitle(isMaterialized, label, context.bounds.scale);
    else materialize(label, group, textPaths, context.bounds.scale);
  }
}

function isGroupVisible({ group, bounds }: { group: LabelGroup; bounds: ViewportRenderContext["bounds"] }): boolean {
  if (group.active === false) return false;
  if (!options.app.labels.showAll) {
    if (group.zoom.min !== null && bounds.scale < group.zoom.min) return false;
    if (group.zoom.max !== null && bounds.scale > group.zoom.max) return false;
  }
  const dependency = group.layerDependency;
  return !dependency || !Layers.has(dependency) || Layers.isOn(dependency);
}

function stateScreenPx(label: LabelData, group: LabelGroup | undefined, scale: number): number {
  const groupAttrs = (styles.labels?.groups?.[group?.name || label.group]?.attrs ?? {}) as Record<string, unknown>;
  const basePx = Number.parseFloat(String(groupAttrs["font-size"] ?? "")) || 22;
  const groupFactor = zoomFontSize("labels", scale) / 100;
  const labelFactor = (label.fontSize ?? 100) / 100;
  return basePx * groupFactor * labelFactor * scale;
}

function isLabelVisible(bounds: ViewportRenderContext["bounds"], label: LabelData, group?: LabelGroup): boolean {
  if (label.hidden) return false;
  if (label.type === "state" && !options.app.labels.showAll) {
    if (label.moldArea !== undefined) {
      if (bounds.scale < 8 && Math.sqrt(label.moldArea) * bounds.scale < 12) return false;
    } else {
      const px = stateScreenPx(label, group, bounds.scale || 1);
      if (px < 5.5 || px > 90) return false;
    }
  }
  const x = label.anchor[0] + (label.dx || 0);
  const y = label.anchor[1] + (label.dy || 0);
  return x >= bounds.x0 && x <= bounds.x1 && y >= bounds.y0 && y <= bounds.y1;
}

function removeMaterialized(id: string, root: ParentNode): void {
  findElement(root, id)?.remove();
  findElement(root, `textPath_${id}`)?.remove();
}

function findElement(root: ParentNode, id: string): Element | null {
  if (root instanceof Element && root.id === id) return root;
  return root.querySelector(`#${CSS.escape(id)}`);
}

function indexLabelsByGroup(): void {
  labelsByGroup.clear();
  for (const label of scene.values()) indexLabel(label);
}

function indexLabel(label: LabelData): void {
  const groupLabels = labelsByGroup.get(label.group) || [];
  groupLabels.push(label);
  labelsByGroup.set(label.group, groupLabels);
}

function unindexLabel(label: LabelData): void {
  const groupLabels = labelsByGroup.get(label.group);
  if (!groupLabels) return;
  const index = groupLabels.findIndex(({ id }) => id === label.id);
  if (index !== -1) groupLabels.splice(index, 1);
}
