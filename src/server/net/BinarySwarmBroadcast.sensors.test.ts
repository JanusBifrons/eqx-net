/**
 * Sensors B2.4: the binary swarm encoder with a side's structure filter
 * (sensors rooms only). Counts records per side: own and allied always,
 * enemy only while SEEN / FADING, a reveal resent on decimation ticks; drones
 * and rocks untouched; switch off byte-identical.
 * Guide: docs/architecture/sensors.md "B2.4 per-side structure swarm".
 */
import { describe, expect, it } from 'vitest';
import { BinarySwarmBroadcast } from './BinarySwarmBroadcast.js';
import { SwarmEntityRegistry } from './SwarmEntityRegistry.js';
import { SAB_TOTAL_BYTES, slotBase, SLOT_X_OFF, SLOT_FLAGS_OFF, FLAG_SLEEPING } from '../../shared-types/sabLayout.js';
import { SWARM_HEADER_BYTES, SWARM_RECORD_BYTES, SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE } from '../../shared-types/swarmWireFormat.js';
import { encodeStructureMountAngles } from '../../shared-types/structureStateWire.js';
import { SENSOR_FADING, SENSOR_GONE, SENSOR_SEEN, type SensorState } from '../../shared-types/sensors/spotting.js';
import { SideStructureViews, type SideViewHost } from '../sensors/sideStructureView.js';
import { structureWorld } from '../sensors/__fixtures__/structureWorld.js';
import { BeatShips } from '../sensors/beatShips.js';
import { isSensorHiddenKind } from '../../core/sensors/kindSenses.js';

const FULL_TICK = 60; // full snapshot (and decimation) tick
const DECIMATION_TICK = 66; // decimation, not full
const QUIET_TICK = 67;

interface Rig {
  reg: SwarmEntityRegistry;
  f32: Float32Array;
  u32: Uint32Array;
  owners: Map<string, string>;
  /** side's picture state per structure id (default GONE). */
  states: Map<string, SensorState>;
  beat: number;
  views: SideStructureViews;
}

function rig(): Rig {
  const sab = new SharedArrayBuffer(SAB_TOTAL_BYTES);
  const r: Rig = {
    reg: new SwarmEntityRegistry(), f32: new Float32Array(sab), u32: new Uint32Array(sab),
    owners: new Map(), states: new Map(), beat: 1, views: undefined as unknown as SideStructureViews,
  };
  const host: SideViewHost = {
    beat: () => r.beat,
    stateOf: (_side, id) => r.states.get(id) ?? SENSOR_GONE,
    structures: () => { const out: { id: string; owner: string }[] = []; for (const [id, owner] of r.owners) out.push({ id, owner }); return out; },
    entityIdOf: (id) => r.reg.get(id)?.entityId,
    idOfEntity: (n) => r.reg.getByEntityId(n)?.id,
    ownerOf: (id) => r.owners.get(id),
  };
  r.views = new SideStructureViews(host, { areAllied: (a, b) => (a === 'me' && b === 'pal') || (a === 'pal' && b === 'me') });
  let slot = 1;
  const add = (id: string, kind: number, owner?: string): void => {
    const s = slot++;
    r.reg.register(id, s, kind as 0, 20, s * 100, 0, 0);
    r.f32[slotBase(s) + SLOT_X_OFF] = s * 100;
    if (owner !== undefined) r.owners.set(id, owner);
  };
  add('own', SWARM_KIND_STRUCTURE, 'me');
  add('ally', SWARM_KIND_STRUCTURE, 'pal');
  add('seen', SWARM_KIND_STRUCTURE, 'foe');
  add('fading', SWARM_KIND_STRUCTURE, 'foe');
  add('hidden', SWARM_KIND_STRUCTURE, 'foe');
  add('drone', SWARM_KIND_DRONE);
  add('rock', 0);
  r.states.set('seen', SENSOR_SEEN);
  r.states.set('fading', SENSOR_FADING);
  return r;
}

/** Record ids in a packet. */
function ids(r: Rig, pkt: Uint8Array | null): string[] {
  if (pkt === null) return [];
  const v = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  const n = v.getUint16(2, true);
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(r.reg.getByEntityId(v.getUint16(SWARM_HEADER_BYTES + i * SWARM_RECORD_BYTES, true))!.id);
  return out.sort();
}

