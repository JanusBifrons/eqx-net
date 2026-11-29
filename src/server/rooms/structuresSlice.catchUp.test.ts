import { describe, it, expect, vi } from 'vitest';
import { StructuresSliceSync, type StructuresSliceHost } from './structuresSlice.js';
import { SLEEP_CATCHUP_PULSES_PER_TICK } from './pulseCatchUp.js';

// The decorated Colyseus schema does not load under the unit config; gridTick never builds one.
vi.mock('./schema/SectorState.js', () => ({ StructureState: class {} }));

/** Empty-sectors S4: a woken sector's grid tick runs the pulses it missed. */
function setup(size = 1) {
  const n = { grid: 0, production: 0, teleporters: 0, labs: 0, rebuild: 0 };
  const reg = { size };
  const host = {
    gameClock: { now: () => 0 },
    hostileActs: () => ({ sweep: () => {} }),
    patrols: { count: 0, tick: () => {} },
    gateGuard: { sweep: () => {} },
    structureRegistry: reg,
    structureGrid: () => ({ pulse: () => { n.grid++; return { flashed: [], material: 'minerals' }; } }),
    production: () => ({ pulse: () => { n.production++; } }),
    teleporters: () => ({ pulse: () => { n.teleporters++; } }),
    researchLabs: () => ({ pulse: () => { n.labs++; } }),
    storage: () => ({ flushDirty: () => {} }),
    shieldWalls: () => ({ update: () => {} }),
    rebuildStructuresSlice: () => { n.rebuild++; },
    broadcastGridPulse: () => {},
  } as unknown as StructuresSliceHost;
  return { sync: new StructuresSliceSync(host), n, reg };
}

describe('StructuresSliceSync grid catch-up after a sleep', () => {
  it('runs the owed pulses a chunk per tick, then one normal pulse', () => {
    const { sync, n } = setup();
    sync.catchUp.owe(45_000, 1_000);
    sync.gridTick();
    expect(n).toMatchObject({ grid: SLEEP_CATCHUP_PULSES_PER_TICK + 1, production: 31, teleporters: 31, labs: 31, rebuild: 1 });
    sync.gridTick();
    expect(n.grid).toBe(31 + 16);
    sync.gridTick();
    expect(n.grid).toBe(31 + 16 + 1);
    expect(n.rebuild).toBe(3);
  });

  it('a sector with no structures owes nothing', () => {
    const { sync, n, reg } = setup(0);
    sync.catchUp.owe(10_000, 1_000);
    sync.gridTick();
    expect(sync.catchUp.pending).toBe(0);
    reg.size = 1;
    sync.gridTick();
    expect(n.grid).toBe(1);
  });
});
