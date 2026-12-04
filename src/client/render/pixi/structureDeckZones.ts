/**
 * Base platforms slice 33 — zone markings painted on the deck floor (the
 * owner's mock-up), part of the deck floor layer ({@link StructureDeckPlates}
 * owns one of these; not a layer of its own). The industry hazard stripes
 * were dropped 2026-11-26 (owner: buildings need a bigger redesign first):
 *  - guns: a dashed red danger ring with a faint red fill (once built: none
 *    while the gun is under construction);
 *  - Capital: a blue border round its deck hex (solid outer line, dashed inner).
 *
 * Flat paint just above the plates and under everything else ({@link DECK_ZONE_Z}).
 * Each marking is ONE `Graphics` on a shared per-kind `GraphicsContext`, built
 * once on first use (build time only): a frame only stamps the structures it
 * saw and re-positions a Graphics whose pose changed; a structure gone from the
 * swarm loses its paint at the next frame's sweep (invariant #14).
 * `?zones=off` turns it off.
 */
import { Graphics, GraphicsContext, type Container } from 'pixi.js';
import { arcSubpath } from '../arcSubpath.js';
import { DECK_HEX_SIZE } from '../../../core/hex/plates.js';
import { getStructureKind, isFlatDeckKind, isStructureKindId } from '../../../shared-types/structureKinds/lookup.js';
import { isAlienGateKind, isPadChamberKind } from '../../../shared-types/teleport.js';
import { structureFamilyOf, type StructureFamilyId } from './structureFamilies.js';
import { STRUCTURE_B_SHAPES_LIVE, structureBApron, structureBBays } from '../../../shared-types/structureKinds/outline.js';
import { STALE_STRUCTURE_ALPHA, STALE_STRUCTURE_TINT } from '../../../shared-types/sensors/sensorFog.js';

/** `?zones=on|off` (base platforms slice 33); default on (spike). */
export function readZonesFlag(search: string): boolean {
  return !/[?&]zones=off\b/.test(search);
}

export type DeckZone = 'gun' | 'capital' | 'apron';

const GUN_FAMILIES: ReadonlySet<StructureFamilyId> = new Set<StructureFamilyId>(['turrets', 'coastal']);

/** The marking a structure kind gets, or null for none. */
export function deckZoneOf(kindId: string | undefined): DeckZone | null {
  if (kindId === undefined) return null;
  if (kindId === 'capital') return 'capital';
  // Structure shapes A-freight: a live B kind with a keep-clear apron (the freight dock).
  if (apronPx(kindId) !== null) return 'apron';
  const fam = structureFamilyOf(kindId);
  if (fam === undefined) return null;
  if (GUN_FAMILIES.has(fam)) return 'gun';
  return null;
}

/** zIndex: just above the deck plates (`DECK_UNDER_Z` = RIG_UNDER_Z − 0.5), below rig pads. */
export const DECK_ZONE_Z = -1.25;

/*
 * The deck's floor bands on `shipContainer` (bottom to top):
 *   plates (DECK_UNDER_Z −1.5) < zone paint (DECK_ZONE_Z −1.25)
 *   < cables (CABLE_UNDER_Z) < road tiles (ROAD_UNDER_Z, joins + lamps ride the sprite)
 *   < gate approach lights (APPROACH_LAMP_Z, `deckApproachLights.ts`)
 *   < rig pads (RIG_UNDER_Z −1) < bodies, pylons, fence beams (0).
 * Numbers, not imports: `structureRigs.ts` sits on an import cycle with the road art.
 */
/** zIndex of the power cables / idle connector edges (static chunks and the
 *  per-frame flow): over the plates and zone paint, ducted under road tiles,
 *  rig pads and every body (so a pylon reads over the cables it takes). */
export const CABLE_UNDER_Z = -1.125;
/** zIndex of a road deck tile (flat deck kind): over the cables, under rig pads. */
export const ROAD_UNDER_Z = -1.0625;

/** The floor band a structure's body sprite sits in, or null for a normal body.
 *  A teleporter chamber is a deck ships fly into: the pad-deck band (RIG_UNDER_Z,
 *  the dock apron's), under every hull whatever the add order. So is the
 *  Ancients' gate's light pool (its stone rings are the rig's `over` layer).
 *  A road sits over the cables (ducted under it) and under the pads. */
