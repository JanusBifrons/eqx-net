/**
 * Flagship fleets (wrap-up plan W2a, capitals Phase 5).
 *
 * Keeps ONE capital fleet alive per region power (owner 2026-11-17: "one
 * flagship fleet per power"). A
 * fleet is one capital ship (the flagship, named and never load-shed: it is
 * marked an elite) plus escorts that flock round it. It roams a solar-system
 * sector pocket to pocket: the whole fleet spools and warps together (the NPC
 * warp, `LivingWorldRoom.warpBot`), the capital's slow turn making its spool
 * the long one. Every few moves it heads for a gate pocket and crosses into
 * the neighbouring system, arriving at that system's gate facing back.
 *
 * Owned or scrap: every ship of a fleet is spawned with its power's
 * `factionId` (`spawnLivingWorldBot`), which the room attributes through its
 * patrol attribution (`PatrolSubsystem.attachShip`): the ships count for the
 * power on the sector control meter and engage pilots hostile to it.
 *
 * Territory: a fleet spawns at its power's heart (`regionHeart`), or the
 * nearest sector the power still holds when the heart is lost. It roams only
 * the sectors its power HOLDS (the live control meter, `liveSectorHolder`;
 * the static seed when no meter runs). When the sector it is in is no longer
 * held, it heads home hop by hop toward the nearest held sector (BFS on the
 * gate graph, preallocated scratch). A power that holds nothing keeps its
 * fleet where it is, fighting to retake the sector.
 *
 * The capital's class follows the power (`powerCapitalKind`): the Sol
 * Dominion fields a battleship, each frontier power a battlecruiser.
 *
 * Driven by the drone director's `onTick` (control cadence, ~1.5 s), so
 * allocation here is fine. The galaxy map learns of a fleet from the galaxy
 * snapshot (`SectorLiveState.capital`, via `sectorCapital`); world notices
 * are accelerators only (#16). Persisted (`allegiance_director_state` row
 * `flagships`) so a restart resumes each fleet where it was.
 *
 * Ships are an economy (factions F3 S4): a fleet lost in play (its flagship
 * destroyed or fled) stays lost. No capital shipyard exists to build its
 * replacement, and nothing comes from nowhere. The loss is saved, so a
 * restart does not bring it back.
 */
import { sectorSites, warpDropPoint, type SectorSite } from '../../core/galaxy/sectorSites.js';
import { z } from 'zod';
import { regionHeart, sectorController } from '../../core/galaxy/control.js';
import { GALAXY_FACTIONS, getFaction } from '../../core/galaxy/galaxy.js';
import { HeldSectorRoutes } from './heldSectorRoutes.js';
import { REGION_POWER_IDS } from '../../shared-types/factions.js';
import { liveSectorHolder } from './RobotTerritory.js';
import type { BusEventPayloads } from '../../core/events/Bus.js';
import { RoomBusSubs } from '../rooms/RoomBusSubs.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import { getShipKind, isShipKindId } from '../../shared-types/shipKinds.js';
import type { WorldNotice } from '../../shared-types/worldNotice.js';
import { serverLogEvent } from '../debug/ServerEventLog.js';
import { FLAGSHIP_BOT_ID_PREFIX } from './directorBotIds.js';
import type { SpecialsRoom } from './LivingWorldRoom.js';
import type { Rng } from './population.js';
import { gameNow } from '../time/gameTime.js';
import { clearReach, clearSpot, fleetClearance, pocketStation } from './flagshipStation.js';
import { roomKeysOf } from '../rooms/SectorRoomList.js';
import { CLASS_PREFIX, HULL_NAMES, classOf, powerCapitalKind, styledKind } from './flagshipKinds.js';
import { activePush, newPush, pushArrived, pushTargets, type FleetPush } from './fleetPush.js';

export { classOf, powerCapitalKind, styledKind } from './flagshipKinds.js';

