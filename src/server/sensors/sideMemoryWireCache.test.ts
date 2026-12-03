/**
 * Sensors B2.3: each side's remembered enemy structures on the wire
 * (`snsMem`, `SideMemoryWireCache`): full list once per beat, built once per
 * side, a forgotten structure leaves the list, the welcome carries it, switch
 * off sends nothing. Guide: docs/architecture/sensors.md "B2.3 remembered
 * list on the wire".
 */
import { describe, expect, it } from 'vitest';
import { Packr } from '@colyseus/msgpackr';
import { WelcomeSchema } from '../../shared-types/messages.js';
import { StructureMemory, type StructureMemo } from '../../shared-types/sensors/structureMemory.js';
import { STRUCTURE_MEMORY_STRIDE, adoptStructureMemory, type StructureMemoryWire } from '../../shared-types/sensors/structureMemoryWire.js';
import { EYE, FAR, KIND, structureWorld, type StructureWorld } from './__fixtures__/structureWorld.js';

const near = (w: StructureWorld): void => w.moveMe(FAR - EYE / 2);
const far = (w: StructureWorld): void => w.moveMe(0);

/** Entity ids listed in a wire list. */
function ids(wire: StructureMemoryWire | undefined): number[] {
  const out: number[] = [];
  if (wire === undefined) return out;
  const end = Array.isArray(wire[wire.length - 1]) ? wire.length - 1 : wire.length; // B2.6 owner table
  for (let i = 1; i < end; i += STRUCTURE_MEMORY_STRIDE) out.push(wire[i] as number);
  return out.sort((a, b) => a - b);
}

function serverMemory(w: StructureWorld, side = 'me'): [number, StructureMemo][] {
  const out: [number, StructureMemo][] = [];
  w.s.forEachRemembered(side, (m, id) => { out.push([id, { ...m }]); });
  return out.sort((a, b) => a[0] - b[0]);
}

function world(enabled = true): StructureWorld {
  const w = structureWorld(enabled);
  w.addStructure('b1', 1, FAR, 0, 0.5);
  w.addStructure('b2', 2, FAR + 200, 100, 1.25);
  return w;
}