export function underZForStructure(kindId: string | undefined): number | null {
  if (isPadChamberKind(kindId) || isAlienGateKind(kindId)) return -1; // RIG_UNDER_Z
  return isFlatDeckKind(kindId) ? ROAD_UNDER_Z : null;
}

/** The radius a structure sprite is culled by. A road draws its carriageway
 *  out to its deck hex edges, past the footprint its catalogue radius bounds,
 *  so it culls by the whole hex (else it pops in at the screen edge). */
export function cullRadiusForStructure(kindId: string | undefined, radius: number): number {
  return isFlatDeckKind(kindId) ? Math.max(radius, DECK_HEX_SIZE) : radius;
}

/** Paint look (mock-up colours; world units). */
export const ZONE_RED = 0xd8342c;
export const ZONE_BLUE = 0x3d7fd9;
export const ZONE_ALPHA = 0.85;
export const GUN_MARGIN = 40;
export const GUN_RING_WIDTH = 18;
export const GUN_DASH = 60;
export const GUN_FILL_ALPHA = 0.08;
/** Capital hex border: outer / inner radius (fraction of the deck hex), widths. */
export const CAPITAL_OUTER = 0.94;
export const CAPITAL_INNER = 0.84;
export const CAPITAL_LINE = 30;
export const CAPITAL_DASH = 90;

type Pt = [number, number];

/** Dashed line a→b (`dash` on, `dash` off), into the current path. */
function dashedSegment(ctx: GraphicsContext, ax: number, ay: number, bx: number, by: number, dash: number): void {
  const len = Math.hypot(bx - ax, by - ay);
  const n = Math.max(1, Math.round(len / (2 * dash)));
  const step = len / n, ux = (bx - ax) / len, uy = (by - ay) / len;
  for (let k = 0; k < n; k++) {
    const t0 = k * step + step / 4, t1 = t0 + step / 2; // centred dash per step: corners stay clean
    ctx.moveTo(ax + ux * t0, ay + uy * t0).lineTo(ax + ux * t1, ay + uy * t1);
  }
}

/** The outer edge (world u) of a gun's dashed red danger ring, or null for a
 *  kind without one (the construction ring clears it: buildRing.ts). */
export function gunDangerOuterRadius(kindId: string | undefined): number | null {
  return deckZoneOf(kindId) === 'gun' ? getStructureKind(kindId).radius + GUN_MARGIN + GUN_RING_WIDTH / 2 : null;
}

function drawGun(ctx: GraphicsContext, radius: number): void {
  const r = radius + GUN_MARGIN;
  ctx.circle(0, 0, r).fill({ color: ZONE_RED, alpha: GUN_FILL_ALPHA });
  const n = Math.max(8, Math.round((2 * Math.PI * r) / (2 * GUN_DASH)));
  const step = (2 * Math.PI) / n;
  for (let k = 0; k < n; k++) {
    const a0 = k * step;
    arcSubpath(ctx, 0, 0, r, a0, a0 + step / 2); // never moveTo + arc() (LESSONS)
  }
  ctx.stroke({ color: ZONE_RED, alpha: ZONE_ALPHA, width: GUN_RING_WIDTH, cap: 'butt' });
}

/** Pointy-top hex corners at circumradius `r` (the deck's hexes; Pixi frame). */
function hexCorners(r: number): Pt[] {
  const pts: Pt[] = [];
  for (let k = 0; k < 6; k++) {
    const a = Math.PI / 6 + (k * Math.PI) / 3;
    pts.push([r * Math.cos(a), -r * Math.sin(a)]);
  }
  return pts;
}

function drawCapital(ctx: GraphicsContext): void {
  ctx.poly(hexCorners(DECK_HEX_SIZE * CAPITAL_OUTER).flat(), true)
    .stroke({ color: ZONE_BLUE, alpha: ZONE_ALPHA, width: CAPITAL_LINE, join: 'miter' });
  const inner = hexCorners(DECK_HEX_SIZE * CAPITAL_INNER);
  for (let k = 0; k < 6; k++) {
    const a = inner[k]!, b = inner[(k + 1) % 6]!;
    dashedSegment(ctx, a[0], a[1], b[0], b[1], CAPITAL_DASH);
  }
  ctx.stroke({ color: ZONE_BLUE, alpha: ZONE_ALPHA, width: CAPITAL_LINE * 0.6, cap: 'butt' });
}

