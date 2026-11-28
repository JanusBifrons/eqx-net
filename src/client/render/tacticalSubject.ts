/**
 * Tactical overlay slice 4: the ship the tactical overlay is drawn round
 * (stencils and aim wedges by `AimFeedbackRenderer.updateTactical`; its aim lines hidden by
 * `MountVisualManager.setTacticalShip`). `view` is set from the main thread
 * (`IRenderer.setTactical`: the control mode whose Tactical switch is on, or
 * null); the subject is resolved in the renderer each frame because the
 * Command focus lives there (`rendererCommandRouting._focusId`).
 *
 * Fly: the local ship. Command: the focus when it is a ship: any
 * `mirror.ships` entry (own, fleet, another player) or a swarm SHIP
 * (`swarm-<id>`, kind 1: an NPC hull). Structures, rocks and gone ids: none.
 * Keys are sprite keys (the mount-cluster keys too). Allocation-free per
 * frame: the swarm id is parsed only when the raw id changes.
 */
import type { RenderMirror } from '@core/contracts/IRenderer';

/** A view with its own Tactical switch, or null (off / Build). */
export type TacticalViewOn = 'fly' | 'command' | null;

const SWARM_PREFIX = 'swarm-';

export class TacticalSubject {
  /** Set by `IRenderer.setTactical` (stored: it can arrive before `init`). */
  view: TacticalViewOn = null;
  /** This frame's subject sprite key, or null. */
  key: string | null = null;
  /** The subject's swarm entity id when it is an NPC hull, else -1. */
  swarmId = -1;
  private raw: string | null = null;
  private rawSwarm = -1;

  /** Resolve this frame's subject (`focusId`: the Command focus). */
  resolve(mirror: RenderMirror, focusId: string | null): string | null {
    const raw = this.view === 'fly' ? mirror.localPlayerId ?? null : this.view === 'command' ? focusId : null;
    if (raw !== this.raw) {
      this.raw = raw;
      this.rawSwarm = raw !== null && raw.startsWith(SWARM_PREFIX) ? Number(raw.slice(SWARM_PREFIX.length)) : -1;
      if (!Number.isInteger(this.rawSwarm)) this.rawSwarm = -1;
    }
    let ok = false;
    if (raw !== null) {
      if (this.rawSwarm >= 0) {
        const e = mirror.swarm?.get(this.rawSwarm);
        ok = e !== undefined && e.kind === 1 && !!e.shipKind;
      } else {
        ok = mirror.ships.has(raw);
      }
    }
    this.key = ok ? raw : null;
    this.swarmId = ok ? this.rawSwarm : -1;
    return this.key;
  }
}
