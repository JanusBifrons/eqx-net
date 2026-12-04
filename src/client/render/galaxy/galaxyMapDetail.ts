import { Container, Graphics, Sprite, Text, TextStyle, type Texture } from 'pixi.js';
import type { GalaxySector } from '@core/galaxy/galaxy';
import { fitSectorLabel, drawFeatureGlyphs, applyOwnerSigil } from './galaxyHexDraw.js';
import {
  ENTITY_VISUALS,
  ENTITY_KIND_ORDER,
  entityBadgePolygon,
  entityBadgeCount,
} from '../entityVisuals.js';
import { layoutBadgeIconLabelRow, type BadgeSegmentMeasure } from './badgeIconLabelLayout.js';
import {
  TIER_NAMES, TIER_FULL, detailTier, pxPerHex, visibleHexRange, hexInRange,
  sameRange, copyRange, emptyRange, type DetailTier,
} from './galaxyMapLod.js';

/**
 * Pooled per-sector detail for the galaxy map: the sector name, and (zoomed
 * further in) the feature glyphs, count badges, owner sigil, combat mark and
 * broadcasting-base mark (sensors S9b).
 * Only hexes on screen (plus a 1-hex margin) at a readable size hold one; the
 * tier and range come from the pure `galaxyMapLod.ts`. Slots are reused as the
 * view moves and parented into the hex's territory container, so they breathe
 * with the hover-shrink like the hex itself.
 *
 * `update` runs every frame but does work only when the tier or the visible
 * range changes; it never allocates on the no-change path (invariant 14).
 */

/**
 * Glyph rasterization resolution for the sector labels (WS-14 / R2.7 — "map
 * looks low-res / blurry"). The whole `clusterRoot` is fractionally downscaled
 * to fit; a Pixi `Text` is a BAKED texture, so oversample (≥ common phone DPR) +
 * `roundPixels` keep the downscaled label crisp.
 */
export const MAP_LABEL_RESOLUTION = 3;

const COLOR_LABEL = 0xdffff0;
/** Count badges (#16): a small per-type ICON (the shared `entityVisuals` shape)
 *  with the count as an adjacent label in the type colour. Order is fixed:
 *  hostiles, neutral drones, your ships, your structures. */
const COUNT_BADGE_R = 6;
const COUNT_NUM_SIZE = 10;
const COUNT_SEG_GAP = 4;
const COUNT_ICON_LABEL_GAP = 2;
/** Sensors S9b: the broadcasting-base mark's radius. */
const BASE_MARK_R = 6;

/** What the pool reads from one of the layer's hex entries. */
export interface DetailHex {
  readonly sector: GalaxySector;
  /** Base centre in `clusterRoot` space. */
  readonly x: number;
  readonly y: number;
  readonly territoryIndex: number;
  readonly ownerId: string;
  /** [hostiles, neutrals, ships, structures]. */
  readonly counts: readonly number[];
  /** Recent fighting here (the ⚔ mark). */
  readonly combat: boolean;
  /** Sensors S9b: a broadcasting base here (the base mark). */
  readonly base: boolean;
  readonly labelAlpha: number;
}

interface CountSeg { box: Container; num: Text }
interface Badges { root: Container; glyphs: Graphics; segs: CountSeg[]; sigil: Sprite; combat: Text; base: Graphics }
interface Slot { label: Text; labelKey: string; badges: Badges | null }

export class GalaxyDetailPool {
  private readonly free: Slot[] = [];
  private readonly all: Slot[] = [];
  /** Bound slot per entry index, or null. */
  private readonly slotOf: (Slot | null)[] = [];
  private tier: DetailTier | -1 = -1;
  private readonly range = emptyRange();
  private readonly nextRange = emptyRange();
  private readonly measures: BadgeSegmentMeasure[] = [];
  private readonly visibleIdx: number[] = [];

  constructor(
    private readonly hexR: number,
    private readonly labelMaxWidth: number,
    private readonly sigils: Map<string, Texture>,
  ) {}