describe('sensors B2.3: remembered list on the wire (server)', () => {
  it('lists what the side remembers after each beat, as [stamp, entries...]', () => {
    const w = world();
    const c = {};
    w.beat();
    expect(w.s.memoryWireFor(c, 'me')).toEqual([1]); // nothing seen yet: header only
    near(w);
    w.health.set('b1', 10);
    w.beat();
    const wire = w.s.memoryWireFor(c, 'me')!;
    expect(wire[0]).toBe(2);
    expect(ids(wire)).toEqual([101, 102]);
    const i = wire.indexOf(101);
    expect(wire.slice(i, i + STRUCTURE_MEMORY_STRIDE)).toEqual(
      [101, KIND, FAR, 0, Math.fround(0.5), expect.any(Number), 1, 1, expect.any(Number), 2]);
    expect(wire[i + 8]).toBeLessThan(1); // damaged hull fraction rides
  });

  it('once per beat per recipient; the side list is built once and shared', () => {
    const w = world();
    near(w);
    const a = {}, b = {}, enemy = {};
    w.beat();
    const wa = w.s.memoryWireFor(a, 'me');
    const wb = w.s.memoryWireFor(b, 'me');
    expect(wa).toBeDefined();
    expect(wb).toBe(wa); // same array by reference
    expect(w.s.memoryWire.builds).toBe(1);
    expect(w.s.memoryWireFor(a, 'me')).toBeUndefined(); // already had this beat's
    expect(w.s.memoryWireFor(enemy, 'enemy')).toEqual([1]); // its own side: own bases are never remembered
    expect(w.s.memoryWire.builds).toBe(2);
    for (let k = 0; k < 5; k++) {
      w.beat();
      const again = w.s.memoryWireFor(a, 'me');
      expect(again).toBe(wa); // reused array, no per-beat allocation once warm (#14)
      w.s.memoryWireFor(b, 'me');
    }
    expect(w.s.memoryWire.builds).toBe(2 + 5);
  });

  it('rides the same snapshot as sns (same beat cadence)', () => {
    const w = world();
    near(w);
    const c = {};
    for (let k = 0; k < 3; k++) {
      w.beat();
      expect(w.s.wireFor(c, 'me') !== undefined).toBe(w.s.memoryWireFor(c, 'me') !== undefined);
      expect(w.s.wireFor(c, 'me')).toBeUndefined();
      expect(w.s.memoryWireFor(c, 'me')).toBeUndefined();
    }
  });

  it('a death the side learns of leaves the list; one out of sight stays until the spot is seen', () => {
    const w = world();
    const c = {};
    const table = new StructureMemory();
    const step = (): StructureMemoryWire => { w.beat(); const x = w.s.memoryWireFor(c, 'me')!; adoptStructureMemory(table, x); return x; };
    near(w);
    expect(ids(step())).toEqual([101, 102]);
    w.structures.delete('b2'); // destroyed while seen
    expect(ids(step())).toEqual([101]);
    expect(table.structures.has(102)).toBe(false); // gone on the client too, with no row needed
    far(w);
    step();
    w.structures.delete('b1'); // destroyed out of sight
    expect(ids(step())).toEqual([101]); // still remembered as last seen
    near(w);
    expect(ids(step())).toEqual([]); // the spot is seen: forgotten
    expect(table.structures.size).toBe(0);
  });

  it('welcome: the joiner side list, a fresh array that passes the strict schema and adopts to the server memory', () => {
    const w = world();
    near(w);
    w.beat();
    w.beat();
    const fields = w.s.memoryWelcome('me');
    expect(ids(fields.snsMem)).toEqual([101, 102]);
    expect(fields.snsMem).not.toBe(w.s.memoryWireFor({}, 'me')); // not the shared per-beat array
    const base = { type: 'welcome', playerId: 'me', serverTick: 1, sectorKey: 'sandbox', shipInstanceId: 's1', sensors: true };
    const parsed = WelcomeSchema.safeParse({ ...base, ...fields });
    expect(parsed.success).toBe(true);
    const mem = new StructureMemory();
    expect(adoptStructureMemory(mem, parsed.success ? parsed.data.snsMem : undefined)).toBe(true);
    expect([...mem.structures].map(([id, m]): [number, StructureMemo] => [id, { ...m }]).sort((a, b) => a[0] - b[0]))
      .toEqual(serverMemory(w));
    expect(w.s.memoryWelcome('other')).toEqual({ snsMem: [0] }); // a side with no memory yet: header only
  });

  it('switch off: no list, no welcome field', () => {
    const w = world(false);
    near(w);
    w.beat();
    expect(w.s.memoryWireFor({}, 'me')).toBeUndefined();
    expect(w.s.memoryWelcome('me')).toEqual({});
  });

  it('bytes per beat (msgpack, as the WebSocket encodes): printed, and bounded per entry', () => {
    const w = structureWorld();
    for (let k = 0; k < 10; k++) w.addStructure(`b${k}`, k + 1, FAR + k * 40, k * 30, 0.25 * k);
    near(w);
    w.beat();
    const wire = w.s.memoryWireFor({}, 'me')!;
    const n = ids(wire).length;
    const packr = new Packr();
    const bytes = packr.pack({ snsMem: wire }).length;
    const bare = packr.pack({ snsMem: wire.slice(0, -1) }).length; // without the B2.6 owner table
    console.log(`[B2.3] snsMem: ${n} remembered structures = ${bytes} B per beat (${(bytes / Math.max(1, n)).toFixed(1)} B each; owner table ${bytes - bare} B)`);
    expect(n).toBe(10);
    expect(bytes).toBeLessThan(10 + n * 70);
  });
});

