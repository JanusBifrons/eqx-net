/**
 * Two-layer shield/hull damage + regen routing.
 *
 * Owns the swarm-side shield/hull state stores:
 *   - `swarmHealth` (hull per drone — asteroids absent: immune)
 *   - `swarmShield` (current shield pool per drone)
 *   - `swarmShieldLastDmg` (last-damage tick → drives regen delay)
 *
 * Plus the three layered-damage methods extracted from SectorRoom:
 *   - `damageShipLayered`  — Colyseus ShipState (active + lingering hulls)
 *   - `damageSwarmLayered` — drone records (asteroids → null = immune)
 *   - `tickShieldRegen`    — per-update regen pass for both ships + drones
 *
 * Composes the pure `ShieldHull` core (`applyLayeredDamage` + `regenStep`)
 * with the room's broadcast / bus / worker postMessage seams via injected
 * callbacks. The 0-cross / restore wire decisions stay here so the room
 * stays the orchestrator.
 *
 * Extracted from SectorRoom (commit 21 partial; src/server/CLAUDE.md
 * "Shield/Hull + ramming" section).
 */

import {
  applyLayeredDamage,
  regenStep,
  type LayerMul,
  type ShieldHullState,
  type ShieldRegenParams,
} from '../../core/combat/ShieldHull.js';
import {
  DEFAULT_SHIP_KIND,
  getShipKind,
  type ShipKindId,
} from '../../shared-types/shipKinds.js';
import { effectiveShipShieldMax } from '../../core/leveling/shipStats.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { auditEvent } from '../audit/GameplayAuditLog.js';
import {
  droneMaxHealthOf,
  getDroneShieldMax,
} from './droneKindHelpers.js';

/** Pose-core kind byte for a structure (vs drone=1, asteroid=0). */
const SWARM_KIND_STRUCTURE = 2;

/**
 * Resolve a swarm record's (shieldMax, hullMax) from its OWN catalogue —
 * generic optional shield (D3). A structure (kind 2) reads the STRUCTURE
 * catalogue (its `shipKind` byte is a structure subtype); everything else
 * (drones, kind 1) reads the ship catalogue. A structure with no `shieldMax`
 * ⇒ shieldMax 0 ⇒ shieldless.
 *
 * This replaces the old unconditional `getDroneShieldMax(rec.shipKind)` which,
 * for a structure subtype like `'capital'`, fell through `getShipKind` to the
 * FIGHTER default — giving the structure a phantom 90-pt shield, a fighter
 * `hullMax` (~90, not the capital's 5000), and a shield-break that posted
 * `SET_HULL_EXPOSED` and corrupted the collider into a tiny fighter shape (the
 * "fly into a capital after damaging it").
 */
function resolveSwarmShieldHull(rec: SwarmDamageTarget): { shieldMax: number; hullMax: number } {
  if (rec.kind === SWARM_KIND_STRUCTURE) {
    const k = getStructureKind(rec.shipKind ?? undefined);
    return { shieldMax: k.shieldMax ?? 0, hullMax: k.maxHealth };
  }
  return { shieldMax: getDroneShieldMax(rec.shipKind), hullMax: droneMaxHealthOf(rec) ?? 40 };
}

/** `resolveSwarmShieldHull`'s shield max alone, allocation-free (#14). */
function swarmShieldMax(rec: SwarmDamageTarget): number {
  if (rec.kind === SWARM_KIND_STRUCTURE) return getStructureKind(rec.shipKind ?? undefined).shieldMax ?? 0;
  return getDroneShieldMax(rec.shipKind);
}
import type { DamageEvent, ShieldEventMessage } from '../../shared-types/messages.js';
import type { Bus } from '../../core/events/Bus.js';
import type { MapSchema } from '@colyseus/schema';
import type { ShipState } from './schema/SectorState.js';
import type { WorkerCmd } from './PhysicsWorkerProxy.js';
import { isPilotedActive } from '../../core/entity/shipLiveness.js';

/** Result of a layered damage application (ship or drone). */
export interface LayeredDamageResult {
  newShield: number;
  shieldMax: number;
  hullMax: number;
  hitLayer: 'shield' | 'hull';
}