/** Time a fleet holds a pocket before it moves on. */
export const FLEET_DWELL_MS = 4 * 60_000;
/** Every this many pocket moves, the fleet leaves for a neighbouring system. */
export const FLEET_SECTOR_HOP_EVERY = 3;
/** The flagship wanders its pocket, picking a new point this often. */
export const FLEET_WANDER_MS = 45_000;
/** Escorts: a pair of destroyers and four gunships. */
export const FLEET_ESCORT_KINDS: readonly ShipKindId[] = ['destroyer', 'destroyer', 'gunship', 'gunship', 'gunship', 'gunship'];
/**
 * Escort station distance from the flagship's centre (u): both hulls' radii
 * plus a fifth of the capital's, so escorts sit clear of it at any ship scale
 * (invariant #18: sizes come from the scaled kind, never a constant). A
 * fighter-scale flock distance put escorts inside a battleship's hull, and the
 * first integration run rammed two of them to death.
 */
export function escortRing(capital: ShipKindId, escort: ShipKindId): number {
  const rc = getShipKind(capital).radius;
  return rc * 1.2 + getShipKind(escort).radius;
}
/** The flagship's hull bonus over its class (elites use 4×; a capital is big already). */
const FLAGSHIP_HEALTH_MUL = 1.5;
const FLAGSHIP_BOUNTY = 2500;
/** A warp takes the spool (3 s) + the run; give the move this long before the next decision. */
const MOVE_SETTLE_MS = 20_000;
/** An escort's spool (3 s) plus a control tick: send escorts when the flagship
 *  will face its jump within this (s). */
const ESCORT_SPOOL_LEAD_S = 4.5;

/** Default holder lookup: the live control meter, else the static seed. */
function defaultHolderOf(sectorKey: string): string | null {
  const live = liveSectorHolder(sectorKey);
  return live === undefined ? sectorController(sectorKey) : live;
}

/** Region ids (a power's heart is its region's). */
const REGION_IDS: ReadonlySet<string> = new Set(GALAXY_FACTIONS.map((f) => f.id));

export interface FleetSummary {
  factionId: string;
  name: string;
  kind: ShipKindId;
  sectorKey: string;
  escorts: number;
}

/** One fleet as persisted (abstract: no poses, no ids). `factionId` was
 *  appended with per-power fleets: an older save has none, and its fleet is
 *  dropped (each power spawns fresh at home). */
export interface FleetState {
  sectorKey: string;
  pocketId: string;
  kind: ShipKindId;
  name: string;
  moves: number;
  escorts: ShipKindId[];
  factionId?: string;
  /** F3 S4: the fleet was lost in play and stays lost (no capital
   *  shipyard). Its other fields are kept for the record only. */
  lost?: true;
  /** F4 M6: a running push order (`fleetPush.ts`). */
  push?: FleetPush;
}
export interface FlagshipStatePayload { version: number; fleets: FleetState[] }
export const FLAGSHIP_STATE_VERSION = 1;

const ShipKindSchema = z.string().refine(isShipKindId).transform((k) => k as ShipKindId);
/** The persisted row (tolerant: unknown keys pass, `factionId` optional). */
const FlagshipStateSchema = z.object({
  version: z.number(),
  fleets: z.array(z.object({
    sectorKey: z.string(),
    pocketId: z.string(),
    kind: ShipKindSchema,
    name: z.string(),
    moves: z.number(),
    escorts: z.array(ShipKindSchema),
    factionId: z.string().optional(),
    lost: z.literal(true).optional(),
    push: z.object({ target: z.string(), untilMs: z.number(), arrived: z.boolean() }).optional(),
  })),
});

/** Validate a persisted payload; null when malformed or another version. */
export function parseFlagshipState(raw: unknown): FlagshipStatePayload | null {
  const r = FlagshipStateSchema.safeParse(raw);
  return r.success && r.data.version === FLAGSHIP_STATE_VERSION ? r.data : null;
}

export interface FlagshipDirectorOptions {
  rng?: Rng;
  nowMs?: () => number;
  /** The powers that field a fleet (default: the four region powers). */
  powers?: readonly string[];
  /** Who holds a sector (default: the live control meter, else the seed). */
  holderOf?: (sectorKey: string) => string | null;
  dwellMs?: number;
  /** Persisted state to resume (null ⇒ fresh). */
  restore?: FlagshipStatePayload | null;
  /** Write the state (throttled by the caller's cadence: every `persistMs`). */
  save?: (payload: FlagshipStatePayload) => void;
  persistMs?: number;
}

