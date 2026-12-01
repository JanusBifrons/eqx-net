/**
 * Freight dock D7 — convoy haulers spread over a base's bays. The planner
 * lists every reachable bay (`npcBaseTrade` → `bays`: a Freight Terminal's
 * six), and each new hauler takes the bay the fewest active convoys are bound
 * for (`pickConvoyBay`), so three haulers at one terminal park on three
 * different bays; a fourth at a full one-bay dock still goes and waits.
 */
import { describe, expect, it } from 'vitest';
import { FREIGHT_TERMINAL_BAYS, craneBayWorldCentre } from '../../core/articulation/rigCatalogue.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { pickConvoyBay } from './convoyDocking.js';
import type { ConvoyBay } from './convoyRoom.js';
import { npcBaseTrade } from './npcBaseTrade.js';

const OWNER = 'npc:traders:b1';

function rec(id: string, kind: string, x: number, y: number, rot = 0): StructureRecord {
  return { id, kind, x, y, rot, owner: OWNER, isConstructed: true, uid: id + '-uid', radius: 300 } as unknown as StructureRecord;
}

const storage = { tradeSnapshot: () => ({ goods: {}, freeCapacity: 1000 }) } as unknown as Parameters<typeof npcBaseTrade>[1];

describe('Freight Terminal: convoy haulers spread over its bays (D7)', () => {
  it('the planner lists all six terminal bays, in bay order, turned with the terminal', () => {
    const t = rec('term', 'freight_terminal', 4000, -2000, 120);
    const recs = [rec('cap', 'capital', 0, 0), t];
    const [base] = npcBaseTrade({ all: () => recs }, storage);
    expect(base?.bays).toHaveLength(6);
    expect(base!.bay).toEqual(base!.bays![0]);
    FREIGHT_TERMINAL_BAYS.forEach((b, i) => {
      const at = craneBayWorldCentre(b, t.x, t.y, 120);
      expect(base!.bays![i]).toEqual({ dockId: 'term', x: at.x, y: at.y });
    });
  });

  it('three haulers launched one after another take three different bays', () => {
    const bays: ConvoyBay[] = [0, 1, 2, 3, 4, 5].map((i) => ({ dockId: 'term', x: i * 100, y: 0 }));
    const end = { bay: bays[0]!, bays };
    const active: Array<{ from: { bay?: ConvoyBay }; to: { bay?: ConvoyBay } }> = [];
    const picked: ConvoyBay[] = [];
    for (let k = 0; k < 3; k++) {
      const b = pickConvoyBay(end, active)!;
      picked.push(b);
      active.push({ from: {}, to: { bay: b } });
    }
    expect(new Set(picked.map((b) => b.x)).size).toBe(3);
    expect(picked[0]).toBe(bays[0]);
  });

  it('a claim at either end counts; a full one-bay dock still gives its bay (the hauler waits)', () => {
    const bays: ConvoyBay[] = [{ dockId: 'd', x: 0, y: 0 }, { dockId: 'd', x: 1, y: 0 }];
    expect(pickConvoyBay({ bays }, [{ from: { bay: { dockId: 'd', x: 0, y: 0 } }, to: {} }])).toBe(bays[1]);
    const one: ConvoyBay = { dockId: 'small', x: 5, y: 5 };
    expect(pickConvoyBay({ bay: one }, [{ from: {}, to: { bay: one } }])).toBe(one);
    expect(pickConvoyBay({}, [])).toBeUndefined();
  });
});
