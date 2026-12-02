/**
 * Sensors S6: the Command-view fog, Pixi half. Part of the tactical overlay's
 * world-space layers (`AimFeedbackRenderer` owns it, under the tactical
 * stencils), built the way the overlay's aim layers are: a flat fill behind a
 * stencil mask, so overlapping discs cover once and never stack.
 *
 * Two washes, each a unit square scaled to the visible view (a transform
 * write per frame, no geometry rebuild) behind an INVERSE stencil mask:
 *  - band: masked by the union of eye discs (clear inside every eye);
 *  - outer: masked by the union of radar discs (adds to the band wash beyond
 *    every radar).
 * The masks are redrawn only when `FogDrawState.changed` says the eyes moved
 * meaningfully (pure half: `sensorFog.ts`). Shown in Command and Fly view
 * (S5) alike; off (the sensors switch off): hidden, nothing drawn.
 */
import { Graphics, type Container } from 'pixi.js';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { drawFogMask, FogDrawState, FOG_LOOK, SensorFogCoverage } from './sensorFog';

interface FogWash { readonly mask: Graphics; readonly fill: Graphics }

function makeWash(parent: Container, alpha: number): FogWash {
  const mask = new Graphics(), fill = new Graphics();
  fill.rect(0, 0, 1, 1).fill({ color: FOG_LOOK.colour, alpha });
  fill.blendMode = FOG_LOOK.blend; // darkens only, never lifts the sky
  fill.setMask({ mask, inverse: true });
  fill.visible = false;
  parent.addChild(mask, fill);
  return { mask, fill };
}

export class TacticalFogLayer {
  readonly coverage = new SensorFogCoverage();
  readonly drawn = new FogDrawState();
  private readonly band: FogWash;
  private readonly outer: FogWash;
  private shown = false;

  constructor(parent: Container) {
    this.band = makeWash(parent, FOG_LOOK.bandAlpha);
    this.outer = makeWash(parent, FOG_LOOK.outerAlpha);
  }

  /** Whether the fog drew this frame (tests / debug). */
  get visible(): boolean { return this.shown; }

  /**
   * One frame, in Command AND Fly view (Sensors S5: Fly clears the same union
   * of your side's eyes, with the same lighter radar band). `view`: the
   * camera's visible rect, Pixi space [minX, minY, maxX, maxY]
   * (`Camera.visibleBoundsInto`). Allocates nothing (#14).
   */
  update(mirror: RenderMirror, view: ArrayLike<number>): void {
    if (mirror.sensors !== true || mirror.localPlayerId === null) { this.hide(); return; }
    this.coverage.build(mirror);
    if (this.drawn.changed(this.coverage)) {
      this.band.mask.clear(); this.outer.mask.clear();
      drawFogMask(this.band.mask, this.coverage, false);
      drawFogMask(this.outer.mask, this.coverage, true);
      this.drawn.commit(this.coverage);
    }
    const w = view[2]! - view[0]!, h = view[3]! - view[1]!, m = FOG_LOOK.viewMargin;
    placeWash(this.band.fill, view[0]! - w * m, view[1]! - h * m, w * (1 + 2 * m), h * (1 + 2 * m));
    placeWash(this.outer.fill, view[0]! - w * m, view[1]! - h * m, w * (1 + 2 * m), h * (1 + 2 * m));
    this.shown = true;
  }

  private hide(): void {
    if (!this.shown) return;
    this.shown = false;
    this.band.fill.visible = false; this.outer.fill.visible = false;
    this.band.mask.clear(); this.outer.mask.clear();
    this.drawn.reset();
  }
}

function placeWash(fill: Graphics, x: number, y: number, w: number, h: number): void {
  fill.position.set(x, y);
  fill.scale.set(w > 0 ? w : 1, h > 0 ? h : 1);
  fill.visible = true;
}