function sleepAll(r: Rig, sleeping: boolean): void {
  for (const rec of r.reg.all()) {
    const b = slotBase(rec.slot);
    r.u32[b + SLOT_FLAGS_OFF] = sleeping ? FLAG_SLEEPING : 0;
  }
}

describe('sensors B2.4: swarm structure records per side', () => {
  it('own, allied, SEEN and FADING structures ride; a GONE enemy one does not; drones and rocks untouched', () => {
    const r = rig();
    const enc = new BinarySwarmBroadcast();
    const me = enc.encode(r.reg, r.f32, r.u32, FULL_TICK, undefined, FULL_TICK, r.views.forSide('me'));
    expect(ids(r, me)).toEqual(['ally', 'drone', 'fading', 'own', 'rock', 'seen']);
    // The foe side: its own three, the drone and rock; mine and my ally's never seen.
    const foe = new BinarySwarmBroadcast().encode(r.reg, r.f32, r.u32, FULL_TICK, undefined, FULL_TICK, r.views.forSide('foe'));
    expect(ids(r, foe)).toEqual(['drone', 'fading', 'hidden', 'rock', 'seen']);
  });

  it('hidden, then SEEN again: resent on the reveal beat\'s decimation ticks even while asleep', () => {
    const r = rig();
    const enc = new BinarySwarmBroadcast();
    sleepAll(r, true);
    enc.encode(r.reg, r.f32, r.u32, FULL_TICK, undefined, FULL_TICK, r.views.forSide('me')); // sleep transition shipped
    r.beat++; // past the first beat's reveals (SEEN / FADING met for the first time)
    // Asleep and quiet: nothing on a decimation tick.
    expect(ids(r, enc.encode(r.reg, r.f32, r.u32, DECIMATION_TICK, undefined, DECIMATION_TICK, r.views.forSide('me')))).toEqual([]);
    r.states.set('hidden', SENSOR_SEEN);
    r.beat++;
    const v = r.views.forSide('me');
    expect(ids(r, enc.encode(r.reg, r.f32, r.u32, DECIMATION_TICK, undefined, DECIMATION_TICK, v))).toEqual(['hidden']);
    expect(ids(r, enc.encode(r.reg, r.f32, r.u32, QUIET_TICK, undefined, QUIET_TICK, v))).toEqual([]); // decimation ticks only
    r.beat++;
    expect(ids(r, enc.encode(r.reg, r.f32, r.u32, DECIMATION_TICK, undefined, DECIMATION_TICK, r.views.forSide('me')))).toEqual([]); // one beat only
  });

  it('goes GONE: left out from then on (no record, so the client keeps its memory image)', () => {
    const r = rig();
    const enc = new BinarySwarmBroadcast();
    expect(ids(r, enc.encode(r.reg, r.f32, r.u32, FULL_TICK, undefined, FULL_TICK, r.views.forSide('me')))).toContain('seen');
    r.states.set('seen', SENSOR_GONE);
    r.beat++;
    expect(ids(r, enc.encode(r.reg, r.f32, r.u32, FULL_TICK * 2, undefined, FULL_TICK * 2, r.views.forSide('me')))).not.toContain('seen');
  });

  it('a filter that hides nothing is byte-identical to no filter', () => {
    const a = rig(), b = rig();
    for (const x of [a, b]) for (const id of ['hidden', 'fading']) x.states.set(id, SENSOR_SEEN);
    a.beat = 0; b.beat = 0; // no reveals
    const encA = new BinarySwarmBroadcast(), encB = new BinarySwarmBroadcast();
    for (const tick of [FULL_TICK, 61, DECIMATION_TICK, QUIET_TICK]) {
      const pa = encA.encode(a.reg, a.f32, a.u32, tick, undefined, tick);
      const pb = encB.encode(b.reg, b.f32, b.u32, tick, undefined, tick, {
        hides: () => false, revealed: () => false,
      });
      expect(pb === null ? null : Array.from(pb)).toEqual(pa === null ? null : Array.from(pa));
    }
  });

  it('switch off: the room passes no filter, so the packet is byte-identical to before', () => {
    const w = structureWorld(false);
    w.beat();
    const filter = w.s.structureViewFor('me');
    expect(filter).toBeUndefined();
    const a = rig(), b = rig();
    const pa = new BinarySwarmBroadcast().encode(a.reg, a.f32, a.u32, FULL_TICK, undefined, FULL_TICK);
    const pb = new BinarySwarmBroadcast().encode(b.reg, b.f32, b.u32, FULL_TICK, undefined, FULL_TICK, filter);
    expect(Array.from(pb!)).toEqual(Array.from(pa!));
    expect(ids(b, pb)).toHaveLength(7);
  });
});

