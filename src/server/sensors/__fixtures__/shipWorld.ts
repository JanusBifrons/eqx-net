/**
 * Test world for sensors B1 (ships per side): pilots, parked / AI-flown hulls
 * and NPC drones of three sides fed to a real `SensorSubsystem` through a
 * fake room host. Positions are SAB slots; `place(id, x)` moves one.
 *
 * Sides: 'me' (scout pilot `me`, wingman hull `hull-me`, my drone `d-mine`),
 * 'foe' (scout pilot `foe`, hull `hull-foe`, fighter drone `d-foe`, capital
 * drone `d-cap`), 'third' (scout pilot `third`).
 * B1b: `addDrone` / `addPilot` / `addStructure` add one after the start
 * (e.g. spawned or arrived since the last beat).
 */
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../../shared-types/sabLayout.js';
import { SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE } from '../../../shared-types/swarmWireFormat.js';
import { shipSenses } from '../../../core/sensors/kindSenses.js';
import { detectionRange } from '../../../shared-types/sensors/sensorRanges.js';
import type { AllianceProvider } from '../../../shared-types/relations.js';
import { getStructureKind } from '../../../shared-types/structureKinds.js';
import { KIND, type FakeStructure } from './structureWorld.js';
import { SensorSubsystem, type LockedVisitor, type SensorHost, type SensorShipView } from '../../rooms/SensorSubsystem.js';

/** My scout's eye: a ship inside it is SEEN for certain. */
export const SHIP_EYE = shipSenses('scout').eye;
/** Beyond any radar detection of a battleship by any eye here (no dice). */
export const SHIP_FAR = detectionRange(shipSenses('battleship').radar, shipSenses('battleship').sig) * 4 + 100_000;

export interface FakeDrone { id: string; kind: number; shipKind: string; entityId: number; slot: number; side: string }
export interface FakeHull extends SensorShipView { shipInstanceId: string }

export interface ShipWorld {
  s: SensorSubsystem;
  host: SensorHost;
  f: Float32Array;
  pilots: Map<string, FakeHull>;
  hulls: Map<string, FakeHull>;
  drones: Map<string, FakeDrone>;
  /** Completed locks visited each beat (`lockerPid`, `p:<id>` / `s:<n>`). */
  locks: Array<[string, string]>;
  t: number;
  place(id: string, x: number, y?: number): void;
  beat(): void;
  /** The room's `hullOf`: a pilot by playerId, else a hull by ship key. */
  hullOf(id: string): FakeHull | undefined;
  structures: Map<string, FakeStructure>;
  /** B1b: a drone of `side` on SAB slot `slot` (entityId 200 + slot). */
  addDrone(id: string, shipKind: string, side: string, slot: number): FakeDrone;
  /** B1b: an active scout pilot `pid` (its own side) on slot `slot`. */
  addPilot(pid: string, slot: number): FakeHull;
  /** B1b: a built non-capital structure (entityId 100 + slot) owned by `owner`. */
  addStructure(id: string, owner: string, slot: number, x: number, y?: number): FakeStructure;
}

const SLOT_OF: Record<string, number> = { me: 0, foe: 1, third: 2, 'd-foe': 3, 'd-cap': 4, 'd-mine': 5, 'hull-me': 6, 'hull-foe': 7 };