/** The swarm-record shape the router mutates (subset of SwarmEntityRecord). */
export interface SwarmDamageTarget {
  id: string;
  entityId: number;
  /** Pose-core kind byte (0 asteroid, 1 drone, 2 structure) — selects which
   *  catalogue resolves the shield/hull (generic optional shield). The full
   *  SwarmEntityRecord always carries it; absent ⇒ treated as a drone. */
  kind?: number;
  /** For kind 1 this is a ship-kind id; for kind 2 it is a STRUCTURE subtype
   *  id (the shared `shipKind` byte). Resolve via the kind-appropriate
   *  catalogue — never cross-resolve. */
  shipKind?: ShipKindId | null;
  shieldDown?: boolean;
  /** P4a — an elite's boosted hull max (see `droneMaxHealthOf`). */
  elite?: { maxHealth: number };
}

/** Narrow view of swarmRegistry — only `get(id)` is needed for regen.
 *  Returns null when the id is not present (matches SwarmEntityRegistry).
 *  `kind` is the pose-core kind (0 asteroid / 1 drone / 2 structure) — only
 *  drones (1) have a shield layer, so the regen pass gates on it. */
export interface SwarmLookup {
  get(id: string): {
    kind?: number;
    shipKind?: ShipKindId | null;
    entityId?: number;
    shieldDown?: boolean;
    /** P4a — an elite's boosted hull max (see `droneMaxHealthOf`). */
    elite?: { maxHealth: number };
  } | null | undefined;
}

export interface ShieldHullRouterDeps {
  /** Current authoritative server tick. */
  serverTick: () => number;
  /** State.ships (regen iterates active ships; lingering hulls are not active). */
  shipsMap: MapSchema<ShipState>;
  /** Lookup for the swarm-side regen pass. */
  swarmRegistry: SwarmLookup;
  /** Event bus — emit SHIELD_BROKEN / SHIELD_RESTORED on transitions. */
  bus: Bus;
  /** Server log event sink — diagnostic capture stream. */
  serverLogEvent: (tag: string, data: Record<string, unknown>) => void;
  /** Typed postMessage facade — used for SET_HULL_EXPOSED collider swap. */
  postToWorker: (cmd: WorkerCmd) => void;
  /** Broadcast a shield event to every client (regen anchor messages), or the
   *  0-damage `damage` state carrier for a pilot-lowered shield's 0-cross. */
  broadcast: (type: 'shield' | 'damage', msg: ShieldEventMessage | DamageEvent) => void;
}

export class ShieldHullRouter {
  /** Per-swarm-entity health. Drones are killable; asteroids absent. */
  readonly swarmHealth = new Map<string, number>();
  /** Per-drone shield pool (mirrors swarmHealth; cleared in evictSwarmEntity). */
  readonly swarmShield = new Map<string, number>();
  /** Per-drone last-damage tick (drives regen delay). */
  readonly swarmShieldLastDmg = new Map<string, number>();

  /** Scratch for the lowered-shield 0-damage state carrier. */
  private readonly _loweredEvt: DamageEvent = {
    type: 'damage', targetId: '', damage: 0, newHealth: 0, shooterId: '',
    newShield: 0, shieldMax: 0, hullMax: 0, hitLayer: 'shield',
  };

  constructor(private readonly deps: ShieldHullRouterDeps) {}

  /**
   * Shield→hull layered damage for a schema ShipState (active or
   * lingering). Mutates ship.health (hull) + ship.shield +
   * shieldLastDamageTick. On the 0-cross-down: emit SHIELD_BROKEN +
   * post SET_HULL_EXPOSED (when a workerBodyId is provided). `layerMul`
   * scales the hit per layer (a weapon's target factors); absent ⇒ ×1.
   */
  damageShipLayered(
    ship: ShipState,
    damage: number,
    workerBodyId: string | null,
    layerMul?: LayerMul,
  ): LayeredDamageResult {
    const d = this.deps;
    const kind = getShipKind(ship.kind);
    const state: ShieldHullState = {
      shield: ship.shield,
      hull: ship.health,
      lastDamageTick: ship.shieldLastDamageTick,
    };
    const r = applyLayeredDamage(state, damage, d.serverTick(), layerMul);
    ship.shield = state.shield;
    ship.health = state.hull;
    ship.shieldLastDamageTick = state.lastDamageTick;
    if (r.brokeThisHit) {
      d.bus.emit('SHIELD_BROKEN', { type: 'SHIELD_BROKEN', entityId: ship.shipInstanceId });
      d.serverLogEvent('shield_broken', { entityId: ship.shipInstanceId, kindId: ship.kind, tick: d.serverTick() });
      // Audit (player ships only — structures are shieldless; drone breaks are
      // combat noise). `owner` is the pilot, so a player can filter "my" breaks.
      auditEvent({ event: 'shield_broken', entityId: ship.shipInstanceId, owner: ship.playerId });
      if (workerBodyId !== null) {
        d.postToWorker({ type: 'SET_HULL_EXPOSED', id: workerBodyId, exposed: true, kindId: ship.kind, tick: d.serverTick() });
      }
    }
    // hullMax stays ship.maxHealth (schema): hull behaves exactly as
    // today ("hull works as health does currently") — and ship.maxHealth is
    // already seeded with the maxHull upgrade at the spawn/restore sites, so the
    // client's hull bar divides by the upgraded max. shieldMax is the kind base
    // scaled by the per-instance shield upgrade (review must-fix #1) so the
    // DamageEvent.shieldMax the client divides by reflects the upgrade too.
    const shieldMax = effectiveShipShieldMax(kind.shieldMax, ship.statAlloc);
    return { newShield: state.shield, shieldMax, hullMax: ship.maxHealth, hitLayer: r.hitLayer };
  }

