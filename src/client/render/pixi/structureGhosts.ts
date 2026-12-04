/**
 * Sensors S8 (docs/architecture/sensors.md "S8 structure memory"): draws
 * other sides' structures your side does not see now, as they were when last
 * seen. The live sprite of such a structure is hidden (swarmSpriteUpdater +
 * FarZoomIcons); this layer draws the remembered snapshot instead: the
 * structure's own silhouette (`buildStructureGfx`), frozen at the remembered
 * pose, repainted in light greys and dimmed (`staleStructureLook.ts`: a tint
 * of the dark steel art went near-black), the S2 ghost look: dim, grey, still.
 * A blueprint (not built when last seen) is dimmer still. It reads only the
 * memory, so damage, rebuilds and destruction out of sight never show.
 *
 * Owned by FarZoomIcons (the S2 world gate) and updated from its `update`;
 * the container sits IN the ship layer at {@link STRUCTURE_GHOST_Z}: over the
 * deck floor (whose plates drew over it when it sat under the ship layer, the
 * near-invisible ghost bug), under every body. One Graphics per remembered
 * structure, built once (rebuilt only when the remembered kind changes) and
 * swept by generation, so steady state allocates nothing (#14).
 */
import { Container, type Graphics } from 'pixi.js';
import type { RenderMirror } from '../../../core/contracts/IRenderer.js';
import { FOG_GHOST, STALE_STRUCTURE_TINT } from '../../../shared-types/sensors/sensorFog.js';
import type { StructureMemo } from '../../../shared-types/sensors/structureMemory.js';
import { fogOfStructure, newFogLook } from '../../sensors/sensorFogView.js';
import { buildStructureGfx } from './spriteBuilders.js';
import { STALE_GHOST_ALPHA, staleGrey } from './staleStructureLook.js';

export { STALE_STRUCTURE_TINT };
/** A remembered blueprint draws at this share of the stale alpha. */
export const STALE_BLUEPRINT_SHARE = 0.5;
/** zIndex in the ship layer: over the deck floor bands (plates −1.5 … rig
 *  pads −1, `structureDeckZones.ts`), under bodies (0). */
export const STRUCTURE_GHOST_Z = -0.5;

interface GhostRec { gfx: Graphics; kind: string; gen: number }

export class StructureGhostLayer {
  readonly container = new Container({ zIndex: STRUCTURE_GHOST_Z });
  private readonly recs = new Map<number, GhostRec>();
  private readonly look = newFogLook();
  private gen = 0;
  private mirror: RenderMirror | null = null;
  /** Stale images drawn in the last `update` (diagnostic / tests). */
  count = 0;

  private readonly visit = (memo: StructureMemo, id: number): void => {
    if (fogOfStructure(this.mirror!, id, this.look) !== FOG_GHOST) return;
    let rec = this.recs.get(id);
    if (rec !== undefined && rec.kind !== memo.kind) { rec.gfx.destroy(); this.recs.delete(id); rec = undefined; }
    if (rec === undefined) {
      const gfx = buildStructureGfx(memo.kind, memo.radius, 1, undefined, staleGrey);
      this.container.addChild(gfx);
      rec = { gfx, kind: memo.kind, gen: 0 };
      this.recs.set(id, rec);
    }
    rec.gen = this.gen;
    const gfx = rec.gfx;
    gfx.visible = true;
    gfx.alpha = memo.built ? STALE_GHOST_ALPHA : STALE_GHOST_ALPHA * STALE_BLUEPRINT_SHARE;
    gfx.position.set(memo.x, -memo.y);
    gfx.rotation = -memo.angle;
    this.count++;
  };

  /** Once per frame. Switch off, or nothing remembered: draws nothing. */
  update(mirror: RenderMirror): void {
    const g = ++this.gen;
    this.count = 0;
    const t = mirror.sensors === true ? mirror.sensorContacts : undefined;
    if (t !== undefined && t.memory.structures.size > 0) {
      this.mirror = mirror;
      t.memory.structures.forEach(this.visit);
      this.mirror = null;
    }
    if (this.recs.size === this.count) return;
    for (const [id, rec] of this.recs) {
      if (rec.gen === g) continue;
      rec.gfx.destroy();
      this.recs.delete(id);
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
    this.recs.clear();
  }
}
