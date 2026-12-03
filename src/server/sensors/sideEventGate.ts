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
 *
 * Sensors B1: SHIPS through the same gate and the same per-side view. A
 * ship's `laser_fired`, `missile_fired` / `missile_detonated` (by the
 * missile's owner, a hidden missile turret's too), and `damage`, `shield`
 * and `destroy` on a ship are withheld from a side the ship is hidden from.
 * Your own ships are never hidden from you, so a hit on them always shows.
 * The room's generic `broadcast` deps of the fire resolvers and the shield
 * router go through `route`. Guide: "B1 ships per side".
 */
import type { Client } from 'colyseus';
import type { DamageEvent, DestroyEvent, LaserFiredEvent, MissileDetonatedEvent, MissileFiredEvent } from '../../shared-types/messages.js';
import { SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE } from '../../shared-types/swarmWireFormat.js';
import { hullPictureId, swarmWireEntityId, type SideStructureView, type ViewHull } from './sideStructureView.js';

export { swarmWireEntityId };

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
  /** B1: a pilot hull by playerId or ship key (undefined: not a hull). */
  hullOf?(id: string): ViewHull | undefined;
}

const LIVE = false;
const DEATH = true;

export class SideEventGate {
  private readonly except: Client[] = [];
  private readonly opts = { except: this.except };
  /** The event's subject, classified once per event (`classify`). */
  private eid = -1;
  private hullId = '';
  private hullOwner = '';
  private hullKind = '';
  /** Events filtered (a structure or ship involved, switch on) and sends withheld. */
  readonly stats = { filtered: 0, withheld: 0 };

  constructor(private readonly h: SideEventHost) {}

  /** A structure record id → its swarm entityId; -1 when not a structure
   *  (or the switch is off). One registry read. */
  structureEntityOf(id: string): number {
    if (!this.h.enabled()) return -1;
    const rec = this.h.swarm().get(id);
    return rec != null && rec.kind === SWARM_KIND_STRUCTURE ? rec.entityId : -1;
  }

  /** B1: a shooter's swarm entityId when it is a structure or a drone (its
   *  verdict is one byte); -1 otherwise or with the switch off. */
  shooterEntityOf(id: string): number {
    if (!this.h.enabled()) return -1;
    const rec = this.h.swarm().get(id);
    return rec != null && (rec.kind === SWARM_KIND_STRUCTURE || rec.kind === SWARM_KIND_DRONE) ? rec.entityId : -1;
  }

  /** May the side playing `playerId` be sent live events of structure (or, B1, drone) `entityId`? */
  hidesFor(entityId: number, playerId: string | undefined): boolean {
    return entityId >= 0 && this.h.viewFor(playerId)?.hidesEntity(entityId) === true;
  }

  /** B1: is pilot hull `id`'s shot hidden from the side playing `playerId`? Switch off: never. */
  hidesHullFor(id: string, playerId: string | undefined): boolean {
    if (!this.h.enabled()) return false;
    const hull = this.h.hullOf?.(id);
    return hull !== undefined && this.h.viewFor(playerId)?.hidesHull(hullPictureId(id, hull), hull.playerId, hull.kind) === true;
  }

  laserFired(msg: LaserFiredEvent): void {
    this.send('laser_fired', msg, this.classify(msg.shooterId), LIVE);
  }

  damage(msg: DamageEvent): void {
    this.send('damage', msg, this.classify(msg.targetId), LIVE);
  }

  destroy(msg: DestroyEvent): void {
    this.send('destroy', msg, this.classify(msg.targetId), DEATH);
  }

  /** B1: a launch, by its owner (ship or missile turret). */
  missileFired(msg: MissileFiredEvent): void {
    this.send('missile_fired', msg, this.classify(msg.ownerId), LIVE);
  }

  /** B1: a detonation, by its missile's owner (the event names no owner). */
  missileDetonated(msg: MissileDetonatedEvent, ownerId: string | undefined): void {
    this.send('missile_detonated', msg, ownerId !== undefined && this.classify(ownerId), LIVE);
  }

  /** B1: the generic `broadcast(type, msg)` dep of the fire resolvers and the
   *  shield router: their ship events go through the gate, the rest plain. */
  route(type: string, msg: unknown): void {
    if (type === 'laser_fired') this.laserFired(msg as LaserFiredEvent);
    else if (type === 'damage') this.damage(msg as DamageEvent);
    else if (type === 'shield') this.send(type, msg, this.classify((msg as { targetId: string }).targetId), LIVE);
    else this.h.broadcast(type, msg);
  }

  /**
   * Classify the event's subject once: a `swarm-<n>` wire id or a record id
   * that is a structure or a drone (`eid`), or a pilot hull (`hull*`).
   * False: nothing a side can be hidden from (or the switch is off).
   */
  private classify(id: string): boolean {
    if (!this.h.enabled()) return false;
    let n = swarmWireEntityId(id);
    if (n >= 0) {
      const rec = this.h.swarm().getByEntityId(n);
      if (rec == null || (rec.kind !== SWARM_KIND_STRUCTURE && rec.kind !== SWARM_KIND_DRONE)) n = -1;
    } else {
      const rec = this.h.swarm().get(id);
      n = rec != null && (rec.kind === SWARM_KIND_STRUCTURE || rec.kind === SWARM_KIND_DRONE) ? rec.entityId : -1;
    }
    this.eid = n;
    if (n >= 0) return true;
    const hull = this.h.hullOf?.(id);
    if (hull === undefined) return false;
    this.hullId = hullPictureId(id, hull); this.hullOwner = hull.playerId; this.hullKind = hull.kind;
    return true;
  }

  private withholds(v: SideStructureView, death: boolean): boolean {
    const e = this.eid;
    if (e >= 0) return death ? v.hidesDeath(e) : v.hidesEntity(e);
    return v.hidesHull(this.hullId, this.hullOwner, this.hullKind);
  }

  private send(type: string, msg: unknown, gated: boolean, death: boolean): void {
    if (!gated) { this.h.broadcast(type, msg); return; }
    this.stats.filtered++;
    const ex = this.except;
    ex.length = 0;
    const clients = this.h.clients();
    for (let i = 0; i < clients.length; i++) {
      const c = clients[i]!;
      const v = this.h.viewFor(this.h.playerOf(c.sessionId));
      if (v !== undefined && this.withholds(v, death)) ex.push(c);
    }
    this.stats.withheld += ex.length;
    if (ex.length === 0) this.h.broadcast(type, msg);
    else this.h.broadcast(type, msg, this.opts);
    ex.length = 0;
  }
}