  /**
   * The pilot drops (`lowered`) or raises their ship's shields (`set_shields`;
   * any pilot, player or AI: ships, not NPCs). No second shield state: lowering
   * takes the shield to 0 through the same break path a hit takes
   * (SHIELD_BROKEN, hull-exposed collider, a 0-damage `damage` state carrier
   * so every client flips its shieldDown bit) and starts the regen delay;
   * `shieldsLowered` only holds regen. Raising releases the hold: regen then
   * follows the normal rule (`shieldRegenDelayTicks` after the last damage or
   * the lowering), so a broken shield can't skip its recovery. ACTIVE hulls
   * only (#17): a parked hull keeps its shield state. Idempotent.
   */
  setShipShieldsLowered(ship: ShipState, lowered: boolean): void {
    if (!isPilotedActive(ship) || ship.shieldsLowered === lowered) return;
    ship.shieldsLowered = lowered;
    if (!lowered || ship.shield <= 0) return;
    const d = this.deps;
    const t = d.serverTick();
    ship.shield = 0;
    ship.shieldLastDamageTick = t;
    d.bus.emit('SHIELD_BROKEN', { type: 'SHIELD_BROKEN', entityId: ship.shipInstanceId });
    d.serverLogEvent('shield_lowered', { entityId: ship.shipInstanceId, tick: t });
    d.postToWorker({ type: 'SET_HULL_EXPOSED', id: ship.playerId, exposed: true, kindId: ship.kind, tick: t });
    const evt = this._loweredEvt; // reused (#14): the broadcast serialises it at once
    evt.targetId = ship.playerId;
    evt.newHealth = ship.health;
    evt.shieldMax = effectiveShipShieldMax(getShipKind(ship.kind).shieldMax, ship.statAlloc);
    evt.hullMax = ship.maxHealth;
    d.broadcast('damage', evt);
  }

  /** True when a hit on `rec` would land on a raised shield (the layer
   *  `damageSwarmLayered` picks), read without applying anything. */
  swarmShieldRaised(rec: SwarmDamageTarget): boolean {
    const shieldMax = swarmShieldMax(rec);
    return shieldMax > 0 && (this.swarmShield.get(rec.id) ?? shieldMax) > 0;
  }

