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
 *
 * Sensors B1b: the leftover ship and point events (guide: "B1b leftover
 * events"). One rule for all of them: an event names up to two SUBJECTS
 * (ships or structures) and/or a POINT; a side is sent it when it may see
 * at least one subject, or when one of its (or an ally's) eyes covers the
 * point, or when it is the named recipient (`always`). Per event:
 * `warp_in` / `warp_out` (the ship, the warp point; always its pilot),
 * `collision_resolved` (either body), `bot_aggro` (the bot; always its
 * target), `ship_level_up` (the ship), `mine_detonated` (the layer, the
 * ship it hit, the blast), `shell_blast` (the shooter, the blast),
 * `wall_hit` (the wall's post, the hit point), `grid_pulse` (cut per side
 * to the links whose two structures it may see). A `damage` or `destroy`
 * that reaches a side its shooter is hidden from goes out with
 * `shooterId: ''`.
 *
 * Sensors B1d (guide: "B1d leftovers per side"):
 * - `destroy` of a structure a side REMEMBERS but cannot see is held
 *   (`DeferredDeaths`) and sent to that side's clients, shooter blanked, when
 *   its memory learns of the death (`deathLearned`, from the beat); before,
 *   it reached the side at once.
 * - A point event (`pointEvent`: `shell_blast`, `wall_hit`,
 *   `mine_detonated`) reaches a side through a subject only when the side
 *   sees that subject with its EYES (own or allied, or inside an eye now:
 *   `pointSubjectSeen`); a subject seen by radar alone no longer brings the
 *   spot. The event is withheld, never moved: the spot is all it says.
 * Shots from the dark D (guide: "Shots from the dark — slice D"): a
 * `laser_fired` is no longer withheld from a side its shooter is hidden
 * from. The side gets the part of the beam inside its sight (its eyes and
 * its allies', plus `SHOT_SIGHT_MARGIN_U`: `SideStructureView.shotClip`),
 * from the clip's entry point (never the muzzle), the shooter masked as
 * `HIDDEN_SHOOTER` + an anonymous per-side slot (`?<n>`, one per real
 * shooter while it fires, so two hidden beams never share a client entry).
 * A beam cut short of its end is a miss (no target). No part in sight: not
 * sent. Cost per beam event: one clip per hidden-from SIDE (cached across
 * that side's clients), a quadratic per eye in the cells near the beam.
 */
import type { Client } from 'colyseus';
import type { DamageEvent, DestroyEvent, LaserFiredEvent, MissileDetonatedEvent, MissileFiredEvent } from '../../shared-types/messages.js';
import type { GridPulseEvent } from '../../shared-types/messages/gridMessages.js';
import { SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE } from '../../shared-types/swarmWireFormat.js';
import { shooterWireEntityId } from '../../shared-types/sensors/shooterWireId.js';
import { HIDDEN_SHOOTER, SHOT_SIGHT_MARGIN_U } from '../../shared-types/sensors/shotSight.js';
import { newSightSpan } from '../../core/sensors/sightSpan.js';
import { hullPictureId, swarmWireEntityId, type SideStructureView, type ViewHull } from './sideStructureView.js';
import { DeferredDeaths } from './deferredDeaths.js';

export { swarmWireEntityId };

type Except = { except?: Client | Client[] };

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
  broadcast(type: string, msg: unknown, options?: Except): void;
  /** B1: a pilot hull by playerId or ship key (undefined: not a hull). */
  hullOf?(id: string): ViewHull | undefined;
  /** B1b: does an eye of `side` or an ally cover (x, y) at `radius`
   *  (`SensorPicture.sideEyeCovers`)? Absent: never. */
  eyeCovers?(side: string, x: number, y: number, radius: number): boolean;
  /** B1d: does `side` see subject `id` with its eyes (own, allied, or inside
   *  an eye now), not by radar alone (`SensorSubsystem.pointSubjectSeen`)?
   *  Absent: a subject's verdict is enough (the B1b rule). */
  pointSubjectSeen?(side: string, id: string): boolean;
}

const LIVE = false;
const DEATH = true;
const MAX_SUBJECTS = 2;
/** Shots from the dark D: a side's slot table is cleared past this many
 *  shooters (a cleared beam takes a new slot; the old entry times out). */
const MAX_DARK_SLOTS = 64;

export class SideEventGate {
  private readonly except: Client[] = [];
  private readonly blind: Client[] = [];
  private readonly opts = { except: this.except };
  /** The event's subjects, classified once per event: a structure or drone
   *  entityId (`eid`, -1 for a hull), else a hull's picture id and owner. */
  private nSubj = 0;
  private readonly eid = new Int32Array(MAX_SUBJECTS + 1);
  private readonly hullId: string[] = ['', '', ''];
  private readonly hullOwner: string[] = ['', '', ''];
  /** B1d: each subject's id as the event named it (the point rule's eye test). */
  private readonly subjId: string[] = ['', '', ''];
  /** B1d: a point event (`pointEvent`): subjects count only when seen by eye. */
  private spotOnly = false;
  /** B1d: deaths held for sides that remember but cannot see the structure. */
  private readonly held = new DeferredDeaths();
  private heldSide = '';
  /** The event's point (NaN x: none) and its radius. */
  private px = NaN;
  private py = 0;
  private pr = 0;
  /** A recipient (playerId) always sent the event ('' = none). */
  private always = '';
  /** A `damage` / `destroy` shooter is classified into slot MAX_SUBJECTS. */
  private shooter = false;
  /** Grid pulse cut (B1b), reused. */
  private readonly cutFlashed: GridPulseEvent['flashed'] = [];
  private readonly cutPulse: GridPulseEvent = { type: 'grid_pulse', flashed: this.cutFlashed, material: 'minerals' };
  /** Events filtered (a ship, structure or point involved, switch on), sends
   *  withheld, and sends with the shooter blanked (B1b). */
  readonly stats = { filtered: 0, withheld: 0, blanked: 0, clipped: 0 };
  /** B1d: structure deaths held for a remembering side, and held sends delivered (per client). */
  readonly deaths = { held: 0, delivered: 0 };
  /** Shots from the dark D: the clients a beam's shooter is hidden from,
   *  the per-side clip (cached by view for one event), and the masked copy. */
  private dark = false;
  private readonly darkClients: Client[] = [];
  private readonly span = newSightSpan();
  private clipView: SideStructureView | undefined;
  private clipYes = false;
  private readonly darkMsg: LaserFiredEvent = { type: 'laser_fired', shooterId: '', fromX: 0, fromY: 0, toX: 0, toY: 0, hit: false };
  /** Per side: real shooter id → its anonymous slot, and the next slot. */
  private readonly darkSlots = new Map<string, Map<string, string>>();
  private readonly darkNext = new Map<string, number>();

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
    return hull !== undefined && this.h.viewFor(playerId)?.hidesHull(hullPictureId(id, hull), hull.playerId) === true;
  }

  /** Shots from the dark C (the shell hub): is (x, y) inside the sight of
   *  the side playing `playerId` (its eyes or an ally's, plus the margin)?
   *  Switch off: never (no shooter is hidden then). */
  shotInSightFor(playerId: string, x: number, y: number): boolean {
    return this.h.enabled() && this.h.viewFor(playerId)?.shotInSight(x, y) === true;
  }

  laserFired(msg: LaserFiredEvent): void {
    if (!this.begin('laser_fired', msg)) return;
    this.subject(msg.shooterId);
    this.dark = this.nSubj > 0;
    this.dispatch('laser_fired', msg, LIVE);
    this.dark = false;
    if (this.darkClients.length > 0) this.sendDark(msg);
  }

  /** D: each hidden-from client gets its side's clipped, masked beam (or none). */
  private sendDark(msg: LaserFiredEvent): void {
    const cs = this.darkClients, out = this.darkMsg, sp = this.span;
    this.clipView = undefined;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i]!;
      const v = this.h.viewFor(this.h.playerOf(c.sessionId))!;
      if (v !== this.clipView) {
        this.clipView = v;
        this.clipYes = v.shotClip(msg.fromX, msg.fromY, msg.toX, msg.toY, sp);
        if (this.clipYes) {
          out.shooterId = this.darkSlot(v.side, msg.shooterId);
          out.mountId = msg.mountId;
          out.fromX = sp.fromX; out.fromY = sp.fromY; out.toX = sp.toX; out.toY = sp.toY;
          const whole = sp.t1 >= 1;
          out.hit = whole && msg.hit;
          out.targetId = whole ? msg.targetId : undefined;
        }
      }
      if (!this.clipYes) { this.stats.withheld++; continue; }
      c.send('laser_fired', out); // encoded at once: the copy is reused
      this.stats.clipped++;
    }
    cs.length = 0;
    this.clipView = undefined;
  }

  /** D: the anonymous slot id `?<n>` of real shooter `id` for `side`. */
  private darkSlot(side: string, id: string): string {
    let m = this.darkSlots.get(side);
    if (m === undefined) { m = new Map(); this.darkSlots.set(side, m); }
    let slot = m.get(id);
    if (slot === undefined) {
      if (m.size >= MAX_DARK_SLOTS) m.clear();
      const n = this.darkNext.get(side) ?? 0;
      this.darkNext.set(side, n + 1);
      slot = HIDDEN_SHOOTER + n; // a new shooter only, never per event
      m.set(id, slot);
    }
    return slot;
  }

  /** By the target; B1b: the shooter blanked for a side it is hidden from. */
  damage(msg: DamageEvent): void {
    if (this.begin('damage', msg)) { this.subject(msg.targetId); this.shooterOf(msg.shooterId, msg.targetId); this.dispatch('damage', msg, LIVE); }
  }

  destroy(msg: DestroyEvent): void {
    if (this.begin('destroy', msg)) { this.subject(msg.targetId); this.shooterOf(msg.shooterId, msg.targetId); this.dispatch('destroy', msg, DEATH); }
  }

  /** B1: a launch, by its owner (ship or missile turret). */
  missileFired(msg: MissileFiredEvent): void {
    if (this.begin('missile_fired', msg)) { this.subject(msg.ownerId); this.dispatch('missile_fired', msg, LIVE); }
  }

  /** B1: a detonation, by its missile's owner (the event names no owner).
   *  Shots from the dark C: also to a side whose eyes (or an ally's) cover
   *  the blast point plus `SHOT_SIGHT_MARGIN_U`, the same sight that sends
   *  the masked missile in the snapshot, so a missile drawn in sight ends. */
  missileDetonated(msg: MissileDetonatedEvent, ownerId: string | undefined): void {
    if (!this.begin('missile_detonated', msg)) return;
    this.subject(ownerId);
    // Only with a shooter a side can be hidden from: else it goes to all, as before.
    if (this.nSubj > 0) { this.px = msg.x; this.py = msg.y; this.pr = SHOT_SIGHT_MARGIN_U; }
    this.dispatch('missile_detonated', msg, LIVE);
  }

  /**
   * B1b: a point event (`shell_blast`, `wall_hit`, `mine_detonated`): sent
   * to a side that may see subject `a` or `b` (the shooter, the wall's
   * post, the mine's layer or the ship it hit), or whose eyes (or an ally's)
   * cover the blast of `radius` at (x, y).
   */
  pointEvent(type: string, msg: unknown, x: number, y: number, radius: number, a?: string, b?: string): void {
    if (!this.begin(type, msg)) return;
    this.subject(a); this.subject(b);
    this.px = x; this.py = y; this.pr = radius;
    this.spotOnly = true;
    this.dispatch(type, msg, LIVE);
  }

  /**
   * B1d: `side`'s memory has just learned of the death of remembered
   * structure `entityId` (`SensorSubsystem.deathLearned`, on the beat): its
   * held `destroy`, if any, goes to that side's clients now.
   */
  deathLearned(side: string, entityId: number): void {
    this.heldSide = side;
    this.held.learned(side, entityId, this.sendHeld);
  }

  /** Send a held death to every client of `heldSide` (bound once, #14). */
  private readonly sendHeld = (msg: DestroyEvent): void => {
    const clients = this.h.clients();
    for (let i = 0; i < clients.length; i++) {
      const c = clients[i]!;
      if (this.h.viewFor(this.h.playerOf(c.sessionId))?.side !== this.heldSide) continue;
      c.send('destroy', msg);
      this.deaths.delivered++;
    }
  };

  /**
   * B1b: a grid pulse, cut per recipient to the links whose two structures
   * its side may see: all of them, the event as it is; none, withheld; some,
   * a cut copy (reused, encoded at once by `send`).
   */
  gridPulse(msg: GridPulseEvent): void {
    if (!this.begin('grid_pulse', msg)) return;
    this.stats.filtered++;
    const ex = this.except, f = msg.flashed, cut = this.cutFlashed;
    ex.length = 0;
    const clients = this.h.clients();
    for (let i = 0; i < clients.length; i++) {
      const c = clients[i]!;
      const v = this.h.viewFor(this.h.playerOf(c.sessionId));
      if (v === undefined) continue;
      let n = 0;
      for (let k = 0; k < f.length; k++) if (!v.hidesEntity(f[k]![0]) && !v.hidesEntity(f[k]![1])) n++;
      if (n === f.length) continue;
      ex.push(c);
      if (n === 0) { this.stats.withheld++; continue; }
      cut.length = 0;
      for (let k = 0; k < f.length; k++) if (!v.hidesEntity(f[k]![0]) && !v.hidesEntity(f[k]![1])) cut.push(f[k]!);
      this.cutPulse.material = msg.material;
      c.send('grid_pulse', this.cutPulse);
    }
    cut.length = 0;
    this.finish('grid_pulse', msg, undefined);
  }

  /** B1: the generic `broadcast(type, msg)` dep of the fire resolvers, the
   *  shield router and (B1b) every room feature that sends a ship event:
   *  ship events go through the gate, the rest plain. `options.except`
   *  (transit's leaver) is honoured. */
  route(type: string, msg: unknown, options?: Except): void {
    switch (type) {
      case 'laser_fired': this.laserFired(msg as LaserFiredEvent); return;
      case 'damage': this.damage(msg as DamageEvent); return;
      case 'shield': if (this.begin(type, msg, options)) { this.subject((msg as { targetId?: string }).targetId); this.dispatch(type, msg, LIVE, options); } return;
      case 'warp_in': case 'warp_out': {
        // The ship (verdict, or on the spot) or the warp point; always its pilot.
        if (!this.begin(type, msg, options)) return;
        const m = msg as { playerId?: string; x?: number; y?: number };
        this.subject(m.playerId);
        if (typeof m.x === 'number' && typeof m.y === 'number') { this.px = m.x; this.py = m.y; this.pr = 0; }
        this.always = typeof m.playerId === 'string' ? m.playerId : '';
        this.dispatch(type, msg, LIVE, options);
        return;
      }
      case 'collision_resolved': {
        // Either body: a collision involving a side's own ship always reaches it.
        if (!this.begin(type, msg, options)) return;
        const m = msg as { aId?: string; bId?: string };
        this.subject(m.aId); this.subject(m.bId);
        this.dispatch(type, msg, LIVE, options);
        return;
      }
      case 'bot_aggro': {
        // The bot; the pilot it names as its target always gets it.
        if (!this.begin(type, msg, options)) return;
        const m = msg as { botEntityId?: string; targetPlayerId?: string };
        this.subject(m.botEntityId);
        this.always = typeof m.targetPlayerId === 'string' ? m.targetPlayerId : '';
        this.dispatch(type, msg, LIVE, options);
        return;
      }
      case 'ship_level_up':
        if (this.begin(type, msg, options)) { this.subject((msg as { shipInstanceId?: string }).shipInstanceId); this.dispatch(type, msg, LIVE, options); }
        return;
      default: this.plain(type, msg, options);
    }
  }

  /** Reset the subjects; false (and the plain broadcast sent) when the switch is off. */
  private begin(type: string, msg: unknown, options?: Except): boolean {
    if (!this.h.enabled()) { this.plain(type, msg, options); return false; }
    this.nSubj = 0; this.px = NaN; this.always = ''; this.shooter = false; this.spotOnly = false;
    return true;
  }

  private plain(type: string, msg: unknown, options: Except | undefined): void {
    if (options === undefined) this.h.broadcast(type, msg);
    else this.h.broadcast(type, msg, options);
  }

  /** Add subject `id` when it is a structure, a drone or a pilot hull. */
  private subject(id: string | undefined): void {
    if (typeof id === 'string' && id !== '' && this.classify(this.nSubj, id)) this.nSubj++;
  }

  /** B1b: the shooter of a hit, when it is not the target itself. */
  private shooterOf(id: string, targetId: string): void {
    this.shooter = typeof id === 'string' && id !== '' && id !== targetId && this.classify(MAX_SUBJECTS, id);
  }

  /**
   * Classify `id` into slot `k`: a `swarm-<n>` wire id or a record id that
   * is a structure or a drone (`eid`), or a pilot hull (`hull*`). False:
   * nothing a side can be hidden from.
   */
  private classify(k: number, id: string): boolean {
    let n = swarmWireEntityId(id);
    if (n >= 0) {
      const rec = this.h.swarm().getByEntityId(n);
      if (rec == null || (rec.kind !== SWARM_KIND_STRUCTURE && rec.kind !== SWARM_KIND_DRONE)) n = -1;
    } else {
      const rec = this.h.swarm().get(id);
      n = rec != null && (rec.kind === SWARM_KIND_STRUCTURE || rec.kind === SWARM_KIND_DRONE) ? rec.entityId : -1;
    }
    this.eid[k] = n;
    this.subjId[k] = id;
    if (n >= 0) return true;
    const hull = this.h.hullOf?.(id);
    if (hull === undefined) return this.structureBeamId(k, id);
    this.hullId[k] = hullPictureId(id, hull); this.hullOwner[k] = hull.playerId;
    return true;
  }

  /** A structure's beam goes as its bare entity id (`wireBeamShooterId`,
   *  shots from the dark A): read last, after every named id. */
  private structureBeamId(k: number, id: string): boolean {
    const n = id.startsWith('swarm-') ? -1 : shooterWireEntityId(id);
    if (n < 0 || this.h.swarm().getByEntityId(n)?.kind !== SWARM_KIND_STRUCTURE) return false;
    this.eid[k] = n;
    return true;
  }

  private hiddenAt(v: SideStructureView, k: number): boolean {
    const e = this.eid[k]!;
    if (e >= 0) return v.hidesEntity(e);
    return v.hidesHull(this.hullId[k]!, this.hullOwner[k]!);
  }

  /** Withheld from this recipient: not its `always`, every subject hidden,
   *  and the point (if any) outside the side's eyes. */
  private withholds(v: SideStructureView, pid: string | undefined): boolean {
    if (this.always !== '' && pid === this.always) return false;
    if (this.nSubj === 0 && this.px !== this.px) return false; // only a shooter to blank
    for (let k = 0; k < this.nSubj; k++) {
      if (this.hiddenAt(v, k)) continue;
      // B1d: a point event's subject counts only when seen by eye.
      if (!this.spotOnly || this.h.pointSubjectSeen?.(v.side, this.subjId[k]!) !== false) return false;
    }
    return !(this.px === this.px && this.h.eyeCovers?.(v.side, this.px, this.py, this.pr) === true);
  }

  private dispatch(type: string, msg: unknown, death: boolean, options?: Except): void {
    if (this.nSubj === 0 && this.px !== this.px && !this.shooter) { this.plain(type, msg, options); return; }
    this.stats.filtered++;
    const ex = this.except, blind = this.blind;
    ex.length = 0; blind.length = 0;
    const clients = this.h.clients();
    const skip = options?.except;
    for (let i = 0; i < clients.length; i++) {
      const c = clients[i]!;
      if (skip !== undefined && (skip === c || (Array.isArray(skip) && skip.includes(c)))) { ex.push(c); continue; }
      const pid = this.h.playerOf(c.sessionId);
      const v = this.h.viewFor(pid);
      if (v === undefined) continue;
      if (this.withholds(v, pid)) {
        ex.push(c);
        // D: a hidden shooter's beam goes clipped and masked (`sendDark`).
        if (this.dark) { this.darkClients.push(c); continue; }
        this.stats.withheld++;
        // B1d: a structure the side remembers: its death waits for the side's memory.
        if (death && this.eid[0]! >= 0 && v.remembersHidden(this.eid[0]!)) { this.held.hold(this.eid[0]!, msg as DestroyEvent, v.side); this.deaths.held++; }
        continue;
      }
      if (this.shooter && this.hiddenAt(v, MAX_SUBJECTS)) { ex.push(c); blind.push(c); }
    }
    this.finish(type, msg, options);
    if (blind.length === 0) return;
    // B1b: the hit, not the hidden shooter. Encoded at once by `send`, so the
    // message is restored after (no copy).
    const m = msg as { shooterId: string };
    const keep = m.shooterId;
    m.shooterId = '';
    for (let i = 0; i < blind.length; i++) blind[i]!.send(type, msg);
    m.shooterId = keep;
    this.stats.blanked += blind.length;
    blind.length = 0;
  }

  /** Send to everyone not in `except` (the plain call when nobody is). */
  private finish(type: string, msg: unknown, options: Except | undefined): void {
    const ex = this.except;
    if (ex.length === 0) this.plain(type, msg, options);
    else this.h.broadcast(type, msg, this.opts);
    ex.length = 0;
  }
}
