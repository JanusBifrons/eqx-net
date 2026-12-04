/**
 * Sensors S6 (+ S5 Fly view): the fog, pure half (no Pixi). In a room with the
 * sensors switch on (`mirror.sensors`), Command view fogs the world outside
 * your side's coverage: inside an EYE circle it is clear, in the RADAR band
 * (beyond the eye, inside radar) a lighter fog, beyond every radar the full
 * fog. The fog is a translucent wash: terrain stays visible under it.
 *
 * Coverage = every ship and built structure on YOUR side, by the client's own
 * "mine" predicates (`isOwnedByMe` for ships: the hull you fly and your
 * AI-flown hulls; `isOwnStructureId` for structures), the same set the
 * server's `SensorSubsystem` lists as your side's eyes (`parseOwner(owner)
 * .faction` = your playerId). Ranges come from the ONE shared source
 * (`core/sensors/kindSenses.ts`, #15): ship eye/radar = `shipSenses`,
 * structure = `structureSenses`. A blueprint is no eye. Enemy eyes never
 * clear fog.
 *
 * Cost (#14, phone target): `build` walks `mirror.ships` and
 * `mirror.structures` once a frame into pooled typed arrays (bound visitors,
 * no closure or iterator per frame; arrays grow only past their high-water
 * mark). `FogDrawState.changed` says whether the drawn masks are stale (an
 * eye added / removed, or one moved more than `FOG_LOOK.redrawMoveFrac` of
 * its eye radius); only then the host redraws its two mask Graphics. The
 * Pixi host is `TacticalFogLayer` (`tacticalFog.ts`), owned by the tactical
 * overlay's `AimFeedbackRenderer`. Guide: docs/architecture/sensors.md.
 */
import type { RenderMirror, ShipRenderState } from '@core/contracts/IRenderer';
import { shipSenses, structureSenses, type KindSenses } from '@core/sensors/kindSenses';
import { isStructureKindId } from '@shared-types/structureKinds';
import { isOwnedByMe } from './shipOwnership';
import { arcSubpath, type ArcPathSink } from './arcSubpath';
import { isOwnStructureId } from './fleetSelection';
import type { StructureRenderState } from '@core/contracts/render/StructureRenderState';

/** The fog's look, in one place. Alphas 0..1. The two washes stack: beyond
 *  every radar both show, 1 − (1 − band)(1 − outer) ≈ 0.62 in all. */
export const FOG_LOOK = {
  /** Dark, slightly blue-grey; drawn with `blend`, so it tints and dims. */
  colour: 0x0b1220,
  /** Multiply: the wash only ever darkens (dst × (1 − a + a·colour)). A
   *  normal-blend wash of this colour LIFTS the near-black sky (the sky is
   *  darker than the colour), so the fogged sky read lighter than the clear
   *  eye circles and the fog looked absent (docs/LESSONS.md). */
  blend: 'multiply',
  /** Wash outside every eye (the radar band shows only this one). */
  bandAlpha: 0.3,
  /** Extra wash outside every radar circle. */
  outerAlpha: 0.45,
  /** Redraw the masks when an eye moved this fraction of its eye radius. */
  redrawMoveFrac: 0.05,
  /** The wash rect overhangs the visible view by this fraction per side (the
   *  camera ticks after the frame's update, so the bounds lag a frame). */
  viewMargin: 0.5,
} as const;

/** Floats per eye: x, y (game space), eye radius, radar radius. */
export const FOG_EYE_STRIDE = 4;

