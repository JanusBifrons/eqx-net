/**
 * Test world for the sensors B2.1 side structure memory: one player scout
 * ('me', SAB slot 0) and enemy structures, fed to a real `SensorSubsystem`
 * through a fake room host. Shared by the server test and the client parity
 * test (`tests/unit/structureMemoryParity.test.ts`).
 */
import { slotBase, SLOT_ANGLE_OFF, SLOT_X_OFF, SLOT_Y_OFF } from '../../../shared-types/sabLayout.js';
import { STRUCTURE_KINDS_LIST, getStructureKind } from '../../../shared-types/structureKinds.js';
import { SWARM_KIND_STRUCTURE } from '../../../shared-types/swarmWireFormat.js';
import { shipSenses, structureSenses } from '../../../core/sensors/kindSenses.js';
import { BASE_MAIN_BUILDING_KIND } from '../../../shared-types/sensors/baseBroadcast.js';
import { detectionRange } from '../../../shared-types/sensors/sensorRanges.js';
import { SensorSubsystem, type SensorHost, type SensorShipView } from '../../rooms/SensorSubsystem.js';

// Not the base's main building: S9 makes a broadcasting one KNOWN (seen by every side).
export const KIND = STRUCTURE_KINDS_LIST.find((k) => k.id !== BASE_MAIN_BUILDING_KIND)!.id;
/** My scout's eye: a structure inside it is SEEN for certain. */
export const EYE = shipSenses('scout').eye;
/** Beyond any chance of radar detection of KIND by a scout (no dice). */
export const FAR = detectionRange(shipSenses('scout').radar, structureSenses(KIND).sig) * 3 + 50_000;

export interface FakeStructure {
  id: string; kind: string; owner: string; x: number; y: number; radius: number;
  isConstructed: boolean; constructionProgress: number; constructionCost: number;
  level: number; slot: number; entityId: number;
}

export interface StructureWorld {
  s: SensorSubsystem;
  host: SensorHost;
  f: Float32Array;
  structures: Map<string, FakeStructure>;
  health: Map<string, number>;
  /** Owner → display name (the room's `structureOwnerNames`). */
  ownerNames: Map<string, string>;
  t: number;
  /** Put my scout at (x, 0). */
  moveMe(x: number): void;
  /** Add an enemy structure (entityId = 100 + slot); `kind` defaults to KIND. */
  addStructure(id: string, slot: number, x: number, y: number, angle: number, owner?: string, kind?: string): FakeStructure;
  /** One sensor beat, 1 s of game time later. */
  beat(): void;
}

export function structureWorld(enabled = true): StructureWorld {
  const f = new Float32Array(slotBase(32));
  const me: SensorShipView = { alive: true, isActive: true, playerId: 'me', kind: 'scout' };
  const pilots = new Map([['me', 0]]);
  const structures = new Map<string, FakeStructure>();
  const health = new Map<string, number>();
  const ownerNames = new Map<string, string>();
  const swarmRec = (r: FakeStructure): { id: string; kind: number; shipKind: string; entityId: number; slot: number } =>
    ({ id: r.id, kind: SWARM_KIND_STRUCTURE, shipKind: r.kind, entityId: r.entityId, slot: r.slot });
  const host: SensorHost = {
    playerToSlot: () => pilots,
    getActiveShip: (pid) => (pid === 'me' ? me : undefined),
    lingeringSlots: () => new Map(),
    ship: () => undefined,
    swarmRegistry: {
      all: () => [][Symbol.iterator](),
      get: (id: string) => { const r = structures.get(id); return r ? swarmRec(r) : null; },
      getByEntityId: (n: number) => { for (const r of structures.values()) if (r.entityId === n) return swarmRec(r); return null; },
    } as unknown as SensorHost['swarmRegistry'],
    structureRegistry: { all: () => structures.values(), get: (id: string) => structures.get(id) } as unknown as SensorHost['structureRegistry'],
    patrolFactionOf: () => undefined,
    sabF32: () => f,
    isTravelling: () => false,
    now: () => w.t,
    structureHealth: (id) => health.get(id),
    ownerName: (o) => ownerNames.get(o) ?? '',
  };
  const w: StructureWorld = {
    s: new SensorSubsystem(host, enabled),
    host, f, structures, health, ownerNames, t: 0,
    moveMe(x) { f[slotBase(0) + SLOT_X_OFF] = x; f[slotBase(0) + SLOT_Y_OFF] = 0; },
    addStructure(id, slot, x, y, angle, owner = 'enemy', kind = KIND) {
      const radius = getStructureKind(kind).radius;
      const r: FakeStructure = { id, kind, owner, x, y, radius, isConstructed: true, constructionProgress: 0, constructionCost: 0, level: 1, slot, entityId: 100 + slot };
      structures.set(id, r);
      const b = slotBase(slot);
      f[b + SLOT_X_OFF] = x; f[b + SLOT_Y_OFF] = y; f[b + SLOT_ANGLE_OFF] = angle;
      return r;
    },
    beat() { w.t += 1000; w.s.beat(); },
  };
  w.moveMe(0);
  return w;
}