interface Fleet {
  /** The power the fleet flies for (owned or scrap). */
  factionId: string;
  alive: boolean;
  sectorKey: string | null;
  pocketId: string;
  leadId: string;
  escorts: Array<{ id: string; kind: ShipKindId }>;
  kind: ShipKindId;
  name: string;
  moves: number;
  respawnAtMs: number;
  nextMoveAtMs: number;
  /** No early re-home decision before this (a move or crossing settling). */
  settleUntilMs: number;
  nextWanderAtMs: number;
  /** Set while heading for a gate to leave the system: the neighbour. */
  leavingFor: string | null;
  /** Restored state to spawn from (once). */
  resume: FleetState | null;
  /** The pocket the fleet guards, cached by (sector, pocket) so the control
   *  tick doesn't rebuild the sector's site list every time (invariant #14). */
  guardSite?: SectorSite | null;
  guardSiteSector?: string | null;
  guardSitePocket?: string;
  /** Where the escorts warp to, once the flagship has nearly turned to face
   *  its jump (a capital turns slowly; escorts sent at once jumped first). */
  escortDrop: { x: number; y: number } | null;
  /** Where the flagship holds its pocket, clear of structures by the whole
   *  fleet's footprint (`flagshipStation.ts`): its guard post and wander centre. */
  station: { x: number; y: number } | null;
  /** Lost in play: stays lost (F3 S4). */
  lost: boolean;
  /** F4 M6: a push order, while it runs (`fleetPush.ts`). */
  push: FleetPush | null;
}

export class FlagshipDirector {
  private readonly fleets: Fleet[] = [];
  private readonly rng: Rng;
  private readonly now: () => number;
  private readonly dwellMs: number;
  private readonly busSubs = new RoomBusSubs((bus) => {
    const fn = (e: { type: 'ENTITY_DESTROYED'; entityId: string }): void => {
      if (e.entityId.startsWith(FLAGSHIP_BOT_ID_PREFIX)) this.onShipDestroyed(e.entityId);
    };
    // A fleet ship that fled (its own morale warp-out) is gone for good:
    // it leaves the fleet like a loss (2026-11-14). A 'transit' despawn is
    // this director's own move.
    const onDeparted = (e: BusEventPayloads['BOT_DESPAWNED']): void => {
      if (e.reason === 'fled' && e.botId.startsWith(FLAGSHIP_BOT_ID_PREFIX)) this.onShipDestroyed(e.botId, true);
    };
    bus.on('ENTITY_DESTROYED', fn);
    bus.on('BOT_DESPAWNED', onDeparted);
    return () => { bus.off('ENTITY_DESTROYED', fn); bus.off('BOT_DESPAWNED', onDeparted); };
  });
  private generation = 0;
  private nextPersistAtMs = 0;
  private readonly holderOf: (sectorKey: string) => string | null;
  private readonly routes: HeldSectorRoutes;

  constructor(
    private readonly rooms: ReadonlyMap<string, SpecialsRoom>,
    private readonly opts: FlagshipDirectorOptions = {},
  ) {
    this.rng = opts.rng ?? Math.random;
    this.now = opts.nowMs ?? gameNow;
    this.dwellMs = opts.dwellMs ?? FLEET_DWELL_MS;
    this.holderOf = opts.holderOf ?? defaultHolderOf;
    this.routes = new HeldSectorRoutes(roomKeysOf(rooms), this.holderOf);
    const restored = parseFlagshipState(opts.restore)?.fleets ?? [];
    for (const factionId of opts.powers ?? REGION_POWER_IDS) {
      const saved = restored.find((r) => r.factionId === factionId) ?? null;
      this.fleets.push({
        factionId, alive: false, sectorKey: null, pocketId: '', leadId: '', escorts: [], kind: 'light-cruiser', name: '',
        moves: 0, respawnAtMs: 0, nextMoveAtMs: 0, settleUntilMs: 0, nextWanderAtMs: 0, leavingFor: null,
        resume: saved?.lost === true ? null : saved, lost: saved?.lost === true, escortDrop: null, station: null, push: saved?.lost === true ? null : saved?.push ?? null,
      });
    }
  }

