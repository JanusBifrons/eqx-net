import type { MissileWeaponId } from '../../shared-types/messages/missileMessages.js';
export interface BusEventPayloads {
  SHIP_SPAWNED: { type: 'SHIP_SPAWNED'; playerId: string; x: number; y: number };
  SHIP_DESPAWNED: { type: 'SHIP_DESPAWNED'; playerId: string };
  SHIP_INPUT_APPLIED: { type: 'SHIP_INPUT_APPLIED'; playerId: string; tick: number };
  LASER_FIRED: { type: 'LASER_FIRED'; shooterId: string; x: number; y: number; angle: number };
  PLAYER_DAMAGED: { type: 'PLAYER_DAMAGED'; targetId: string; damage: number; newHealth: number };
  SHIP_DESTROYED: { type: 'SHIP_DESTROYED'; targetId: string; shooterId: string };
  /** Phase 4 (Leveling & XP, WS-B1) — a player ship INSTANCE crossed a level
   *  threshold from a kill. Discrete + low-frequency; subscribers: the room
   *  (broadcast `ship_level_up` to clients + the screenspace icon), telemetry/
   *  audit. `shipInstanceId` is the killer's persistent roster id (NOT a
   *  playerId — XP is per-instance, D8); `newLevel` is the level just reached. */
  SHIP_LEVEL_UP: { type: 'SHIP_LEVEL_UP'; shipInstanceId: string; newLevel: number };
  ENTITY_DESTROYED: { type: 'ENTITY_DESTROYED'; entityId: string };
  ENTITY_SHED: { type: 'ENTITY_SHED'; entityId: string };
  ENTITY_SLEPT: { type: 'ENTITY_SLEPT'; entityId: string };
  ENTITY_WOKE: { type: 'ENTITY_WOKE'; entityId: string };
  TIDI_RATE_CHANGED: { type: 'TIDI_RATE_CHANGED'; rate: number };
  TRANSIT_STATE_CHANGED: {
    type: 'TRANSIT_STATE_CHANGED';
    playerId: string;
    state: 'DOCKED' | 'SPOOLING' | 'IN_TRANSIT' | 'ARRIVED';
  };
  /** Living World — a director-owned bot was spawned into a sector
   *  (initial placement, inter-sector arrival, or no-origin respawn).
   *  Discrete + low-frequency; subscribers are telemetry/logging only. */
  BOT_SPAWNED: {
    type: 'BOT_SPAWNED';
    botId: string;
    sectorKey: string | null;
    x: number;
    y: number;
  };
  /** Living World — a bot left a sector by warp. NOT a combat kill (that
   *  flows through `ENTITY_DESTROYED`) nor a load-shed (`ENTITY_SHED`).
   *  `transit`: a director moved it (its own hop / teleport; it knows).
   *  `fled`: the bot's own morale warp-out (2026-11-14). It is gone for
   *  good, so the director that owns it frees its record like a loss. */
  BOT_DESPAWNED: {
    type: 'BOT_DESPAWNED';
    botId: string;
    sectorKey: string | null;
    reason: 'transit' | 'fled';
  };
  /** Living World — a bot began an inter-sector warp (spool start). The
   *  spool/commit lifecycle itself rides the existing
   *  `TRANSIT_STATE_CHANGED` (botId in the `playerId` field); this variant
   *  additionally carries the route for population telemetry. */
  BOT_TRANSIT_STARTED: {
    type: 'BOT_TRANSIT_STARTED';
    botId: string;
    from: string;
    to: string;
  };
  /** Stage 2 of the network-feel roadmap. The server's physics worker
   *  resolved a collision above the impulse floor; subscribers (telemetry,
   *  network broadcast) get the post-collision velocities of both bodies
   *  for immediate downstream propagation. */
  COLLISION_RESOLVED: {
    type: 'COLLISION_RESOLVED';
    aId: string;
    bId: string;
    vA: { x: number; y: number };
    vB: { x: number; y: number };
    impulse: number;
    tick: number;
  };
  /** Shield 0-cross: shield was >0 and is now exactly 0 (Phase: shield).
   *  Drives the collider->polygon swap audit + shield-shatter SFX. */
  SHIELD_BROKEN: { type: 'SHIELD_BROKEN'; entityId: string };
  /** Shield regenerated back above 0 after the Halo delay (Phase: shield).
   *  Drives the collider->circle swap + shield-up SFX. */
  SHIELD_RESTORED: { type: 'SHIELD_RESTORED'; entityId: string };
  /** Missile launched. Discrete; subscribers: SFX (launch whoosh), Pino
   *  (sampled). NOT the cross-process wire — the server broadcasts
   *  `missile_fired` Colyseus messages to clients, which re-emit on
   *  their local bus. */
  MISSILE_FIRED: {
    type: 'MISSILE_FIRED';
    missileId: number;
    ownerId: string;
    x: number;
    y: number;
    angle: number;
    weaponId: MissileWeaponId;
  };
  /** Missile detonated (collision, proximity-fuse, or lifetime expiry).
   *  Discrete; subscribers: VFX (explosion sprite), camera shake (client),
   *  SFX (boom), Pino (sampled). Cross-process via `missile_detonated`
   *  Colyseus broadcast (AOI-filtered server-side). */
  MISSILE_DETONATED: {
    type: 'MISSILE_DETONATED';
    missileId: number;
    x: number;
    y: number;
    splashRadius: number;
    weaponId: MissileWeaponId;
    /** Set only when the missile was shot down in flight (no damage dealt). */
    cause?: 'intercepted';
  };
}

export type BusEventType = keyof BusEventPayloads;

type ListenerMap = {
  [K in BusEventType]?: Set<(payload: BusEventPayloads[K]) => void>;
};

export class Bus {
  private listeners: ListenerMap = {};

  emit<K extends BusEventType>(event: K, payload: BusEventPayloads[K]): void {
    const fns = this.listeners[event] as Set<(p: BusEventPayloads[K]) => void> | undefined;
    if (fns) for (const fn of fns) fn(payload);
  }

  on<K extends BusEventType>(event: K, fn: (payload: BusEventPayloads[K]) => void): this {
    if (!this.listeners[event]) {
      (this.listeners as Record<string, Set<unknown>>)[event] = new Set();
    }
    (this.listeners[event] as Set<(p: BusEventPayloads[K]) => void>).add(fn);
    return this;
  }

  off<K extends BusEventType>(event: K, fn: (payload: BusEventPayloads[K]) => void): this {
    (this.listeners[event] as Set<(p: BusEventPayloads[K]) => void> | undefined)?.delete(fn);
    return this;
  }

  once<K extends BusEventType>(event: K, fn: (payload: BusEventPayloads[K]) => void): this {
    const wrapper = (payload: BusEventPayloads[K]): void => {
      fn(payload);
      this.off(event, wrapper);
    };
    return this.on(event, wrapper);
  }

  removeAllListeners(event?: BusEventType): this {
    if (event) {
      delete this.listeners[event];
    } else {
      this.listeners = {};
    }
    return this;
  }
}