  /** Re-bind to the camera transform if the tier or visible range changed. */
  update(
    entries: readonly DetailHex[], containers: readonly Container[],
    rootX: number, rootY: number, scale: number, screenW: number, screenH: number,
  ): void {
    const tier = detailTier(pxPerHex(scale, this.hexR));
    if (tier < TIER_NAMES && this.tier === tier) return;
    visibleHexRange(rootX, rootY, scale, screenW, screenH, this.hexR, this.nextRange);
    if (tier === this.tier && sameRange(this.nextRange, this.range)) return;
    const tierChanged = tier !== this.tier;
    this.tier = tier;
    copyRange(this.range, this.nextRange);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const slot = this.slotOf[i] ?? null;
      const want = tier >= TIER_NAMES && hexInRange(e.x, e.y, this.hexR, this.range);
      if (!want) {
        if (slot) this.release(i, slot);
      } else if (!slot) {
        const container = containers[e.territoryIndex];
        if (container) this.bind(i, e, container);
      } else if (tierChanged) {
        const container = containers[e.territoryIndex];
        if (container) this.applyTier(slot, e, container);
      }
    }
  }

  /** Re-apply an entry's alpha / counts / combat mark / owner sigil if it
   *  holds a slot (feed / hover cadence, not per frame). */
  refresh(i: number, e: DetailHex): void {
    const slot = this.slotOf[i];
    if (!slot) return;
    slot.label.alpha = e.labelAlpha;
    const b = slot.badges;
    if (b && b.root.parent) {
      applyOwnerSigil(b.sigil, this.sigils, e.ownerId);
      b.combat.visible = e.combat;
      b.base.visible = e.base;
      this.layoutCounts(b, e.counts);
    }
  }

  /** Entry `i`'s hex moved to `container` (an owner flip re-grouped it):
   *  move its bound label + badges along with it. */
  rebind(i: number, e: DetailHex, container: Container): void {
    const slot = this.slotOf[i];
    if (!slot) return;
    this.release(i, slot);
    this.bind(i, e, container);
  }

  /** Unbind every slot (call BEFORE the territory containers are destroyed);
   *  the next `update` re-binds from scratch. */
  releaseAll(): void {
    for (let i = 0; i < this.slotOf.length; i++) {
      const slot = this.slotOf[i];
      if (slot) this.release(i, slot);
    }
    this.slotOf.length = 0;
    this.tier = -1;
  }

  /** Sensors S9b: is entry `i`'s broadcasting-base mark showing (tests / debug)? */
  baseMarkShown(i: number): boolean {
    const b = this.slotOf[i]?.badges;
    return b !== null && b !== undefined && b.root.parent !== null && b.base.visible;
  }

  /** Bound label Texts (tests / debug). */
  boundCount(): number {
    let n = 0;
    for (const s of this.slotOf) if (s) n++;
    return n;
  }

  destroy(): void {
    this.releaseAll();
    for (const s of this.all) {
      s.label.destroy();
      s.badges?.root.destroy({ children: true });
    }
    this.all.length = 0;
    this.free.length = 0;
  }

  private bind(i: number, e: DetailHex, container: Container): void {
    const slot = this.free.pop() ?? this.makeSlot();
    const ox = e.x - container.x;
    const oy = e.y - container.y;
    const label = slot.label;
    if (slot.labelKey !== e.sector.key) {
      slot.labelKey = e.sector.key;
      label.style.wordWrap = false;
      label.style.lineHeight = 0;
      label.scale.set(1);
      label.text = e.sector.name;
      fitSectorLabel(label, this.labelMaxWidth);
    }
    label.x = ox;
    label.y = oy - this.hexR * 0.18; // upper-centre, leaving room for the badge row
    label.alpha = e.labelAlpha;
    container.addChild(label);
    this.slotOf[i] = slot;
    this.applyTier(slot, e, container);
  }

  private release(i: number, slot: Slot): void {
    slot.label.removeFromParent();
    slot.badges?.root.removeFromParent();
    this.slotOf[i] = null;
    this.free.push(slot);
  }

  /** Show or hide the badge group for the current tier. */
  private applyTier(slot: Slot, e: DetailHex, container: Container): void {
    if (this.tier < TIER_FULL) {
      slot.badges?.root.removeFromParent();
      return;
    }
    const b = slot.badges ?? (slot.badges = this.makeBadges());
    b.root.x = e.x - container.x;
    b.root.y = e.y - container.y;
    b.glyphs.clear();
    drawFeatureGlyphs(b.glyphs, e.sector.features, 0, this.hexR * 0.05);
    applyOwnerSigil(b.sigil, this.sigils, e.ownerId);
    b.combat.visible = e.combat;
    b.base.visible = e.base;
    this.layoutCounts(b, e.counts);
    container.addChild(b.root);
  }

  private makeSlot(): Slot {
    const label = new Text({
      text: '',
      resolution: MAP_LABEL_RESOLUTION,
      roundPixels: true,
      style: new TextStyle({ fontFamily: 'sans-serif', fontSize: 12, fontWeight: '700', fill: COLOR_LABEL, letterSpacing: 1 }),
    });
    label.anchor.set(0.5);
    const slot: Slot = { label, labelKey: '', badges: null };
    this.all.push(slot);
    return slot;
  }

  /** One badge group, laid out relative to the hex centre: asteroid glyphs,
   *  the count row (lower-centre, inside the hex), the owner sigil below it,
   *  the combat mark at the top. */
  private makeBadges(): Badges {
    const root = new Container();
    const glyphs = new Graphics();
    const row = new Container();
    row.y = this.hexR * 0.34;
    const segs: CountSeg[] = [];
    for (const kind of ENTITY_KIND_ORDER) {
      const v = ENTITY_VISUALS[kind];
      const box = new Container();
      const shapeG = new Graphics();
      shapeG.poly(entityBadgePolygon(v.shape, COUNT_BADGE_R));
      shapeG.fill(v.color);
      const num = new Text({
        text: '',
        resolution: MAP_LABEL_RESOLUTION,
        roundPixels: true,
        style: new TextStyle({ fontFamily: 'sans-serif', fontSize: COUNT_NUM_SIZE, lineHeight: COUNT_NUM_SIZE, fontWeight: '700', fill: v.color }),
      });
      num.anchor.set(0, 0.5); // left-anchored, vertically centred on the icon
      box.addChild(shapeG, num);
      box.visible = false;
      row.addChild(box);
      segs.push({ box, num });
    }
    const sigil = new Sprite();
    sigil.y = this.hexR * 0.62;
    const combat = new Text({
      text: '⚔',
      resolution: MAP_LABEL_RESOLUTION,
      roundPixels: true,
      style: new TextStyle({ fontFamily: 'sans-serif', fontSize: 13, fontWeight: '700', fill: 0xff7043 }),
    });
    combat.anchor.set(0.5);
    combat.y = -this.hexR * 0.5;
    // Sensors S9b: the broadcasting-base mark, the entity-visuals 'base'
    // badge, top-left of the combat mark (both can show).
    const bv = ENTITY_VISUALS.base;
    const base = new Graphics();
    base.poly(entityBadgePolygon(bv.shape, BASE_MARK_R));
    base.fill(bv.color);
    base.x = -this.hexR * 0.32;
    base.y = -this.hexR * 0.5;
    base.visible = false;
    root.addChild(glyphs, row, sigil, combat, base);
    return { root, glyphs, segs, sigil, combat, base };
  }

  /** Lay out the counts as a centred row of "icon + count" segments; absent
   *  types hide (the pure `layoutBadgeIconLabelRow` places them). */
  private layoutCounts(b: Badges, counts: readonly number[]): void {
    const measures = this.measures;
    measures.length = 0;
    const visibleIdx = this.visibleIdx;
    visibleIdx.length = 0;
    for (let i = 0; i < b.segs.length; i++) {
      const seg = b.segs[i]!;
      const n = counts[i] ?? 0;
      if (n > 0) {
        // Count label + per-digit shrink (caps at "99+"), as the drawer's EntityBadge.
        const { label, scale } = entityBadgeCount(n);
        seg.num.text = label;
        const fontPx = COUNT_NUM_SIZE * scale;
        if (seg.num.style.fontSize !== fontPx) {
          seg.num.style.fontSize = fontPx;
          seg.num.style.lineHeight = fontPx;
        }
        seg.box.visible = true;
        measures.push({ iconW: COUNT_BADGE_R * 2, labelW: seg.num.width });
        visibleIdx.push(i);
      } else {
        seg.box.visible = false;
      }
    }
    const placements = layoutBadgeIconLabelRow({ measures, segGap: COUNT_SEG_GAP, iconLabelGap: COUNT_ICON_LABEL_GAP });
    for (let p = 0; p < placements.length; p++) {
      const seg = b.segs[visibleIdx[p]!]!;
      const place = placements[p]!;
      seg.box.x = place.x;
      seg.num.x = place.labelX;
    }
  }
}