  start(): void {
    this.busSubs.start(this.rooms);
    this.tick(this.now());
  }

  stop(): void {
    this.busSubs.stop();
  }

  /** The sector room list changed under `sectorKey`: move the bus
   *  subscription onto the room there, or drop it when the room left (a
   *  cold sector), so a disposed room is not held alive (cold-sectors C9). */
  roomChanged(sectorKey: string): void {
    const room = this.rooms.get(sectorKey);
    if (room) this.busSubs.add(sectorKey, room); else this.busSubs.remove(sectorKey);
  }

  /** Control-tick step: spawn due fleets, move the living ones. */
  tick(nowMs: number): void {
    for (const f of this.fleets) {
      if (!f.alive) {
        if (!f.lost && nowMs >= f.respawnAtMs) this.spawn(f, nowMs);
        continue;
      }
      this.steer(f, nowMs);
    }
    if (this.opts.save && nowMs >= this.nextPersistAtMs) {
      this.nextPersistAtMs = nowMs + (this.opts.persistMs ?? 60_000);
      this.persist();
    }
  }

  /** The living fleets (galaxy map, `/dev` inspection). */
  fleetsView(): FleetSummary[] {
    const out: FleetSummary[] = [];
    for (const f of this.fleets) {
      if (f.alive && f.sectorKey !== null) out.push({ factionId: f.factionId, name: f.name, kind: f.kind, sectorKey: f.sectorKey, escorts: f.escorts.length });
    }
    return out;
  }

  /** A fleet's flagship in `sectorKey` (galaxy-snapshot hook), or null. */
  sectorCapital(sectorKey: string): { name: string; kind: ShipKindId } | null {
    for (const f of this.fleets) if (f.alive && f.sectorKey === sectorKey) return { name: f.name, kind: f.kind };
    return null;
  }

  /** F4 M6 — neutral sectors the fleet could push into now (alive, in a held sector, idle). */
  pushTargets(factionId: string, nowMs = this.now()): string[] {
    const f = this.fleets.find((x) => x.factionId === factionId);
    if (!f?.alive || f.sectorKey === null || f.leavingFor !== null || activePush(f.push, nowMs) !== null || this.holderOf(f.sectorKey) !== factionId) return [];
    return pushTargets(f.sectorKey, (k) => this.rooms.has(k), this.holderOf);
  }

  /** F4 M6 — order the push into `target` (one of `pushTargets`): the fleet leaves now. */
  orderPush(factionId: string, target: string, nowMs = this.now()): boolean {
    const f = this.fleets.find((x) => x.factionId === factionId);
    if (!f || !this.pushTargets(factionId, nowMs).includes(target)) return false;
    f.push = newPush(target, nowMs);
    f.nextMoveAtMs = nowMs;
    serverLogEvent('flagship_push', { factionId, name: f.name, from: f.sectorKey, to: target });
    return true;
  }

  /** The abstract state to persist (also on shutdown). */
  state(): FlagshipStatePayload {
    const fleets: FleetState[] = [];
    for (const f of this.fleets) {
      if (f.lost) {
        fleets.push({ sectorKey: '', pocketId: '', kind: f.kind, name: f.name, moves: f.moves, escorts: [], factionId: f.factionId, lost: true });
        continue;
      }
      if (!f.alive || f.sectorKey === null) continue;
      fleets.push({ sectorKey: f.sectorKey, pocketId: f.pocketId, kind: f.kind, name: f.name, moves: f.moves, escorts: f.escorts.map((e) => e.kind), factionId: f.factionId, ...(f.push ? { push: f.push } : {}) });
    }
    return { version: FLAGSHIP_STATE_VERSION, fleets };
  }

  persist(): void {
    this.opts.save?.(this.state());
  }

  // ── spawning ──────────────────────────────────────────────────────────

