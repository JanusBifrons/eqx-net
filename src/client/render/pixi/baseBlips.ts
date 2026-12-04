/**
 * Sensors S10 (docs/architecture/sensors.md "S10 base blips"): a base your
 * side knows only from far away is ONE blip in the world, "something big is
 * there": a ring with a centre dot at the remembered cluster centre, its
 * on-screen size by size class (`BASE_BLIP_PX`), constant at any zoom like the
 * far-zoom chevrons. The ring is `BASE_BLIP_RING_PX` (2.5 px) thick on screen
 * at every zoom and size, in a pale blue-white brighter than the radar's
 * structure grey, so it reads on a phone at a glance; full while on the
 * current list, half when only remembered (`baseBlipView.ts`). Its buildings draw one by one only once
 * spotted (S8); then the blip goes (`shown`).
 *
 * Owned by FarZoomIcons (the S2/S8 world gate) and updated from its
 * `update`. Its container goes on top of the world (`attachAbove`, called by
 * initScene's buildOverlays): a far base always lies in the Command-view fog,
 * and under that multiply wash the ring read at about 40 %.
 * One Graphics per blip, built once at a unit radius and scaled, swept by
 * generation: steady state allocates nothing (#14).
 */
import { Container, Graphics } from 'pixi.js';
import type { RenderMirror } from '../../../core/contracts/IRenderer.js';
import type { BaseBlipMemo } from '../../../shared-types/sensors/baseBlipMemory.js';
import type { SensorContactTable } from '../../../shared-types/sensors/sensorWire.js';
import {
  BASE_BLIP_PX, BASE_BLIP_RING_PX, BASE_BLIP_WORLD_LIVE_ALPHA, BASE_BLIP_WORLD_STALE_ALPHA, baseBlipLive,
} from '../../sensors/baseBlipView.js';

/** The blip is drawn at this radius and scaled to its on-screen size. */
const BLIP_UNIT = 100;
/** Pale blue-white: the structure hue, brighter than its radar grey 0x9ab4dd. */
export const BASE_BLIP_COLOUR = 0xdce9ff;

/** On-screen radius (px) of size class `size`. */
function pxOf(size: number): number {
  return BASE_BLIP_PX[size] ?? BASE_BLIP_PX[BASE_BLIP_PX.length - 1]!;
}

/** One blip, drawn for size class `size`: the scale that gives its screen
 *  size also scales the stroke, so the stroke is set per class (rebuilt only
 *  when the class changes) to stay `BASE_BLIP_RING_PX` on screen. */
function drawBlip(gfx: Graphics, size: number): void {
  const stroke = (BASE_BLIP_RING_PX * BLIP_UNIT) / pxOf(size);
  gfx.clear()
    .circle(0, 0, BLIP_UNIT).stroke({ width: stroke, color: 0xffffff, alignment: 0.5 })
    .circle(0, 0, BLIP_UNIT * 0.22).fill({ color: 0xffffff });
}

interface BlipRec { gfx: Graphics; gen: number; size: number }

export class BaseBlipLayer {
  readonly container = new Container();
  private readonly recs = new Map<string, BlipRec>();
  private gen = 0;
  private scale = 1;
  private table: SensorContactTable | null = null;
  /** Blips drawn in the last `update` (diagnostic / tests). */
  count = 0;
  /** Blip shapes drawn so far (tests: steady frames draw none; a new size class redraws once). */
  built = 0;

  private readonly visit = (memo: BaseBlipMemo, owner: string): void => {
    if (!memo.shown) return;
    let rec = this.recs.get(owner);
    if (rec === undefined) {
      const gfx = new Graphics();
      gfx.tint = BASE_BLIP_COLOUR;
      this.container.addChild(gfx);
      rec = { gfx, gen: 0, size: -1 };
      this.recs.set(owner, rec);
    }
    if (rec.size !== memo.size) { drawBlip(rec.gfx, memo.size); rec.size = memo.size; this.built++; }
    rec.gen = this.gen;
    const gfx = rec.gfx;
    gfx.visible = true;
    gfx.alpha = baseBlipLive(this.table!, owner) ? BASE_BLIP_WORLD_LIVE_ALPHA : BASE_BLIP_WORLD_STALE_ALPHA;
    gfx.position.set(memo.x, -memo.y);
    gfx.scale.set(pxOf(memo.size) / this.scale / BLIP_UNIT);
    this.count++;
  };

  /** Once per frame, `scale` = the camera's. Switch off: draws nothing. */
  update(mirror: RenderMirror, scale: number): void {
    const g = ++this.gen;
    this.count = 0;
    const t = mirror.sensors === true ? mirror.sensorContacts : undefined;
    if (t !== undefined && t.baseMemory.blips.size > 0) {
      this.table = t;
      this.scale = scale > 0 ? scale : 1;
      t.baseMemory.blips.forEach(this.visit);
      this.table = null;
    }
    if (this.recs.size === this.count) return;
    for (const [owner, rec] of this.recs) {
      if (rec.gen === g) continue;
      rec.gfx.destroy();
      this.recs.delete(owner);
    }
  }

  /** Tests: `owner`'s ring stroke on screen (px) at camera `scale`; NaN if none. */
  ringScreenPx(owner: string, scale: number): number {
    const rec = this.recs.get(owner);
    if (rec === undefined) return NaN;
    return ((BASE_BLIP_RING_PX * BLIP_UNIT) / pxOf(rec.size)) * rec.gfx.scale.x * scale;
  }

  /** Put the container last in `world`, over the fog wash (`tacticalFog.ts`). */
  attachAbove(world: Container): void {
    world.addChild(this.container);
  }

  /** Tests: the blip drawn for `owner`, if any. */
  debugBlip(owner: string): Graphics | undefined {
    return this.recs.get(owner)?.gfx;
  }

  destroy(): void {
    this.container.destroy({ children: true });
    this.recs.clear();
  }
}
