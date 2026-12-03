/**
 * Military patrols (plan soft-leaping-truffle v4, phase M2). Each garrison
 * flies a small squad of its owner's `patrol-fighter`s round its approaches.
 *
 *  - ROAM: each patrol ship flies the base's four corner waypoints (just
 *    outside its fence) in turn, starting at a different corner, so the squad
 *    spreads round the base.
 *  - ENGAGE: once a second, any pilot within `PATROL_ENGAGE_MARGIN` of the
 *    base's footprint (measured from its outline, so a pilot shooting at a
 *    big base's outer fence counts) who is hostile to its owner (`relationOf`: a hostile act against
 *    the base, or standing below the owner's threshold) is marked hostile to
 *    every patrol ship of that base, through the room's `markBotHostile`
 *    channel (it broadcasts `bot_aggro`). Neutral pilots are left alone; the
 *    drone AI forgets a target that stays away.
 *  - RESPAWN: a lost patrol ship comes back after `PATROL_RESPAWN_MS`. Ships
 *    spawn at their waypoint OUTSIDE the fence: a fence stops every ship and
 *    gates open only for pilots, so a patrol born inside could never leave.
 *
 * The owner's faction rides the snapshot as `drones[].fac` (`factionOf`), so
 * clients tint patrols in their faction's colour; the same attribution counts
 * the ship for its faction on the sector control meter (`liveCounts`).
 *
 *  - ATTACHED SHIPS: a ship another owner spawns and flies (a power's flagship
 *    fleet, `attachShip`) joins the attribution and the ENGAGE rule (pilots
 *    within `ATTACHED_ENGAGE_RANGE` of the ship who are hostile to its owner),
 *    but is never spawned, moved or respawned here. Forgotten once it is gone
 *    from the room.
 *
 *  - FALLEN BASE (capture 4E S5): when the base loses its last Capital it
 *    turns ownerless and its garrison stands down (`watchBaseFalls`): no
 *    respawn, no roaming; surviving ships carry on as attached ships.
 *
 * From stock (F3 S3, `garrisonStock.ts`): an NPC faction's garrison flies
 * only ships it has. A ship to put up (the first, or a respawn) asks for one
 * packed interceptor from the owner's storage (`requestHull`), which a
 * Shipyard on that network readies and launches from its bay
 * (`launchFrom`, through the yard's `launchHull` hook); with no crate or no
 * yard the patrol stays short. On unload the living ships are packed back
 * into the owner's storage (`bankLive`, `bank`), never paid out as money.
 * A garrison that is not from stock (a wild side, the sandbox, test rooms)
 * puts its ships up at its waypoints for free, as before.
 *
 * Not persisted: NPC bases
 * regenerate on boot, and so do their patrols. Room-owned, ticked from the
 * 1 Hz structure pulse; steady state allocates nothing.
 */
import type { FactionId } from '../../shared-types/factions.js';
import { stepRoute } from '../../core/ai/stepRoute.js';
import type { StructureRegistry } from '../structures/StructureRegistry.js';
import { isBuiltCapital } from '../structures/ownerlessBase.js';

export const PATROL_BOT_PREFIX = 'patrol-';
/** Pilots this close to a garrison's footprint can draw its patrol. */
export const PATROL_ENGAGE_MARGIN = 1500;
export const PATROL_RESPAWN_MS = 60_000;
/** How far outside the base's box the waypoints sit. */
export const PATROL_WAYPOINT_MARGIN = 500;
/** A patrol ship this close to its waypoint moves on to the next. */
export const PATROL_ARRIVE = 300;
/** Pilots this close to an attached ship (centre to pose) can draw it. */
export const ATTACHED_ENGAGE_RANGE = 3000;

export interface PatrolHooks {
  spawn(botId: string, x: number, y: number): boolean;
  /** Write a live patrol ship's pose into `out`; false when it is gone. */
  poseOf(botId: string, out: { x: number; y: number }): boolean;
  moveTo(botId: string, x: number, y: number): void;
  /** Mark a patrol ship hostile to a pilot (and tell clients). */
  markHostile(botId: string, playerId: string): void;
  /** Visit every active pilot in the room (id + pose). */
  forEachPilot(cb: (playerId: string, x: number, y: number) => void): void;
  /** The pilot is hostile to this owner (a hostile act, or low standing). */
  isHostileToOwner(playerId: string, owner: string): boolean;
  /** F3 S3: `owner`'s garrison flies only packed stock (asked once per base). */
  fromStock?(owner: string): boolean;
  /** F3 S3: packed patrol hulls already waiting at `owner`'s Shipyards. */
  waitingAtYards?(owner: string): number;
  /** F3 S3: hand one packed patrol hull from `owner`'s storage to a Shipyard;
   *  false (nothing moved) with no crate or no yard with room. */
  requestHull?(owner: string): boolean;
  /** F3 S3: pack one living garrison ship of `quality` back into storage. */
  bank?(owner: string, quality: number): void;
}

/** F3 S3: the packed hull a stock garrison ship is (a patrol fighter flies as
 *  an interceptor's hull). */