  private spawn(f: Fleet, nowMs: number): void {
    const resume = f.resume;
    f.resume = null;
    const sectorKey = resume && this.rooms.has(resume.sectorKey) ? resume.sectorKey : this.routes.homeSector(REGION_IDS.has(f.factionId) ? regionHeart(f.factionId) : null, f.factionId);
    if (sectorKey === null) return;
    const sites = sectorSites(sectorKey);
    // A fleet arrives through a gate (fresh) or where it was (restored).
    const site = (resume ? sites.find((s) => s.id === resume.pocketId) : undefined)
      ?? this.pick(sites.filter((s) => s.kind === 'gate'))
      ?? sites[0];
    if (!site) return;
    const escorts = resume?.escorts ?? [...FLEET_ESCORT_KINDS];
    this.assignIds(f, escorts);
    // Each capital in the fleet takes its own hull style (W2b).
    const kind = resume?.kind ?? styledKind(powerCapitalKind(f.factionId), f.leadId);
    if (!resume) for (const e of f.escorts) e.kind = styledKind(e.kind, e.id);
    const name = resume?.name ?? `${CLASS_PREFIX[classOf(kind)] ?? 'Capital'} ${this.pick(HULL_NAMES) ?? 'Resolute'}`;
    if (!this.spawnFleetAt(f, sectorKey, site, kind, name)) return;
    Object.assign(f, { alive: true, sectorKey, pocketId: site.id, kind, name, moves: resume?.moves ?? 0, leavingFor: null });
    f.nextMoveAtMs = nowMs + this.dwellMs;
    f.settleUntilMs = nowMs + MOVE_SETTLE_MS;
    f.nextWanderAtMs = nowMs;
    serverLogEvent('flagship_spawned', { factionId: f.factionId, name, kind, sectorKey, pocket: site.id, escorts: f.escorts.length });
    const power = getFaction(f.factionId)?.displayName ?? f.factionId;
    if (!resume) this.announce({ type: 'world_notice', kind: 'elite_spawned', message: `${power} capital sighted: the ${name}!` });
  }

  /** Spawn the flagship on `site`'s rim and the escorts round it. False when
   *  the room is full (the fleet retries next tick). */
  private spawnFleetAt(f: Fleet, sectorKey: string, site: SectorSite, kind: ShipKindId, name: string): boolean {
    const room = this.rooms.get(sectorKey); // D1: an unloaded sector's stand-in too
    if (!room || !room.hasFreeSlot()) return false;
    const a = this.rng() * Math.PI * 2;
    // On the rim, moved clear of structures by the fleet's footprint (#18).
    const c = fleetClearance(kind, f.escorts, escortRing);
    const { x, y } = clearSpot(room, site.x + Math.cos(a) * site.r, site.y + Math.sin(a) * site.r, c);
    f.station = pocketStation(room, site, x, y, c);
    if (!room.spawnLivingWorldBot({ botId: f.leadId, kind, x, y, factionId: f.factionId })) return false;
    if (room.markElite?.(f.leadId, name, FLAGSHIP_HEALTH_MUL, FLAGSHIP_BOUNTY) !== true) {
      room.despawnLivingWorldBot(f.leadId);
      return false;
    }
    const kept: Array<{ id: string; kind: ShipKindId }> = [];
    for (let i = 0; i < f.escorts.length; i++) {
      const e = f.escorts[i]!;
      const ea = (i / f.escorts.length) * Math.PI * 2;
      const ring = escortRing(kind, e.kind);
      if (room.spawnLivingWorldBot({ botId: e.id, kind: e.kind, x: x + Math.cos(ea) * ring, y: y + Math.sin(ea) * ring, factionId: f.factionId })) kept.push(e);
    }
    f.escorts = kept;
    f.kind = kind;
    this.formUp(room, f);
    return true;
  }

  /** Escorts hold stations round the flagship, turned with its heading;
   *  refreshed every control tick (a capital moves slowly). */
  private formUp(room: SpecialsRoom, f: Fleet): void {
    const lead = room.getBotPose(f.leadId);
    if (!lead) return;
    for (let i = 0; i < f.escorts.length; i++) {
      const e = f.escorts[i]!;
      const ring = escortRing(f.kind, e.kind);
      const a = lead.angle + (i / f.escorts.length) * Math.PI * 2;
      room.setBotMoveTarget(e.id, lead.x + Math.cos(a) * ring, lead.y + Math.sin(a) * ring);
    }
  }