describe('sensors B2.4: cost (printed, never asserted)', () => {
  it('per-client encode with and without the filter; per-side beat rebuild', () => {
    const N = 600;
    const sab = new SharedArrayBuffer(SAB_TOTAL_BYTES);
    const f32 = new Float32Array(sab), u32 = new Uint32Array(sab);
    const reg = new SwarmEntityRegistry();
    const owners = new Map<string, string>();
    for (let i = 0; i < N; i++) {
      const id = `s${i}`;
      reg.register(id, i + 1, SWARM_KIND_STRUCTURE, 20, i * 50, 0, 0);
      f32[slotBase(i + 1) + SLOT_X_OFF] = i * 50;
      owners.set(id, i % 3 === 0 ? 'me' : 'foe');
    }
    const list = [...owners].map(([id, owner]) => ({ id, owner }));
    let beat = 1;
    const views = new SideStructureViews({
      beat: () => beat, stateOf: (_s, id) => (id.endsWith('1') ? SENSOR_SEEN : SENSOR_GONE),
      structures: () => list, entityIdOf: (id) => reg.get(id)?.entityId, idOfEntity: (n) => reg.getByEntityId(n)?.id,
    });
    const enc = new BinarySwarmBroadcast();
    const ROUNDS = 2000;
    const time = (fn: () => void): number => {
      const t0 = performance.now(); fn();
      return performance.now() - t0;
    };
    const v = views.forSide('me');
    const base = time(() => { for (let k = 0; k < ROUNDS; k++) enc.encode(reg, f32, u32, 60, undefined, 60); });
    const filt = time(() => { for (let k = 0; k < ROUNDS; k++) enc.encode(reg, f32, u32, 60, undefined, 60, v); });
    // Overhead alone: a filter that sends every structure (the per-record byte read).
    const all = new SideStructureViews({
      beat: () => 1, stateOf: () => SENSOR_SEEN, structures: () => list,
      entityIdOf: (id) => reg.get(id)?.entityId, idOfEntity: (n) => reg.getByEntityId(n)?.id,
    }).forSide('me');
    const over = time(() => { for (let k = 0; k < ROUNDS; k++) enc.encode(reg, f32, u32, 60, undefined, 60, all); });
    const angles: number[] = [];
    let an = 0;
    for (let i = 0; i < 60; i++) an = encodeStructureMountAngles(angles, an, i, [0.5, 0.25]);
    angles.length = an;
    const cut = time(() => { for (let k = 0; k < ROUNDS; k++) v.mountAngles(angles, k); });
    const REB = 200;
    const reb = time(() => { for (let k = 0; k < REB; k++) { beat++; views.forSide('me'); } });
    console.log(`[B2.4 cost] ${N} structures: full encode ${(base / ROUNDS * 1000).toFixed(1)} us/client unfiltered, ` +
      `${(filt / ROUNDS * 1000).toFixed(1)} us/client filtered (2/3 hidden), ${(over / ROUNDS * 1000).toFixed(1)} us/client filter hiding none; ` +
      `side rebuild ${(reb / REB * 1000).toFixed(1)} us/side/beat; 60-turret angle cut ${(cut / ROUNDS * 1000).toFixed(1)} us/side/round`);
    expect(v.stats.fallbacks).toBe(0);
  });
});

