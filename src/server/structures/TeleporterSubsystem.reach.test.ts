/**
 * Teleporter roles R1 — `pair()` obeys the reach rule (`pairReachOk`): a
 * small pad pairs only in its own sector, a large pad only with another.
 */
import { describe, expect, it } from 'vitest';
import { TeleporterSubsystem, type TeleporterHooks } from './TeleporterSubsystem.js';
import type { StructureRecord } from './StructureRegistry.js';

function room(sectorKey: string, recs: StructureRecord[]): TeleporterSubsystem {
  const hooks = {
    registry: { all: () => recs },
    storage: {},
    sectorKey: () => sectorKey,
    isPowered: () => true,
    cycleScale: () => 1,
    shipsOnPad: () => 0,
    onChanged: () => undefined,
  } as unknown as TeleporterHooks;
  return new TeleporterSubsystem(hooks);
}

const pad = (kind: string, uid: string): StructureRecord =>
  ({ id: uid, uid, kind, owner: 'p1', x: 0, y: 0, isConstructed: true }) as unknown as StructureRecord;

describe('TeleporterSubsystem.pair — reach (teleporter roles R1)', () => {
  it('pairs two small pads in one sector', () => {
    const a = pad('teleporter', 'a'), b = pad('teleporter', 'b');
    expect(room('s1', [a, b]).pair(a, b)).toBe(true);
    expect(a.tpPartner).toEqual({ sectorKey: 's1', uid: 'b' });
  });

  it('refuses two large pads in one sector', () => {
    const a = pad('teleporter_large', 'a'), b = pad('teleporter_large', 'b');
    expect(room('s1', [a, b]).pair(a, b)).toBe(false);
    expect(a.tpPartner).toBeUndefined();
  });

  it('refuses small pads across sectors and pairs large ones', () => {
    const a = pad('teleporter', 'a'), b = pad('teleporter', 'b');
    expect(room('s1', [a]).pair(a, b, room('s2', [b]))).toBe(false);
    expect(a.tpPartner).toBeUndefined();
    const la = pad('teleporter_large', 'la'), lb = pad('teleporter_large', 'lb');
    expect(room('s1', [la]).pair(la, lb, room('s2', [lb]))).toBe(true);
    expect(lb.tpPartner).toEqual({ sectorKey: 's1', uid: 'la' });
  });

  it('refuses a small pad with a large one', () => {
    const a = pad('teleporter', 'a'), b = pad('teleporter_large', 'b');
    expect(room('s1', [a, b]).pair(a, b)).toBe(false);
  });

  it('still pairs pocket pads in one sector (seedPocketPads)', () => {
    const a = pad('pocket_pad', 'a'), b = pad('pocket_pad', 'b');
    expect(room('s1', [a, b]).pair(a, b)).toBe(true);
  });
});