  /** Fresh ids for the flagship and each escort (unique per spawn). */
  private assignIds(f: Fleet, escorts: readonly ShipKindId[]): void {
    const gen = this.generation++;
    f.leadId = `${FLAGSHIP_BOT_ID_PREFIX}${gen}-lead`;
    f.escorts = escorts.map((kind, i) => ({ id: `${FLAGSHIP_BOT_ID_PREFIX}${gen}-e${i}`, kind }));
  }

  private pick<T>(xs: readonly T[]): T | undefined {
    return xs.length === 0 ? undefined : xs[Math.floor(this.rng() * xs.length) % xs.length];
  }

  // ── moving ────────────────────────────────────────────────────────────

  private steer(f: Fleet, nowMs: number): void {
    const room = f.sectorKey !== null ? this.rooms.get(f.sectorKey) : undefined;
    if (!room) return;
    const lead = room.getBotPose(f.leadId);
    if (!lead) return; // mid-hop or gone (the destroyed handler owns that)
    // The fleet guards the pocket it holds (owner 2026-11-11: a defender
    // "should stay close to the thing it's defending"): its capitals fight from
    // there instead of steaming off to their gun stand-off. Refreshed every
    // control tick, so a warp to a new pocket moves the post with it.
    this.guardPocket(f, room, lead);
    // Still warping (a capital's spool + run): leave it be.
    const ph = room.botWarpPhase?.(f.leadId) ?? 0;
    if (f.escortDrop !== null && (ph !== 1 || this.flagshipNearlyAligned(f, lead))) this.sendEscorts(f, room);
    if (ph === 1 || ph === 2) return;
    this.formUp(room, f);
    if (f.push !== null && activePush(f.push, nowMs) === null) { serverLogEvent('flagship_push_ended', { name: f.name, sectorKey: f.sectorKey, target: f.push.target }); f.push = null; }
    // Its sector is no longer its power's: head home now (the move picks the
    // hop), not after a full dwell. Holding nothing, or pushing (F4 M6), it stays.
    if (f.leavingFor === null && f.push === null && nowMs < f.nextMoveAtMs && nowMs >= f.settleUntilMs
      && this.holderOf(f.sectorKey!) !== f.factionId && this.routes.rehomeHop(f.sectorKey, f.factionId) !== null) {
      f.nextMoveAtMs = nowMs;
    }
    // Leaving the system: once at the gate, cross.
    if (f.leavingFor !== null && nowMs >= f.nextMoveAtMs) {
      this.crossTo(f, room, f.leavingFor, nowMs);
      return;
    }
    if (nowMs >= f.nextMoveAtMs) {
      this.move(f, room, lead, nowMs);
      return;
    }
    if (nowMs >= f.nextWanderAtMs) {
      // Drift round the pocket at cruise; escorts follow.
      // Round its station, on a leg clear of structures (flagshipStation.ts).
      const site = sectorSites(f.sectorKey!).find((s) => s.id === f.pocketId);
      const st = f.station ?? site;
      if (site && st) {
        const a = this.rng() * Math.PI * 2, r = this.rng() * site.r * 0.6, c = fleetClearance(f.kind, f.escorts, escortRing);
        let to = clearReach(room, lead.x, lead.y, st.x + Math.cos(a) * r, st.y + Math.sin(a) * r, c);
        if (to.x === lead.x && to.y === lead.y) to = st;
        room.setBotFlockLeaderCourse(f.leadId, to.x, to.y);
      }
      f.nextWanderAtMs = nowMs + FLEET_WANDER_MS;
    }
  }