describe('sensors B2.6: the owner on the remembered list', () => {
  function baseWorld(): StructureWorld {
    const w = structureWorld();
    w.ownerNames.set('npc:pirates:b1', 'Pirates base');
    w.ownerNames.set('rival', 'Rival');
    for (let k = 0; k < 8; k++) w.addStructure(`p${k}`, k + 1, FAR + k * 40, k * 30, 0, 'npc:pirates:b1', 'turret');
    w.addStructure('r1', 20, FAR, 400, 0, 'rival', 'turret');
    w.addStructure('r2', 21, FAR + 60, 400, 0, 'rival', 'turret');
    return w;
  }

  it('one owner / name pair per distinct owner, an index per entry; the client memo gets both', () => {
    const w = baseWorld();
    near(w);
    w.beat();
    const wire = w.s.memoryWireFor({}, 'me')!;
    const table = wire[wire.length - 1] as Array<number | string>;
    expect(Array.isArray(table)).toBe(true);
    expect(ids(wire)).toHaveLength(10);
    expect(table.slice(10).sort()).toEqual(['Pirates base', 'Rival', 'npc:pirates:b1', 'rival']); // 2 pairs, not 10
    const mem = new StructureMemory();
    expect(adoptStructureMemory(mem, wire)).toBe(true);
    expect(mem.structures.get(101)).toMatchObject({ owner: 'npc:pirates:b1', ownerName: 'Pirates base' });
    expect(mem.structures.get(120)).toMatchObject({ owner: 'rival', ownerName: 'Rival' });
    expect([...mem.structures].map(([id, m]): [number, StructureMemo] => [id, { ...m }]).sort((a, b) => a[0] - b[0]))
      .toEqual(serverMemory(w)); // the server memo carries the owner too
  });

  it('reader-first: a list without the table is still adopted (owner unknown); the welcome schema takes both', () => {
    const w = baseWorld();
    near(w);
    w.beat();
    const wire = w.s.memoryWireFor({}, 'me')!;
    const mem = new StructureMemory();
    expect(adoptStructureMemory(mem, wire.slice(0, -1))).toBe(true);
    expect(mem.structures.size).toBe(10);
    expect(mem.structures.get(101)).toMatchObject({ owner: '', ownerName: '' });
    const base = { type: 'welcome', playerId: 'me', serverTick: 1, sectorKey: 'sandbox', shipInstanceId: 's1', sensors: true };
    expect(WelcomeSchema.safeParse({ ...base, snsMem: wire }).success).toBe(true);
    expect(WelcomeSchema.safeParse({ ...base, snsMem: wire.slice(0, -1) }).success).toBe(true);
    const welcome = w.s.memoryWelcome('me').snsMem!;
    expect(welcome[welcome.length - 1]).not.toBe(wire[wire.length - 1]); // the welcome shares no array with the per-beat list
    expect(welcome[welcome.length - 1]).toEqual(wire[wire.length - 1]);
  });

  it('the table is rebuilt in place each beat (no new array once warm) and switch off sends none', () => {
    const w = baseWorld();
    near(w);
    w.beat();
    const c = {};
    const t1 = w.s.memoryWireFor(c, 'me')!.at(-1);
    w.beat();
    expect(w.s.memoryWireFor(c, 'me')!.at(-1)).toBe(t1);
    const off = structureWorld(false);
    off.addStructure('p0', 1, FAR, 0, 0, 'npc:pirates:b1', 'turret');
    near(off);
    off.beat();
    expect(off.s.memoryWireFor({}, 'me')).toBeUndefined();
  });

  it('bytes: the table vs the owner and name repeated per entry (printed)', () => {
    const w = baseWorld();
    near(w);
    w.beat();
    const wire = w.s.memoryWireFor({}, 'me')!;
    const packr = new Packr();
    const bare = packr.pack({ snsMem: wire.slice(0, -1) }).length;
    const withTable = packr.pack({ snsMem: wire }).length;
    const repeated: Array<number | string> = [];
    w.s.forEachRemembered('me', (m) => { repeated.push(m.owner, m.ownerName); });
    const withRepeats = packr.pack({ snsMem: [...wire.slice(0, -1), repeated] }).length;
    console.log(`[B2.6] snsMem, 10 structures / 2 owners: ${bare} B bare, ${withTable} B with the owner table (+${withTable - bare}), ${withRepeats} B repeating owner + name per entry (+${withRepeats - bare})`);
    expect(withTable).toBeLessThan(withRepeats);
  });
});
