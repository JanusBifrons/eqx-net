/**
 * structure-restyle 3b — a ship parked on its own freight dock's crane bay
 * belongs to that bay, even when a Capital (a hover drop-off) is nearer and
 * in range. `CraneBays.visitDepositor` checks the bay first; this drives the
 * real dwell over a fake host whose hover picker always offers the Capital
 * (synthetic distances: no room layout can stage this since the Capital grew,
 * see `tests/integration/sectorRoom/dockCraneDwell.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { CraneBays, type CraneBayHost } from './craneBays.js';
import { FREIGHT_DOCK_BAY, craneBayWorldCentre } from '../../../core/articulation/rigCatalogue.js';
import { getShipKind } from '../../../shared-types/shipKinds.js';
import type { Hold } from '../../../shared-types/goods.js';
import type { LootCollector } from '../../cargo/LootSubsystem.js';
import type { StructureRecord } from '../../structures/StructureRegistry.js';

/** Own built dock at the origin and own Capital at (cx, cy); one still ship
 *  at (x, y) carrying goods. The hover picker always returns the Capital, as
 *  if it were the nearest drop-off in range. Runs the dwell for `ticks`. */
function run(x: number, y: number, cx: number, cy: number, ticks = 600): { deposits: string[]; clips: string[] } {
  const dock = {
    id: 'dock-1', kind: 'freight_dock', x: 0, y: 0, rot: 0, owner: 'p1', isConstructed: true,
    hold: { goods: {}, blueprints: [] },
  } as unknown as StructureRecord;
  const cap = {
    id: 'cap-1', kind: 'capital', x: cx, y: cy, rot: 0, owner: 'p1', isConstructed: true,
    hold: { goods: {}, blueprints: [] },
  } as unknown as StructureRecord;
  const ship: LootCollector = {
    playerId: 'p1', shipInstanceId: 'ship-1', x, y, angle: 0,
    vx: 0, vy: 0, shieldUp: false, capacity: 100, kind: getShipKind(null),
  };
  let hold: Hold | undefined = { goods: { alloy: 3 }, blueprints: [] };
  let tick = 1000;
  const deposits: string[] = [];
  const clips: string[] = [];
  const all = [dock, cap];
  const host = {
    structures: () => ({ get: (id: string) => all.find((r) => r.id === id), all: () => all, size: all.length }),
    lootCollectors: { forEach: (fn: (c: LootCollector) => void) => fn(ship), fillShip: () => false },
    manualCargo: new Set<string>(),
    serverTick: () => tick,
    storage: () => ({
      nearestOwnStorage: () => cap,
      nearestHoverDropOff: () => cap,
      deposit: (_s: string, _p: string, target: StructureRecord) => { deposits.push(target.id); const m = hold!; hold = undefined; return m; },
      loadOutlet: () => ({ goods: {}, blueprints: [] }),
      outletLoadWeight: () => 0,
    }),
    shipHold: () => hold,
    autoUnloadOn: () => true,
    startStructureRigClip: (id: string, clipId: string | null, target?: { x: number; y: number }) => {
      clips.push(`${id}:${clipId}`);
      const r = all.find((s) => s.id === id)!;
      r.rigClip = clipId === null ? null : { clipId, startTick: tick, target };
      return true;
    },
    noteDeposited: () => {},
  } as unknown as CraneBayHost;
  const bays = new CraneBays(host);
  for (let t = 0; t < ticks; t += 6) { bays.tick(); tick += 6; }
  return { deposits, clips };
}

describe('crane bay priority: the bay beats a nearer Capital', () => {
  const bay = craneBayWorldCentre(FREIGHT_DOCK_BAY, 0, 0, 0);

  it('a still ship on its dock bay is served by the crane, never the nearer Capital', () => {
    // Capital 100 u from the ship; the dock's centre is several hundred away.
    const { deposits, clips } = run(bay.x, bay.y, bay.x + 100, bay.y);
    expect(clips).toContain('dock-1:arm-reach');
    expect(deposits).toEqual(['dock-1']);
    expect(clips.some((c) => c.startsWith('cap-1')), 'the Capital is never touched').toBe(false);
  });

  it('control: the same ship off the bay hover-deposits into that Capital', () => {
    const { deposits, clips } = run(bay.x + 2000, bay.y, bay.x + 2100, bay.y);
    expect(deposits).toEqual(['cap-1']);
    expect(clips).toEqual([]);
  });
});