/** Apron look (freight dock D2, the approved dock mock-up): the whole bay
 *  is a dark pad with an amber wash, a black-and-amber striped hazard band
 *  inside its hex border and a solid amber rim just outside it (world units). */
export const APRON_FILL = 0x2a2e38;
export const APRON_FILL_ALPHA = 0.9;
export const APRON_AMBER = 0xf2b233;
export const APRON_TINT_ALPHA = 0.13;
export const APRON_BAND = 48;
export const APRON_BAND_DARK = 0x1b1e25;
/** One stripe period along the edge: half amber, half dark (45° slant). */
export const APRON_STRIPE = 48;
export const APRON_RIM = 10;

/** A LIVE option-B kind's (first) apron hex in the Pixi frame (y down), or null. */
export function apronPx(kindId: string): readonly (readonly [number, number])[] | null {
  return apronsPx(kindId)[0] ?? null;
}

/** Freight dock D6: every apron hex of a LIVE option-B kind in the Pixi
 *  frame (y down), in bay order (the Freight Terminal's six); none without. */
export function apronsPx(kindId: string): readonly (readonly (readonly [number, number])[])[] {
  if (!isStructureKindId(kindId) || !STRUCTURE_B_SHAPES_LIVE.has(kindId)) return [];
  return structureBBays(kindId).flatMap((_, i) => {
    const a = structureBApron(kindId, i);
    return a === null ? [] : [a.map((p) => [p.x, -p.y] as const)];
  });
}

function drawApron(ctx: GraphicsContext, kindId: string): void {
  for (const apron of apronsPx(kindId)) drawApronHex(ctx, apron);
}

/** One apron hex (Pixi frame): pad, wash, striped band, rim, all measured
 *  from the hex's own centre. */
function drawApronHex(ctx: GraphicsContext, abs: readonly (readonly [number, number])[]): void {
  const n0 = abs.length;
  let cx = 0, cy = 0;
  for (const [x, y] of abs) { cx += x / n0; cy += y / n0; }
  // Centre-relative vertices, drawn translated back onto (cx, cy).
  const apron = abs.map(([x, y]) => [x - cx, y - cy] as const);
  ctx.save();
  ctx.translate(cx, cy);
  const flat = apron.flatMap(([x, y]) => [x, y]);
  ctx.poly(flat, true).fill({ color: APRON_FILL, alpha: APRON_FILL_ALPHA });
  ctx.poly(flat, true).fill({ color: APRON_AMBER, alpha: APRON_TINT_ALPHA });
  // The apron is a regular hex on its bay's centre (structureBApron).
  const n = apron.length;
  const R = Math.hypot(apron[0]![0], apron[0]![1]);
  const rin = R * Math.cos(Math.PI / n);
  const k = (rin - APRON_BAND) / rin;
  for (let i = 0; i < n; i++) {
    const a = apron[i]!, b = apron[(i + 1) % n]!;
    ctx.poly([a[0], a[1], b[0], b[1], b[0] * k, b[1] * k, a[0] * k, a[1] * k], true);
  }
  ctx.fill({ color: APRON_BAND_DARK, alpha: 1 });
  const w = APRON_STRIPE / 2;
  const cut = APRON_BAND * Math.tan(Math.PI / n); // inner hex corner, along the outer edge
  const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
  for (let i = 0; i < n; i++) {
    const a = apron[i]!, b = apron[(i + 1) % n]!;
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, mh = Math.hypot(mx, my);
    const nx = (-mx / mh) * APRON_BAND, ny = (-my / mh) * APRON_BAND; // inward, band deep
    for (let t = -APRON_BAND - w; t < L; t += APRON_STRIPE) {
      const o0 = clamp(t, 0, L), o1 = clamp(t + w, 0, L);
      const i0 = clamp(t + APRON_BAND, cut, L - cut), i1 = clamp(t + w + APRON_BAND, cut, L - cut);
      if (o1 - o0 < 1e-6 && i1 - i0 < 1e-6) continue;
      ctx.poly([a[0] + ux * o0, a[1] + uy * o0, a[0] + ux * o1, a[1] + uy * o1,
        a[0] + ux * i1 + nx, a[1] + uy * i1 + ny, a[0] + ux * i0 + nx, a[1] + uy * i0 + ny], true);
    }
  }
  ctx.fill({ color: APRON_AMBER, alpha: 0.9 });
  const ko = (rin + APRON_RIM / 2) / rin; // rim centre line, just outside the border
  ctx.poly(apron.flatMap(([x, y]) => [x * ko, y * ko]), true)
    .stroke({ color: APRON_AMBER, alpha: 1, width: APRON_RIM, join: 'miter' });
  ctx.restore();
}