/** Your side's eyes this frame, in pooled arrays. */
export class SensorFogCoverage {
  /** [x, y, eye, radar] × `count` (game space, Y up). */
  eyes = new Float64Array(64 * FOG_EYE_STRIDE);
  count = 0;
  private readonly shipCache = new Map<string, KindSenses>();
  private readonly structureCache = new Map<string, KindSenses>();
  private mirror: RenderMirror | null = null;
  private readonly visitShip = (entry: ShipRenderState, key: string): void => {
    const m = this.mirror!;
    if (!entry.kind || !isOwnedByMe(m, key, entry)) return;
    let s = this.shipCache.get(entry.kind);
    if (s === undefined) { s = shipSenses(entry.kind); this.shipCache.set(entry.kind, s); }
    this.push(entry.x, entry.y, s);
  };
  private readonly visitStructure = (row: StructureRenderState, id: number): void => {
    const m = this.mirror!;
    if (!row.built || !isOwnStructureId(id, m)) return;
    const e = m.swarm?.get(id);
    const kindId = e?.shipKind;
    if (e === undefined || kindId === undefined || !isStructureKindId(kindId)) return;
    let s = this.structureCache.get(kindId);
    if (s === undefined) { s = structureSenses(kindId); this.structureCache.set(kindId, s); }
    this.push(e.x, e.y, s);
  };

  /** Fill from `mirror`; 0 eyes (and the fog off) when the sensors switch is off. */
  build(mirror: RenderMirror): number {
    this.count = 0;
    if (mirror.sensors !== true || mirror.localPlayerId === null) return 0;
    this.mirror = mirror;
    mirror.ships.forEach(this.visitShip);
    mirror.structures?.forEach(this.visitStructure);
    this.mirror = null;
    return this.count;
  }

  private push(x: number, y: number, s: KindSenses): void {
    const o = this.count * FOG_EYE_STRIDE;
    if (o + FOG_EYE_STRIDE > this.eyes.length) {
      const grown = new Float64Array(this.eyes.length * 2); // high-water growth only
      grown.set(this.eyes);
      this.eyes = grown;
    }
    this.eyes[o] = x; this.eyes[o + 1] = y; this.eyes[o + 2] = s.eye; this.eyes[o + 3] = s.radar;
    this.count++;
  }
}

/** The coverage the masks were last drawn for, and the staleness test. */
export class FogDrawState {
  eyes = new Float64Array(64 * FOG_EYE_STRIDE);
  count = -1;
  /** Mask redraws so far (tests / perf notes). */
  redraws = 0;

  /** Whether `cov` differs enough from the drawn coverage to redraw. */
  changed(cov: SensorFogCoverage): boolean {
    if (cov.count !== this.count) return true;
    const a = cov.eyes, b = this.eyes, f = FOG_LOOK.redrawMoveFrac;
    for (let i = 0; i < cov.count; i++) {
      const o = i * FOG_EYE_STRIDE;
      if (a[o + 2] !== b[o + 2] || a[o + 3] !== b[o + 3]) return true;
      const dx = a[o]! - b[o]!, dy = a[o + 1]! - b[o + 1]!, lim = a[o + 2]! * f;
      if (dx * dx + dy * dy > lim * lim) return true;
    }
    return false;
  }

  /** Remember `cov` as drawn. */
  commit(cov: SensorFogCoverage): void {
    if (this.eyes.length < cov.eyes.length) this.eyes = new Float64Array(cov.eyes.length); // high-water growth only
    this.eyes.set(cov.eyes.subarray(0, cov.count * FOG_EYE_STRIDE));
    this.count = cov.count;
    this.redraws++;
  }

  /** Forget the drawn coverage (the fog was hidden): the next show redraws. */
  reset(): void { this.count = -1; }
}

/** The Graphics calls a mask draw makes (a Pixi `Graphics` fits). */
export interface FogMaskSink extends ArcPathSink {
  closePath(): unknown;
  fill(style: { color: number; alpha: number }): unknown;
}

const MASK_FILL = { color: 0xffffff, alpha: 1 };

/**
 * Draw one disc per eye into `g` (Pixi space: y flipped), radius = eye
 * (`radar` false) or radar (`radar` true). Overlapping discs cover once in a
 * stencil mask, so the union never stacks. Returns the disc count. No
 * allocation (#14).
 */
export function drawFogMask(g: FogMaskSink, cov: SensorFogCoverage, radar: boolean): number {
  const e = cov.eyes, ri = radar ? 3 : 2;
  for (let i = 0; i < cov.count; i++) {
    const o = i * FOG_EYE_STRIDE;
    arcSubpath(g, e[o]!, -e[o + 1]!, e[o + ri]!, 0, Math.PI * 2);
    g.closePath();
    g.fill(MASK_FILL);
  }
  return cov.count;
}
