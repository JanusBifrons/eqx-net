/**
 * Sensors B1d: in a sensors room the owner table rides as per-view owner
 * rows (`structureOwnerRows`: index → { id, name }) and the string tables
 * stay empty. `StructureRowSync` reads either, into the one shared table
 * `MineSync` and the beam links read too. The server side (rows per client
 * view, the shape a client decodes): `tests/integration/wire/leftoverViews.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { StructureRowSync } from './structureRowSync.js';

const row = (ownerIdx: number) => ({ ownerIdx, flags: 1, hpPct: 100, connTo: [] as number[] });

describe('StructureRowSync — owner rows (sensors B1d)', () => {
  it('a row\'s owner and name come from the owner rows; a renamed owner re-decodes', () => {
    const owners = new Map([['0', { id: 'pA', name: 'Ada' }], ['1', { id: 'npc:robots:b1', name: '' }]]);
    const state = { structures: new Map([['100', row(1)], ['101', row(0)]]), structureOwnerRows: owners };
    const mirror = { swarm: new Map() } as unknown as RenderMirror;
    const tables = { ids: [] as string[], names: [] as string[] };
    const sync = new StructureRowSync(mirror, tables);
    sync.sync({ state });
    expect(tables.ids.slice(0, 2)).toEqual(['pA', 'npc:robots:b1']);
    expect(mirror.structures!.get(100)!.owner).toBe('npc:robots:b1');
    expect(mirror.structures!.get(101)!.ownerName).toBe('Ada');
    owners.set('1', { id: 'npc:robots:b1', name: 'Robots' });
    sync.sync({ state });
    expect(mirror.structures!.get(100)!.ownerName).toBe('Robots');
  });

  it('no owner rows (every other room): the string tables, as before', () => {
    const state = { structures: new Map([['100', row(0)]]), structureOwners: new Map([['0', 'pB']]), structureOwnerNames: new Map([['0', 'Bo']]) };
    const mirror = { swarm: new Map() } as unknown as RenderMirror;
    const tables = { ids: [] as string[], names: [] as string[] };
    new StructureRowSync(mirror, tables).sync({ state });
    expect([mirror.structures!.get(100)!.owner, mirror.structures!.get(100)!.ownerName]).toEqual(['pB', 'Bo']);
  });
});