export const GARRISON_HULL_KIND = 'interceptor';

/** Where a Shipyard puts a launched hull (`newHullOrigin`'s fields). */
export interface PatrolLaunchPoint { x: number; y: number; parkX: number; parkY: number }

interface Ship {
  id: string;
  leg: number;
  deadAtMs: number;
  /** Spawned at least once (ships first spawn on the first tick: a base can
   *  be seeded before the room can spawn ships). */
  spawned: boolean;
  /** F3 S3: the quality of the hull it flies (packed back with it). */
  quality: number;
}

interface Patrol {
  owner: string;
  faction: FactionId;
  cx: number;
  cy: number;
  /** The base's footprint box. */
  box: { x0: number; x1: number; y0: number; y1: number };
  /** Corner waypoints, game space: x0, y0, x1, y1, ... */
  points: number[];
  ships: Ship[];
  /** F3 S3: ships come only from packed stock through a Shipyard. */
  stock: boolean;
}

export class PatrolSubsystem {
  private readonly patrols: Patrol[] = [];
  private readonly factionById = new Map<string, FactionId>();
  private readonly scratch = { x: 0, y: 0 };
  private currentPatrol: Patrol | null = null;
  /** Attached ships (flown by another owner): id → owner party. */
  private readonly attached = new Map<string, string>();
  private currentAttachedId = '';
  private currentAttachedOwner = '';
  private watchingFalls = false;
  /** The living garrison was banked (the room is going): no more ticks. */
  private banked = false;

  constructor(private readonly h: PatrolHooks) {}

  /**
   * Add a garrison's patrol: `count` ships named `patrol-<tag>-<i>`, flying
   * the corners of `box` (the base's footprint). (cx, cy) is the base centre
   * (the engage range is measured from it).
   */
  addBase(tag: string, owner: string, faction: FactionId, box: { x0: number; x1: number; y0: number; y1: number }, cx: number, cy: number, count: number): void {
    const m = PATROL_WAYPOINT_MARGIN;
    const points = [box.x0 - m, box.y0 - m, box.x1 + m, box.y0 - m, box.x1 + m, box.y1 + m, box.x0 - m, box.y1 + m];
    const stock = this.h.fromStock?.(owner) === true && this.h.requestHull !== undefined;
    const p: Patrol = { owner, faction, cx, cy, box: { ...box }, points, ships: [], stock };
    for (let i = 0; i < count; i++) {
      const id = `${PATROL_BOT_PREFIX}${tag}-${i}`;
      p.ships.push({ id, leg: i % 4, deadAtMs: -Infinity, spawned: false, quality: 0 });
      this.factionById.set(id, faction);
    }
    this.patrols.push(p);
  }

  /** Garrison patrols plus attached ships (the room's gate for `tick` / `factionOf`). */
  get count(): number {
    return this.patrols.length + this.attached.size;
  }

  /**
   * Attribute a ship flown by another owner to `faction` (a power's flagship
   * fleet). `owner` is the party a pilot's hostility is judged against
   * (`npcOwner(faction)`). No spawning, roaming or respawn here.
   */
  attachShip(botId: string, faction: FactionId, owner: string): void {
    this.attached.set(botId, owner);
    this.factionById.set(botId, faction);
  }

  /**
   * Capture 4E (S5) — stand a garrison down when its base falls: once a
   * removed Capital leaves its owner with no built Capital in the room (the
   * base turned ownerless, `ownerlessBase.ts`), that owner's patrols stop.
   * Subscribes once (idempotent); discrete (removals), never per tick.
   */
  watchBaseFalls(structures: Pick<StructureRegistry, 'onChange' | 'all'>): void {
    if (this.watchingFalls) return;
    this.watchingFalls = true;
    structures.onChange((rec, added) => {
      if (added || rec.kind !== 'capital' || !this.patrols.some((p) => p.owner === rec.owner)) return;
      for (const r of structures.all()) if (r.owner === rec.owner && isBuiltCapital(r)) return;
      this.dropBase(rec.owner);
    });
  }

  /** Drop `owner`'s garrison patrols: no respawn, no roaming round the base.
   *  Live ships become attached ships (they still fly for their faction and
   *  answer hostile pilots near them) until they are gone. */
  private dropBase(owner: string): void {
    for (let i = this.patrols.length - 1; i >= 0; i--) {
      const p = this.patrols[i]!;
      if (p.owner !== owner) continue;
      this.patrols.splice(i, 1);
      for (const s of p.ships) {
        if (s.spawned && this.h.poseOf(s.id, this.scratch)) this.attached.set(s.id, owner);
        else this.factionById.delete(s.id);
      }
    }
  }

  /** The faction a patrol ship flies for (undefined if it isn't one). */
  factionOf(botId: string): FactionId | undefined {
    return this.factionById.get(botId);
  }

  isPatrol(botId: string): boolean {
    return this.factionById.has(botId);
  }

  /** A patrol ship was destroyed: it comes back later. */
  onDestroyed(botId: string, nowMs: number): void {
    for (const p of this.patrols) {
      for (const s of p.ships) if (s.id === botId) s.deadAtMs = nowMs;
    }
  }