  /** Post the flagship on its current pocket (centre + radius). Each escort
   *  guards a zone round the FLAGSHIP (owner 2026-11-15: "Leash, but the zone
   *  follows the flagship"): its post is anchored to the flagship, so the AI
   *  pilot brain re-centres it on the flagship's live pose every tick, and
   *  the radius reaches a pocket radius past the escort's station
   *  (`escortRing`). Who counts as hostile stays the existing rules' call
   *  (allegiance stance, retaliation, faction escalation); none is added. */
  private guardPocket(f: Fleet, room: SpecialsRoom, lead: { x: number; y: number }): void {
    if (!room.setBotGuardPost || f.sectorKey === null) return;
    if (f.guardSiteSector !== f.sectorKey || f.guardSitePocket !== f.pocketId) {
      // The pocket changed (spawn or warp): look it up once.
      // TODO: alloc-debt (sectorSites builds the list; only on a pocket change).
      f.guardSiteSector = f.sectorKey;
      f.guardSitePocket = f.pocketId;
      f.guardSite = null;
      for (const s of sectorSites(f.sectorKey)) if (s.id === f.pocketId) { f.guardSite = s; break; }
    }
    const site = f.guardSite;
    if (!site) return;
    room.setBotGuardPost(f.leadId, f.station?.x ?? site.x, f.station?.y ?? site.y, site.r);
    for (const e of f.escorts) room.setBotGuardPost(e.id, lead.x, lead.y, escortRing(f.kind, e.kind) + site.r, f.leadId);
  }

  /** Warp the whole fleet to another pocket (or a gate, to leave). */
  private move(f: Fleet, room: SpecialsRoom, lead: { x: number; y: number; angle: number }, nowMs: number): void {
    const sites = sectorSites(f.sectorKey!);
    const hop = (f.moves + 1) % FLEET_SECTOR_HOP_EVERY === 0;
    let dest: SectorSite | undefined;
    // Home first (its sector was lost); else, on a hop move, a neighbour its
    // power holds. Never into a sector another side holds.
    // A push (F4 M6): on to its target, then stay there (pocket moves only).
    const p = activePush(f.push, nowMs);
    const to = p !== null ? (p.arrived ? null : p.target) : this.routes.rehomeHop(f.sectorKey, f.factionId) ?? (hop ? this.routes.heldNeighbour(f.sectorKey, f.factionId, this.rng) : null);
    if (to !== null) {
      dest = sites.find((s) => s.id === `gate:${to}`);
      if (dest) f.leavingFor = to; else if (p !== null) f.push = null;
    }
    dest ??= this.pick(sites.filter((s) => s.id !== f.pocketId && s.kind !== 'gate'));
    if (!dest) return;
    const drop = warpDropPoint(dest, lead.x, lead.y);
    if (room.warpBot?.(f.leadId, drop.x, drop.y) !== true) return;
    room.setBotMoveTarget(f.leadId, drop.x, drop.y);
    // The escorts follow once the flagship has nearly turned to face the
    // jump (steer → sendEscorts), so the whole fleet goes together.
    f.escortDrop = { x: drop.x, y: drop.y };
    if (this.flagshipNearlyAligned(f, lead)) this.sendEscorts(f, room);
    f.pocketId = dest.id;
    f.station = pocketStation(room, dest, drop.x, drop.y, fleetClearance(f.kind, f.escorts, escortRing));
    f.moves++;
    // A gate is a short stop before crossing; a pocket is a full dwell.
    f.nextMoveAtMs = nowMs + (f.leavingFor !== null ? MOVE_SETTLE_MS : this.dwellMs + MOVE_SETTLE_MS);
    f.nextWanderAtMs = nowMs + MOVE_SETTLE_MS;
    f.settleUntilMs = nowMs + MOVE_SETTLE_MS;
    serverLogEvent('flagship_warp', { name: f.name, sectorKey: f.sectorKey, to: dest.id });
  }

  /** True when the flagship's remaining turn to face its jump takes no longer
   *  than an escort's spool (3 s) plus one control tick. */
  private flagshipNearlyAligned(f: Fleet, lead: { x: number; y: number; angle: number }): boolean {
    const d = f.escortDrop;
    if (d === null) return true;
    const want = Math.atan2(-(d.x - lead.x), d.y - lead.y);
    const a = lead.angle;
    const off = Math.abs(Math.atan2(Math.sin(want - a), Math.cos(want - a)));
    return off / Math.max(1e-4, getShipKind(f.kind).maxAngvel) <= ESCORT_SPOOL_LEAD_S;
  }