describe('sensors B1: ship drones per side in the swarm packet', () => {
  /** Drones of side 'me' and 'foe' (one a capital), and a rock; picture states by id. */
  function shipRig(): Rig & { ships: BeatShips } {
    const sab = new SharedArrayBuffer(SAB_TOTAL_BYTES);
    const ships = new BeatShips();
    const r = {
      reg: new SwarmEntityRegistry(), f32: new Float32Array(sab), u32: new Uint32Array(sab),
      owners: new Map(), states: new Map<string, SensorState>(), beat: 1, views: undefined as unknown as SideStructureViews, ships,
    };
    const sides = new Map<string, string>();
    const kinds = new Map<string, string>();
    let slot = 1;
    const add = (id: string, kind: number, side?: string, shipKind = 'fighter'): void => {
      const s = slot++;
      r.reg.register(id, s, kind as 0, 20, s * 100, 0, 0);
      r.f32[slotBase(s) + SLOT_X_OFF] = s * 100;
      if (side !== undefined) { sides.set(id, side); kinds.set(id, shipKind); }
    };
    add('mine', SWARM_KIND_DRONE, 'me');
    add('seen', SWARM_KIND_DRONE, 'foe');
    add('fading', SWARM_KIND_DRONE, 'foe');
    add('hidden', SWARM_KIND_DRONE, 'foe');
    add('cap', SWARM_KIND_DRONE, 'foe', 'battleship');
    add('rock', 0);
    r.states.set('seen', SENSOR_SEEN);
    r.states.set('fading', SENSOR_FADING);
    const list = (): void => {
      ships.begin();
      for (const [id, side] of sides) ships.add(id, side, r.reg.get(id)!.entityId, isSensorHiddenKind(kinds.get(id)));
    };
    list();
    r.views = new SideStructureViews({
      beat: () => r.beat, stateOf: (_s, id) => r.states.get(id) ?? SENSOR_GONE, structures: () => [],
      entityIdOf: (id) => r.reg.get(id)?.entityId, idOfEntity: (n) => r.reg.getByEntityId(n)?.id,
      ships: () => ships, droneSideOf: (id) => sides.get(id), droneKindOf: (id) => kinds.get(id),
    });
    return r;
  }

  it('own, SEEN, FADING and the capital ride; a GONE enemy drone does not; rocks untouched', () => {
    const r = shipRig();
    const me = new BinarySwarmBroadcast().encode(r.reg, r.f32, r.u32, FULL_TICK, undefined, FULL_TICK, r.views.forSide('me'));
    expect(ids(r, me)).toEqual(['cap', 'fading', 'mine', 'rock', 'seen']);
    const foe = new BinarySwarmBroadcast().encode(r.reg, r.f32, r.u32, FULL_TICK, undefined, FULL_TICK, r.views.forSide('foe'));
    expect(ids(r, foe)).toEqual(['cap', 'fading', 'hidden', 'rock', 'seen']); // 'mine' is GONE for the foe
  });

  it('hidden, then SEEN: resent on the reveal beat\'s decimation ticks even out of interest', () => {
    const r = shipRig();
    const enc = new BinarySwarmBroadcast();
    const none = new Set<number>();
    enc.encode(r.reg, r.f32, r.u32, FULL_TICK, none, FULL_TICK, r.views.forSide('me'));
    r.beat++;
    r.states.set('hidden', SENSOR_SEEN);
    r.beat++;
    const v = r.views.forSide('me');
    expect(v.revealed(r.reg.get('hidden')!.entityId)).toBe(true);
    expect(ids(r, enc.encode(r.reg, r.f32, r.u32, DECIMATION_TICK, none, DECIMATION_TICK, v))).toContain('hidden');
    r.states.set('hidden', SENSOR_GONE);
    r.beat++;
    expect(ids(r, enc.encode(r.reg, r.f32, r.u32, FULL_TICK * 3, undefined, FULL_TICK * 3, r.views.forSide('me')))).not.toContain('hidden');
  });

  it('a drone spawned since the beat is decided on the spot: an enemy one hidden, a capital shown', () => {
    const r = shipRig();
    r.ships.begin(); // nothing listed this beat
    r.beat++;
    const v = r.views.forSide('me');
    expect(ids(r, new BinarySwarmBroadcast().encode(r.reg, r.f32, r.u32, FULL_TICK, undefined, FULL_TICK, v)))
      .toEqual(['cap', 'fading', 'mine', 'rock', 'seen']);
    expect(v.stats.fallbacks).toBeGreaterThan(0);
  });
});
