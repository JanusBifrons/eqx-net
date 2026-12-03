/**
 * Sensors B2.1 (#15): the server's per-side structure memory and the client's
 * S8 memory (`rememberStructures`, filling `mirror.sensorContacts.memory`)
 * remember the same structures, the same way. One sequence of seen / unseen /
 * damaged / destroyed / captured beats drives both: the server through a real
 * `SensorSubsystem`, the client through what the wire would give it (the
 * side's `sns` list, the structure rows and swarm poses). Fails if the two
 * sides stop sharing the rule in `shared-types/sensors/structureMemory.ts`.
 *
 * Sensors B2.3: a third client gets ONLY the server's remembered list
 * (`snsMem`: no structure rows, no poses, as when the side's rows are hidden)
 * and must end with the same remembered set.
 *
 * Sensors B2.6: the memo carries the owner and its display name; all three
 * memories must agree on them too.
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '../../src/core/contracts/IRenderer.js';
import { SensorContactTable } from '../../src/shared-types/sensors/sensorWire.js';
import type { StructureMemo } from '../../src/shared-types/sensors/structureMemory.js';
import { slotBase, SLOT_ANGLE_OFF, SLOT_X_OFF } from '../../src/shared-types/sabLayout.js';
import { getStructureKind } from '../../src/shared-types/structureKinds.js';
import { effectiveStructureMaxHealth } from '../../src/core/leveling/structureLevel.js';
import { freezeSensorGhosts } from '../../src/client/sensors/sensorFogView.js';
import { EYE, FAR, structureWorld, type StructureWorld } from '../../src/server/sensors/__fixtures__/structureWorld.js';

/** The client's view of the server world after a beat (what the wire carries). */
function clientMirror(w: StructureWorld, table: SensorContactTable): RenderMirror {
  const swarm = new Map<number, unknown>(), structures = new Map<number, unknown>();
  for (const r of w.structures.values()) {
    swarm.set(r.entityId, { kind: 2, shipKind: r.kind, x: r.x, y: r.y, vx: 0, vy: 0, angle: w.f[slotBase(r.slot) + SLOT_ANGLE_OFF], radius: r.radius });
    const hpMax = effectiveStructureMaxHealth(getStructureKind(r.kind).maxHealth, r.level);
    const hp = w.health.get(r.id) ?? hpMax;
    const building = !r.isConstructed && r.constructionCost > 0;
    structures.set(r.entityId, {
      owner: r.owner, ownerName: w.ownerNames.get(r.owner), built: r.isConstructed, powered: true,
      buildPct: Math.fround(building ? r.constructionProgress / r.constructionCost : 0),
      hpPct: Math.round((Math.max(0, hp) / hpMax) * 100) / 100,
    });
  }
  return {
    localPlayerId: 'me', sensors: true, sensorContacts: table,
    ships: new Map([['me', { x: w.f[slotBase(0) + SLOT_X_OFF], y: 0, vx: 0, vy: 0, angle: 0, kind: 'scout', ownerPlayerId: 'me', isActive: true }]]),
    swarm, structures, localGroups: [], localLockedBy: [],
  } as unknown as RenderMirror;
}

const snapshot = (entries: Iterable<[number, StructureMemo]>): [number, StructureMemo][] =>
  [...entries].map(([id, m]): [number, StructureMemo] => [id, { ...m }]).sort((a, b) => a[0] - b[0]);

describe('structure memory parity (sensors B2.1)', () => {
  it('server side memory == client S8 memory over seen, unseen, damaged, destroyed and captured beats', () => {
    const w = structureWorld();
    w.ownerNames.set('enemy', 'Enemy base'); // B2.6: the owner rides the memo on every path
    const b1 = w.addStructure('b1', 1, FAR, 0, 0.5);
    const b2 = w.addStructure('b2', 2, FAR + 300, 200, 1.2);
    w.addStructure('b3', 3, -FAR, 0, 0); // never seen
    const table = new SensorContactTable(() => w.t / 1000);
    const client = {};
    const wireOnly = new SensorContactTable(() => w.t / 1000);
    const wireOnlyMirror = { localPlayerId: 'me', sensors: true, sensorContacts: wireOnly, ships: new Map(), swarm: new Map(), structures: new Map(), localGroups: [], localLockedBy: [] } as unknown as RenderMirror;
    const near = (): void => w.moveMe(FAR - EYE / 2);
    const far = (): void => w.moveMe(0);
    const steps: (() => void)[] = [
      () => far(),
      () => near(), // b1, b2 SEEN
      () => far(), // lost
      () => { w.health.set('b1', 10); b2.isConstructed = false; b2.constructionCost = 100; b2.constructionProgress = 40; },
      () => near(), // refreshed
      () => { w.structures.delete('b2'); }, // destroyed while seen
      () => far(),
      () => { w.structures.delete('b1'); }, // destroyed out of sight
      () => undefined,
      () => near(), // the spot is seen: forgotten
      () => { w.addStructure('b4', 4, FAR, 100, 0.3); },
      () => far(),
      () => { w.structures.get('b4')!.owner = 'me'; }, // captured
      () => { w.structures.get('b4')!.owner = 'enemy'; },
    ];
    let compared = 0, owners = 0;
    for (const step of steps) {
      step();
      w.beat();
      const wire = w.s.wireFor(client, 'me');
      const memWire = w.s.memoryWireFor(client, 'me'); // B2.3: rides the same snapshot
      expect(memWire).toBeDefined();
      wireOnly.apply(wire ?? []);
      wireOnly.adoptMemory(memWire);
      freezeSensorGhosts(wireOnlyMirror);
      table.apply(wire ?? []);
      freezeSensorGhosts(clientMirror(w, table));
      const server: [number, StructureMemo][] = [];
      w.s.forEachRemembered('me', (memo, id) => { server.push([id, memo]); });
      expect(snapshot(server), `beat ${w.t / 1000}`).toEqual(snapshot(table.memory.structures));
      expect(snapshot(wireOnly.memory.structures), `wire-only beat ${w.t / 1000}`).toEqual(snapshot(server));
      compared += server.length;
      for (const [, m] of server) if (m.owner === 'enemy' && m.ownerName === 'Enemy base') owners++;
    }
    expect(compared).toBeGreaterThan(8); // the sequence really remembered things
    expect(owners).toBeGreaterThan(0); // and compared owners
    expect(b1.entityId).toBe(101);
  });
});
