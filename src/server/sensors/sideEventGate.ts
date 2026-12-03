/**
 * Sensors B2.6: structure combat events per side (sensors rooms only).
 * Guide: docs/architecture/sensors.md "B2.6 hidden turret events".
 *
 * B2.4 stopped sending a hidden structure's swarm record, aim and targets;
 * its shots, hits and death still went to every client (the client fog only
 * hid their effects). This gate sends them only to the sides that may know:
 * - `laser_fired` whose shooter is a structure (turret beams, drill beams):
 *   withheld from a side its shooter is hidden from;
 * - `damage` on a structure: withheld from a side the structure is hidden from;
 * - `destroy` of a structure: withheld only from a side that neither sees nor
 *   REMEMBERS it (a remembered one's death reaches the side, which keeps the
 *   stale image until the B2.3 list drops it).
 * A hit on a ship (yours included) is never withheld: its `damage` event
 * always reaches you, so a shot from a hidden turret still shows its impact
 * on your hull, but no beam, bolt, shell or muzzle gives the turret away.
 *
 * Cost: one registry read per event (is the id a structure, its entityId);
 * per client, the B2.4 side view (`structureViewFor`, cached per side per
 * beat) and one byte of its verdict table. The except list is a reused
 * array; when nobody is excluded the event is broadcast exactly as before.
 * Switch off: one boolean read, every event goes out unchanged (same call).
 */
import type { Client } from 'colyseus';
import type { DamageEvent, DestroyEvent, LaserFiredEvent } from '../../shared-types/messages.js';
import { SWARM_KIND_STRUCTURE } from '../../shared-types/swarmWireFormat.js';
import type { SideStructureView } from './sideStructureView.js';

/** What the gate reads from the room. */
export interface SideEventHost {
  /** The room's sensors switch. */
  enabled(): boolean;
  /** The recipient side's B2.4 view; undefined with the switch off. */
  viewFor(playerId: string | undefined): SideStructureView | undefined;
  clients(): ArrayLike<Client>;
  playerOf(sessionId: string): string | undefined;
  swarm(): {
    get(id: string): { kind: number; entityId: number } | null | undefined;
    getByEntityId(entityId: number): { kind: number } | null | undefined;
  };
  broadcast(type: string, msg: unknown, options?: { except: Client[] }): void;
}

type Withhold = (v: SideStructureView, entityId: number) => boolean;
const hidesLive: Withhold = (v, e) => v.hidesEntity(e);
const hidesDeath: Withhold = (v, e) => v.hidesDeath(e);

/** `swarm-<n>` → n, else -1. Parsed by hand: no substring per event. */
export function swarmWireEntityId(id: string): number {
  if (id.length <= 6 || !id.startsWith('swarm-')) return -1;
  let n = 0;
  for (let i = 6; i < id.length; i++) {
    const c = id.charCodeAt(i) - 48;
    if (c < 0 || c > 9) return -1;
    n = n * 10 + c;
  }
  return n;
}

export class SideEventGate {
  private readonly except: Client[] = [];
  private readonly opts = { except: this.except };
  /** Events filtered (a structure involved, switch on) and sends withheld. */
  readonly stats = { filtered: 0, withheld: 0 };

  constructor(private readonly h: SideEventHost) {}

  /** A structure record id → its swarm entityId; -1 when not a structure
   *  (or the switch is off). One registry read. */
  structureEntityOf(id: string): number {
    if (!this.h.enabled()) return -1;
    const rec = this.h.swarm().get(id);
    return rec != null && rec.kind === SWARM_KIND_STRUCTURE ? rec.entityId : -1;
  }

  /** May the side playing `playerId` be sent live events of structure `entityId`? */
  hidesFor(entityId: number, playerId: string | undefined): boolean {
    return entityId >= 0 && this.h.viewFor(playerId)?.hidesEntity(entityId) === true;
  }

  laserFired(msg: LaserFiredEvent): void {
    this.send('laser_fired', msg, this.structureEntityOf(msg.shooterId), hidesLive);
  }

  damage(msg: DamageEvent): void {
    this.send('damage', msg, this.wireStructure(msg.targetId), hidesLive);
  }

  destroy(msg: DestroyEvent): void {
    this.send('destroy', msg, this.wireStructure(msg.targetId), hidesDeath);
  }

  /** A `swarm-<n>` wire id that is a structure → n, else -1. */
  private wireStructure(wireId: string): number {
    const n = swarmWireEntityId(wireId);
    if (n < 0) return -1;
    if (!this.h.enabled()) return -1;
    const rec = this.h.swarm().getByEntityId(n);
    return rec != null && rec.kind === SWARM_KIND_STRUCTURE ? n : -1;
  }

  private send(type: string, msg: unknown, entityId: number, withhold: Withhold): void {
    if (entityId < 0) { this.h.broadcast(type, msg); return; }
    this.stats.filtered++;
    const ex = this.except;
    ex.length = 0;
    const clients = this.h.clients();
    for (let i = 0; i < clients.length; i++) {
      const c = clients[i]!;
      const v = this.h.viewFor(this.h.playerOf(c.sessionId));
      if (v !== undefined && withhold(v, entityId)) ex.push(c);
    }
    this.stats.withheld += ex.length;
    if (ex.length === 0) this.h.broadcast(type, msg);
    else this.h.broadcast(type, msg, this.opts);
    ex.length = 0;
  }
}
