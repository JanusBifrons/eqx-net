/**
 * Sensors S8: the structures the connector web may draw LIVE. Another side's
 * structure you do not see now draws only as its remembered snapshot
 * (`StructureGhostLayer`), so nothing driven by its live row (cables and idle
 * edges, fence beams and walls, range rings, flow pulses, turret aim lines,
 * mining beams, build / power bars) may show. `ConnectorRenderer` walks this
 * view instead of `mirror.structures`: one gate (`fogOfStructure`) for every
 * line it draws. An edge or wall draws only when BOTH ends are in the view
 * (the walls' visitor already needs the other row; edge loops check `has`).
 *
 * Sensors off (or no contact table yet): the mirror's own map, untouched.
 * On: a kept Map synced in place each frame (set / delete only, never
 * `clear`, which re-allocates the table in V8), so steady state allocates
 * nothing (#14). Rows are the mirror's own objects, so field changes show at
 * once. Guide: docs/architecture/sensors.md "S8 structure memory".
 */
import type { RenderMirror, StructureRenderState } from '@core/contracts/IRenderer';
import { FOG_LIVE } from '@shared-types/sensors/sensorFog';
import { fogOfStructure, newFogLook } from './sensorFogView';

export class LiveStructureView {
  private readonly live = new Map<number, StructureRenderState>();
  private readonly look = newFogLook();
  private mirror: RenderMirror | null = null;
  private src: ReadonlyMap<number, StructureRenderState> | null = null;
  private readonly addFn = (st: StructureRenderState, id: number): void => {
    if (fogOfStructure(this.mirror!, id, this.look) === FOG_LIVE) {
      if (this.live.get(id) !== st) this.live.set(id, st);
    } else if (this.live.has(id)) this.live.delete(id);
  };
  private readonly pruneFn = (_st: StructureRenderState, id: number): void => {
    if (!this.src!.has(id)) this.live.delete(id);
  };

  /** The structures to draw live this frame (see the file note). */
  of(mirror: RenderMirror): ReadonlyMap<number, StructureRenderState> | undefined {
    const s = mirror.structures;
    if (s === undefined || mirror.sensors !== true || mirror.sensorContacts === undefined) return s;
    this.mirror = mirror;
    this.src = s;
    s.forEach(this.addFn);
    this.live.forEach(this.pruneFn);
    this.mirror = null;
    this.src = null;
    return this.live;
  }
}