  /**
   * Shield→hull layered damage for a swarm drone. State lives in
   * swarmShield / swarmShieldLastDmg (here); hull in swarmHealth.
   * Returns null for asteroids (immune — no swarmHealth entry).
   *
   * On the 0-cross-down: flip `rec.shieldDown=true` AND post
   * SET_HULL_EXPOSED. The drone wire bit + collider swap shipped in
   * Phase 6. `layerMul` as in `damageShipLayered` (a shieldless entity
   * takes the hull factor).
   */
  damageSwarmLayered(
    rec: SwarmDamageTarget,
    damage: number,
    layerMul?: LayerMul,
  ): LayeredDamageResult | null {
    const d = this.deps;
    const hull0 = this.swarmHealth.get(rec.id);
    if (hull0 === undefined) return null;
    // Resolve from the entity's OWN catalogue (generic optional shield). See
    // resolveSwarmShieldHull — this is what stops a structure borrowing a
    // fighter shield + the collider-corruption SET_HULL_EXPOSED on break.
    const { shieldMax, hullMax } = resolveSwarmShieldHull(rec);
    if (shieldMax <= 0) {
      // SHIELDLESS kind (every structure today): hull-only. Drain hull
      // directly; do NOT create a swarmShield entry (the regen pass would
      // otherwise resurrect a shield) and NEVER post SET_HULL_EXPOSED — so the
      // collider stays the spawned hull and can't be swapped/shrunk.
      // A weapon factor that zeroes the hit leaves the entity untouched.
      if (layerMul !== undefined && !(damage * layerMul.hull > 0)) {
        return { newShield: 0, shieldMax: 0, hullMax, hitLayer: 'hull' };
      }
      const newHull = Math.max(0, hull0 - (layerMul === undefined ? damage : damage * layerMul.hull));
      this.swarmHealth.set(rec.id, newHull);
      this.swarmShieldLastDmg.set(rec.id, d.serverTick());
      return { newShield: 0, shieldMax: 0, hullMax, hitLayer: 'hull' };
    }
    const state: ShieldHullState = {
      shield: this.swarmShield.get(rec.id) ?? shieldMax,
      hull: hull0,
      lastDamageTick: this.swarmShieldLastDmg.get(rec.id) ?? d.serverTick(),
    };
    const r = applyLayeredDamage(state, damage, d.serverTick(), layerMul);
    this.swarmShield.set(rec.id, state.shield);
    this.swarmShieldLastDmg.set(rec.id, state.lastDamageTick);
    this.swarmHealth.set(rec.id, state.hull);
    if (r.brokeThisHit) {
      d.bus.emit('SHIELD_BROKEN', { type: 'SHIELD_BROKEN', entityId: `swarm-${rec.entityId}` });
      d.serverLogEvent('shield_broken', { entityId: `swarm-${rec.entityId}`, tick: d.serverTick() });
      rec.shieldDown = true;
      d.postToWorker({ type: 'SET_HULL_EXPOSED', id: rec.id, exposed: true, kindId: rec.shipKind ?? DEFAULT_SHIP_KIND, tick: d.serverTick() });
    }
    return { newShield: state.shield, shieldMax, hullMax, hitLayer: r.hitLayer };
  }

  /**
   * Halo shield regen — one cheap pass per update(). Full-shield
   * entities skip with two comparisons (no allocation). On the
   * 0-cross-up an active player ship swaps its collider back to the
   * cheap circle and SHIELD_RESTORED fires. Drone regen is server-side
   * only on the worker-body side (collider swap); the discrete regen-
   * ramp broadcast is reserved for active player ships.
   */
  /** Reused regen params for a multi-tick catch-up pass (#14). */
  private readonly regenScratch: ShieldRegenParams = { shieldMax: 0, shieldRegenDelayTicks: 0, shieldRegenRate: 0 };

  /**
   * Empty-sectors S4b: the sector slept `sleptGameMs` of game time while its
   * server tick stood still. Every last-damage tick moves back by the slept
   * ticks (the regen delay counts the sleep), then one pass regenerates what
   * those ticks would have, exactly as tick-by-tick regen would.
   */
  catchUpShieldRegen(sleptGameMs: number): void {
    const slept = Math.floor((sleptGameMs * 60) / 1000);
    if (!(slept > 0)) return;
    for (const [, ship] of this.deps.shipsMap) ship.shieldLastDamageTick -= slept;
    for (const [id, last] of this.swarmShieldLastDmg) this.swarmShieldLastDmg.set(id, last - slept);
    this.regenPass(slept);
  }

  /** `kind` for one tick; else its rate × the ticks of the last `steps`
   *  that were past the regen delay (`sinceDamage` = ticks since damage). */
  private regenParams(kind: ShieldRegenParams, steps: number, sinceDamage: number): ShieldRegenParams {
    if (steps === 1) return kind;
    const p = this.regenScratch;
    p.shieldMax = kind.shieldMax;
    p.shieldRegenDelayTicks = kind.shieldRegenDelayTicks;
    p.shieldRegenRate = kind.shieldRegenRate * Math.min(steps, sinceDamage - kind.shieldRegenDelayTicks + 1);
    return p;
  }

  tickShieldRegen(): void {
    this.regenPass(1);
  }

