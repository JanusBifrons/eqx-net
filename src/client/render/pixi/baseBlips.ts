/**
 * Sensors S10 (docs/architecture/sensors.md "S10 base blips"): a base your
 * side knows only from far away is ONE blip in the world, "something big is
 * there": a ring with a centre dot at the remembered cluster centre, its
 * on-screen size by size class (`BASE_BLIP_PX`), constant at any zoom like the
 * far-zoom chevrons. Bright while on the current list, dimmer when only
 * remembered (`baseBlipView.ts`). Its buildings draw one by one only once
 * spotted (S8); then the blip goes (`shown`).
 *
 * Owned by FarZoomIcons (the S2/S8 world gate) and updated from its
 * `update`; initScene adds its container right above the far-icon layer.
 * One Graphics per blip, built once at a unit radius and scaled, swept by
 * generation: steady state allocates nothing (#14).
 */
import { Container, Graphics } from 'pixi.js';
import type { RenderMirror } from '../../../core/contracts/IRenderer.js';
import type { BaseBlipMemo } from '../../../shared-types/sensors/baseBlipMemory.js';
import type { SensorContactTable } from '../../../shared-types/sensors/sensorWire.js';
import { DEFAULT_RADAR_PREFS } from '../../../shared-types/settings/radar.js';
import { BASE_BLIP_PX, baseBlipAlpha } from '../../sensors/baseBlipView.js';

/** The blip is drawn once at this radius and scaled (`pixelLine` stays 1 px). */
const BLIP_UNIT = 100;
/** The radar's structure colour (one look for "a base" everywhere). */
export const BASE_BLIP_COLOUR = DEFAULT_RADAR_PREFS.desktop.categories.structure.color;

interface BlipRec { gfx: Graphics; gen: number }

export class BaseBlipLayer {
  readonly container = new Container();
  private readonly recs = new Map<string, BlipRec>();
  private gen = 0;
  private scale = 1;
  private table: SensorContactTable | null = null;
  /** Blips drawn in the last `update` (diagnostic / tests). */
  count = 0;
  /** Graphics built so far (tests: steady frames build none). */
  built = 0;

  private readonly visit = (memo: BaseBlipMemo, owner: string): void => {
    if (!memo.shown) return;
    let rec = this.recs.get(owner);
    if (rec === undefined) {
      const gfx = new Graphics()
        .circle(0, 0, BLIP_UNIT).stroke({ width: 1.5, color: 0xffffff, pixelLine: true })
        .circle(0, 0, BLIP_UNIT * 0.22).fill({ color: 0xffffff });
      gfx.tint = BASE_BLIP_COLOUR;
      this.container.addChild(gfx);
      rec = { gfx, gen: 0 };
      this.recs.set(owner, rec);
      this.built++;
    }
    rec.gen = this.gen;
    const gfx = rec.gfx;
    gfx.visible = true;
    gfx.alpha = baseBlipAlpha(this.table!, owner);
    gfx.position.set(memo.x, -memo.y);
    const px = BASE_BLIP_PX[memo.size] ?? BASE_BLIP_PX[BASE_BLIP_PX.length - 1]!;
    gfx.scale.set(px / this.scale / BLIP_UNIT);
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

  /** Tests: the blip drawn for `owner`, if any. */
  debugBlip(owner: string): Graphics | undefined {
    return this.recs.get(owner)?.gfx;
  }

  destroy(): void {
    this.container.destroy({ children: true });
    this.recs.clear();
  }
}