export function shipWorld(enabled = true, allies?: AllianceProvider): ShipWorld {
  const SLOTS: Record<string, number> = { ...SLOT_OF };
  const structures = new Map<string, FakeStructure>();
  const structRec = (r: FakeStructure): { id: string; kind: number; shipKind: string; entityId: number; slot: number } =>
    ({ id: r.id, kind: SWARM_KIND_STRUCTURE, shipKind: r.kind, entityId: r.entityId, slot: r.slot });
  const f = new Float32Array(slotBase(64));
  const pilot = (pid: string): FakeHull => ({ alive: true, isActive: true, playerId: pid, kind: 'scout', shipInstanceId: `inst-${pid}` });
  const pilots = new Map<string, FakeHull>([['me', pilot('me')], ['foe', pilot('foe')], ['third', pilot('third')]]);
  const hull = (owner: string, key: string): FakeHull => ({ alive: true, isActive: false, playerId: owner, kind: 'scout', shipInstanceId: key });
  const hulls = new Map<string, FakeHull>([['hull-me', hull('me', 'hull-me')], ['hull-foe', hull('foe', 'hull-foe')]]);
  const drone = (id: string, shipKind: string, side: string): FakeDrone =>
    ({ id, kind: SWARM_KIND_DRONE, shipKind, entityId: 200 + SLOTS[id]!, slot: SLOTS[id]!, side });
  const drones = new Map<string, FakeDrone>([
    ['d-foe', drone('d-foe', 'fighter', 'foe')], ['d-cap', drone('d-cap', 'battleship', 'foe')], ['d-mine', drone('d-mine', 'fighter', 'me')],
  ]);
  const playerSlots = new Map([...pilots.keys()].map((p) => [p, SLOTS[p]!] as [string, number]));
  const hullSlots = new Map([...hulls.keys()].map((k) => [k, SLOTS[k]!] as [string, number]));
  const locks: Array<[string, string]> = [];
  const host: SensorHost = {
    playerToSlot: () => playerSlots,
    getActiveShip: (pid) => pilots.get(pid),
    lingeringSlots: () => hullSlots,
    ship: (key) => hulls.get(key),
    swarmRegistry: {
      all: () => drones.values(),
      get: (id: string) => { const st = structures.get(id); return drones.get(id) ?? (st ? structRec(st) : null); },
      getByEntityId: (n: number) => {
        for (const d of drones.values()) if (d.entityId === n) return d;
        for (const st of structures.values()) if (st.entityId === n) return structRec(st);
        return null;
      },
    } as unknown as SensorHost['swarmRegistry'],
    structureRegistry: { all: () => structures.values(), get: (id: string) => structures.get(id) } as unknown as SensorHost['structureRegistry'],
    patrolFactionOf: (id) => drones.get(id)?.side,
    sabF32: () => f,
    isTravelling: () => false,
    now: () => w.t,
    lockedTargets: (v: LockedVisitor) => { for (const [locker, key] of locks) v.locked(locker, key); },
  };
  const w: ShipWorld = {
    s: new SensorSubsystem(host, enabled, allies),
    host, f, pilots, hulls, drones, locks, t: 0,
    place(id, x, y = 0) { const b = slotBase(SLOTS[id]!); f[b + SLOT_X_OFF] = x; f[b + SLOT_Y_OFF] = y; },
    beat() { w.t += 1000; w.s.beat(); },
    hullOf: (id) => pilots.get(id) ?? hulls.get(id),
    structures,
    addDrone(id, shipKind, side, slot) {
      SLOTS[id] = slot;
      const d: FakeDrone = { id, kind: SWARM_KIND_DRONE, shipKind, entityId: 200 + slot, slot, side };
      drones.set(id, d);
      return d;
    },
    addPilot(pid, slot) {
      SLOTS[pid] = slot;
      const p = pilot(pid);
      pilots.set(pid, p); playerSlots.set(pid, slot);
      return p;
    },
    addStructure(id, owner, slot, x, y = 0) {
      SLOTS[id] = slot;
      const r: FakeStructure = { id, kind: KIND, owner, x, y, radius: getStructureKind(KIND).radius, isConstructed: true, constructionProgress: 0, constructionCost: 0, level: 1, slot, entityId: 100 + slot };
      structures.set(id, r);
      w.place(id, x, y);
      return r;
    },
  };
  // Everyone far apart: nobody sees anyone (each side sees only its own).
  w.place('me', 0); w.place('hull-me', 0, 300); w.place('d-mine', 0, -300);
  w.place('foe', SHIP_FAR); w.place('hull-foe', SHIP_FAR, 300); w.place('d-foe', SHIP_FAR, -300); w.place('d-cap', SHIP_FAR, 600);
  w.place('third', -SHIP_FAR);
  return w;
}