  /** One regen pass worth `steps` ticks (1 = the normal per-update pass). */
  private regenPass(steps: number): void {
    const d = this.deps;
    const t = d.serverTick();
    for (const [, ship] of d.shipsMap) {
      // Covers ACTIVE hulls only (invariant #17, campaign 2.2). A LINGERING
      // hull keeps the shield it parked with and does NOT regenerate: the
      // collider restore + broadcast below are isActive-gated, so regen for
      // a parked hull produced an INVISIBLE shield the physics body didn't
      // have (the "lingering ships still have shields, but it's not
      // visible" playtest family). Regen resumes when the hull is reclaimed.
      if (!isPilotedActive(ship)) continue;
      if (ship.shieldsLowered) continue; // the pilot dropped them: no regen until raised
      const kind = getShipKind(ship.kind);
      // Effective shield cap = kind base × per-instance shield upgrade (review
      // must-fix #1). The regen cap, the 0-cross-up restore broadcast, and the
      // regen-complete broadcast all read THIS value so an upgraded ship
      // regenerates to + reports its larger shield pool.
      const effShieldMax = effectiveShipShieldMax(kind.shieldMax, ship.statAlloc);
      if (ship.shield >= effShieldMax) continue;
      if (t - ship.shieldLastDamageTick < kind.shieldRegenDelayTicks) continue;
      const state: ShieldHullState = {
        shield: ship.shield,
        hull: ship.health,
        lastDamageTick: ship.shieldLastDamageTick,
      };
      const r = regenStep(state, this.regenParams(kind, steps, t - ship.shieldLastDamageTick), t, effShieldMax);
      if (!r.regenerated) continue;
      ship.shield = state.shield;
      if (r.restoredThisStep) {
        d.bus.emit('SHIELD_RESTORED', { type: 'SHIELD_RESTORED', entityId: ship.shipInstanceId });
        d.serverLogEvent('shield_restored', { entityId: ship.shipInstanceId, tick: t });
        if (ship.isActive) {
          d.postToWorker({ type: 'SET_HULL_EXPOSED', id: ship.playerId, exposed: false, kindId: ship.kind, tick: t });
          // Discrete client anchor: regen began. The client tweens the
          // bar from here to shieldMax over the known regen duration —
          // the ramp itself is never streamed (locked: no continuous
          // shield traffic). Lingering hulls' owners aren't connected,
          // so only active player ships broadcast.
          d.broadcast('shield', { type: 'shield', targetId: ship.playerId, shield: ship.shield, shieldMax: effShieldMax, phase: 'restored', tick: t });
        }
      }
      if (r.regenComplete && ship.isActive) {
        d.broadcast('shield', { type: 'shield', targetId: ship.playerId, shield: effShieldMax, shieldMax: effShieldMax, phase: 'regen_complete', tick: t });
      }
    }
    for (const [id, shieldVal] of this.swarmShield) {
      const rec = d.swarmRegistry.get(id);
      if (!rec) continue;
      // Resolve the entry's shield pool from its OWN catalogue (mirrors
      // `resolveSwarmShieldHull`): a structure (kind 2) reads `getStructureKind`
      // — shieldless ⇒ 0 ⇒ it skips on the next line — NOT the forgiving
      // `getDroneShieldMax`/`getShipKind` FIGHTER fallback, which used to regen a
      // phantom fighter shield on a DAMAGED structure + post SET_HULL_EXPOSED,
      // corrupting its collider to a ~12u fighter hull (the unified-entity-hull
      // "fly into a capital" bug; shield-fence pylons are the first structures
      // the AI actively shoots, which surfaced it in the regen path).
      const sMax = rec.kind === 2
        ? (getStructureKind(rec.shipKind ?? undefined).shieldMax ?? 0)
        : getDroneShieldMax(rec.shipKind);
      if (shieldVal >= sMax) continue;
      const hull = this.swarmHealth.get(id);
      if (hull === undefined || hull <= 0) continue;
      const dkind = getShipKind(rec.shipKind);
      if (t - (this.swarmShieldLastDmg.get(id) ?? t) < dkind.shieldRegenDelayTicks) continue;
      const state: ShieldHullState = { shield: shieldVal, hull, lastDamageTick: this.swarmShieldLastDmg.get(id) ?? t };
      const r = regenStep(state, this.regenParams(dkind, steps, t - state.lastDamageTick), t);
      if (r.regenerated) this.swarmShield.set(id, state.shield);
      if (r.restoredThisStep) {
        d.serverLogEvent('shield_restored', { entityId: `swarm-${(rec as { entityId?: number }).entityId ?? -1}`, tick: t });
        (rec as { shieldDown?: boolean }).shieldDown = false;
        d.postToWorker({ type: 'SET_HULL_EXPOSED', id, exposed: false, kindId: rec.shipKind ?? DEFAULT_SHIP_KIND, tick: t });
      }
    }
  }
}