/** Built marking contexts, keyed by kind id (build time only). */
const zoneContexts = new Map<string, GraphicsContext>();

/** The shared paint of `kindId` (its zone's look at the kind's size), or null. */
export function deckZoneContext(kindId: string | undefined): GraphicsContext | null {
  const zone = deckZoneOf(kindId);
  if (zone === null) return null;
  const key = zone === 'capital' ? 'capital' : kindId!;
  const cached = zoneContexts.get(key);
  if (cached !== undefined) return cached;
  const ctx = new GraphicsContext();
  if (zone === 'capital') drawCapital(ctx);
  else if (zone === 'apron') drawApron(ctx, kindId!);
  else drawGun(ctx, getStructureKind(kindId).radius);
  zoneContexts.set(key, ctx);
  return ctx;
}

interface ZoneEntry { g: Graphics; kind: string; stamp: number; x: number; y: number; a: number; stale: boolean }

/**
 * The zone paint of every marked structure on a deck. The swarm updater calls
 * {@link note} for each structure it poses; {@link StructureDeckPlates.sync}
 * calls {@link frame} at the start of the next frame (sweep + new stamp).
 */
export class StructureDeckZones {
  private readonly entries = new Map<number, ZoneEntry>();
  private stamp = 0;
  private readonly sweepFn = (e: ZoneEntry, id: number): void => {
    if (e.stamp !== this.stamp) this.drop(id, e);
  };

  constructor(private readonly shipContainer: Container) {}

  /** Live markings (tests, stats). */
  get size(): number { return this.entries.size; }

  /** The marking Graphics of structure `id` (tests). */
  graphicsOf(id: number): Graphics | undefined { return this.entries.get(id)?.g; }

  /** Free the paint of structures not noted since the last call, then start a frame. */
  frame(): void {
    this.entries.forEach(this.sweepFn);
    this.stamp++;
  }

  /** Structure `id` of kind `kindId` stands at game pose (x, y, angle) this frame.
   *  `building` (under construction, the hologram's `isUnderConstruction`): no
   *  paint yet; a gun's danger zone appears the frame it is built. `stale`
   *  (sensors S8): another side's structure drawn from memory: its paint is
   *  greyed and dimmed like its remembered silhouette. */
  note(id: number, kindId: string | undefined, x: number, y: number, angle: number, building = false, stale = false): void {
    let e = this.entries.get(id);
    if (building) { if (e !== undefined) this.drop(id, e); return; }
    if (e !== undefined && e.kind !== kindId) { this.drop(id, e); e = undefined; } // recycled id
    if (e === undefined) {
      const ctx = deckZoneContext(kindId);
      if (ctx === null) return;
      const g = new Graphics(ctx);
      g.label = 'deckZone';
      g.zIndex = DECK_ZONE_Z;
      this.shipContainer.sortableChildren = true;
      this.shipContainer.addChild(g);
      e = { g, kind: kindId!, stamp: 0, x: Number.NaN, y: Number.NaN, a: Number.NaN, stale: false };
      this.entries.set(id, e);
    }
    e.stamp = this.stamp;
    if (e.stale !== stale) {
      e.stale = stale;
      e.g.alpha = stale ? STALE_STRUCTURE_ALPHA : 1;
      e.g.tint = stale ? STALE_STRUCTURE_TINT : 0xffffff;
    }
    if (e.x === x && e.y === y && e.a === angle) return;
    e.x = x; e.y = y; e.a = angle;
    e.g.position.set(x, -y); // Y-flip
    // The Capital's border is its deck hex: it never turns with the building.
    e.g.rotation = e.kind === 'capital' ? 0 : -angle;
  }

  destroy(): void {
    this.stamp++;
    this.entries.forEach(this.sweepFn);
  }

  private drop(id: number, e: ZoneEntry): void {
    e.g.parent?.removeChild(e.g);
    e.g.destroy(); // the shared context survives
    this.entries.delete(id);
  }
}