  /** Warp the escorts to their places round the flagship's drop point. */
  private sendEscorts(f: Fleet, room: SpecialsRoom): void {
    const drop = f.escortDrop;
    f.escortDrop = null;
    if (drop === null) return;
    for (let i = 0; i < f.escorts.length; i++) {
      const ea = (i / f.escorts.length) * Math.PI * 2;
      const ring = escortRing(f.kind, f.escorts[i]!.kind);
      room.warpBot?.(f.escorts[i]!.id, drop.x + Math.cos(ea) * ring, drop.y + Math.sin(ea) * ring);
    }
  }

  /** Cross into the neighbouring system: leave this room, arrive at its gate facing back. */
  private crossTo(f: Fleet, from: SpecialsRoom, toKey: string, nowMs: number): void {
    const to = this.rooms.get(toKey);
    const fromKey = f.sectorKey!;
    f.leavingFor = null;
    const arrival = sectorSites(toKey).find((s) => s.id === `gate:${fromKey}`) ?? sectorSites(toKey).find((s) => s.kind === 'gate');
    if (!to || !arrival || !to.hasFreeSlot()) {
      f.nextMoveAtMs = nowMs + this.dwellMs; // try again later, from here
      return;
    }
    const escorts = f.escorts.map((e) => e.kind);
    from.despawnLivingWorldBot(f.leadId);
    for (const e of f.escorts) from.despawnLivingWorldBot(e.id);
    this.assignIds(f, escorts);
    if (!this.spawnFleetAt(f, toKey, arrival, f.kind, f.name)) {
      // Destination full after all: the fleet comes back where it was next tick.
      f.alive = false;
      f.respawnAtMs = nowMs;
      f.resume = { sectorKey: fromKey, pocketId: f.pocketId, kind: f.kind, name: f.name, moves: f.moves, escorts, factionId: f.factionId };
      return;
    }
    f.sectorKey = toKey;
    f.pocketId = arrival.id;
    // Passing through a sector its power doesn't hold (heading home): only a
    // short stop before the next hop.
    f.nextMoveAtMs = nowMs + (pushArrived(f.push, toKey, nowMs) || this.holderOf(toKey) === f.factionId ? this.dwellMs : MOVE_SETTLE_MS);
    f.nextWanderAtMs = nowMs + MOVE_SETTLE_MS;
    f.settleUntilMs = nowMs + MOVE_SETTLE_MS;
    serverLogEvent('flagship_crossed', { name: f.name, from: fromKey, to: toKey });
  }

  // ── losses ────────────────────────────────────────────────────────────

  /** A fleet ship is gone: killed, or (`fled`) warped out on its own morale. */
  private onShipDestroyed(id: string, fled = false): void {
    for (const f of this.fleets) {
      if (!f.alive) continue;
      if (f.leadId === id) {
        // The flagship is down: the escorts break off and jump out.
        // TODO(AI slice 6b): once escorts stay in the world here, call
        // `aiController.noteCapitalLost(escortId)` instead so each escort
        // rolls its morale die (fight on / fall back / flee and warp out).
        const room = f.sectorKey !== null ? this.rooms.get(f.sectorKey) : undefined;
        for (const e of f.escorts) room?.despawnLivingWorldBot(e.id);
        f.escorts = [];
        f.alive = false;
        f.lost = true; // F3 S4: stays lost (no capital shipyard)
        f.push = null;
        this.persist(); // the loss survives a restart
        serverLogEvent(fled ? 'flagship_fled' : 'flagship_destroyed', { name: f.name, sectorKey: f.sectorKey });
        if (!fled) this.announce({ type: 'world_notice', kind: 'elite_killed', message: `The ${f.name} has been destroyed!` });
        f.sectorKey = null;
        return;
      }
      const i = f.escorts.findIndex((e) => e.id === id);
      if (i >= 0) { f.escorts.splice(i, 1); return; }
    }
  }

  private announce(notice: WorldNotice): void {
    for (const room of this.rooms.values()) room.broadcastWorldNotice?.(notice);
  }
}