  /** ~1 Hz: respawn, roam, engage. */
  tick(nowMs: number): void {
    if (this.banked) return;
    for (const p of this.patrols) {
      let need = 0;
      for (const s of p.ships) {
        if (!s.spawned) {
          if (p.stock) need++;
          else this.spawnShip(p, s);
          continue;
        }
        if (!this.h.poseOf(s.id, this.scratch)) {
          if (s.deadAtMs === -Infinity) s.deadAtMs = nowMs;
          if (nowMs - s.deadAtMs >= PATROL_RESPAWN_MS) {
            if (p.stock) need++;
            else this.spawnShip(p, s);
          }
          continue;
        }
        s.leg = stepRoute(p.points, 4, s.leg, this.scratch.x, this.scratch.y, PATROL_ARRIVE);
        this.h.moveTo(s.id, p.points[s.leg * 2]!, p.points[s.leg * 2 + 1]!);
      }
      // F3 S3: ask for the hulls still missing (crates already at a yard count).
      if (need > 0) for (let n = this.h.waitingAtYards?.(p.owner) ?? 0; n < need && this.h.requestHull!(p.owner); n++);
      this.currentPatrol = p;
      this.h.forEachPilot(this.engagePilot);
    }
    this.currentPatrol = null;
    for (const [id, owner] of this.attached) {
      if (!this.h.poseOf(id, this.scratch)) {
        // Gone (destroyed, or moved on under a fresh id): forget it. Deleting
        // the current entry while iterating a Map is safe.
        this.attached.delete(id);
        this.factionById.delete(id);
        continue;
      }
      this.currentAttachedId = id;
      this.currentAttachedOwner = owner;
      this.h.forEachPilot(this.engageAttached);
    }
    this.currentAttachedId = '';
  }

  /** Bound once: mark a hostile pilot near the current attached ship
   *  (its pose is in `scratch`). */
  private readonly engageAttached = (playerId: string, x: number, y: number): void => {
    const dx = x - this.scratch.x, dy = y - this.scratch.y;
    if (dx * dx + dy * dy > ATTACHED_ENGAGE_RANGE * ATTACHED_ENGAGE_RANGE) return;
    if (!this.h.isHostileToOwner(playerId, this.currentAttachedOwner)) return;
    this.h.markHostile(this.currentAttachedId, playerId);
  };

  /** Bound once (no per-tick closure): mark a hostile pilot near the base. */
  private readonly engagePilot = (playerId: string, x: number, y: number): void => {
    const p = this.currentPatrol;
    if (p === null) return;
    const dx = Math.max(p.box.x0 - x, 0, x - p.box.x1);
    const dy = Math.max(p.box.y0 - y, 0, y - p.box.y1);
    if (dx * dx + dy * dy > PATROL_ENGAGE_MARGIN * PATROL_ENGAGE_MARGIN) return;
    if (!this.h.isHostileToOwner(playerId, p.owner)) return;
    for (const s of p.ships) this.h.markHostile(s.id, playerId);
  };

  /**
   * F3 S3: one of `owner`'s Shipyards readied a packed `kind` hull of
   * `quality` for its garrison: put up the first ship that is not flying, on
   * the yard's keel, heading out to its park spot (it takes up its corner on
   * the next tick). False (the yard keeps it, retried next pulse) when no
   * garrison of `owner` is short or the ship can't be placed.
   */
  launchFrom(owner: string, kind: string, quality: number, at: PatrolLaunchPoint): boolean {
    if (this.banked || kind !== GARRISON_HULL_KIND) return false;
    for (const p of this.patrols) {
      if (p.owner !== owner || !p.stock) continue;
      for (const s of p.ships) {
        if (s.spawned && this.h.poseOf(s.id, this.scratch)) continue;
        if (!this.h.spawn(s.id, at.x, at.y)) return false;
        s.spawned = true;
        s.deadAtMs = -Infinity;
        s.quality = quality;
        this.h.moveTo(s.id, at.parkX, at.parkY);
        return true;
      }
    }
    return false;
  }

  /**
   * The room is going (unload or shutdown). F3 S3: pack each stock
   * garrison's living ships back into its owner's storage. Once only; the
   * patrols stop.
   */
  bankLive(): void {
    if (this.banked) return;
    this.banked = true;
    for (const p of this.patrols) {
      if (!p.stock) continue;
      for (const s of p.ships) if (s.spawned && this.h.poseOf(s.id, this.scratch)) this.h.bank?.(p.owner, s.quality);
    }
  }

  /** A garrison not from stock: put the ship up at its waypoint, free. */
  private spawnShip(p: Patrol, s: Ship): void {
    if (this.h.spawn(s.id, p.points[s.leg * 2]!, p.points[s.leg * 2 + 1]!)) {
      s.spawned = true;
      s.deadAtMs = -Infinity;
      this.h.moveTo(s.id, p.points[s.leg * 2]!, p.points[s.leg * 2 + 1]!);
    }
  }
}
