/**
 * Cold sectors D4 — a cargo pad fired by its rules with nobody aboard jumps
 * to a partner in an unloaded sector without loading it: its cycle runs on
 * the near end alone and the swap goes to the far pad's stand-in
 * (`PartnerLink.cold`). With a player aboard it builds the far sector instead
 * (C10d), so the pilot always arrives in a live room.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const warmed: string[] = [];
vi.mock('../teleport/TeleportBroker.js', () => ({
  getTeleportBroker: () => ({ warm: (k: string) => warmed.push(k) }),
}));

import { TeleporterSubsystem, type PartnerLink, type TeleporterHooks } from './TeleporterSubsystem.js';
import type { StructureRecord, StructureRegistry } from './StructureRegistry.js';
import type { StorageService } from '../cargo/StorageService.js';
import type { ColdPadEnd } from '../cargo/tradeNetwork.js';
import { DEFAULT_TELEPORT_RULES, TP_PHASE } from '../../shared-types/teleport.js';

function setup(aboard: number) {
  const pad = {
    id: 'pad', uid: 'pad-a', owner: 'p1', kind: 'teleporter', x: 0, y: 0, isConstructed: true,
    tpPartner: { sectorKey: 'far', uid: 'pad-b' }, tpCharge: 1e9,
    tpRules: { ...DEFAULT_TELEPORT_RULES, whenCharged: true },
  } as unknown as StructureRecord;
  const farRec = { id: 'pad-b', uid: 'pad-b', owner: 'p1', kind: 'teleporter', x: 50, y: 0 } as unknown as StructureRecord;
  const end: ColdPadEnd = { rec: farRec, arrive: () => ({ back: undefined, puts: [], deletes: [] }) };
  const swaps: PartnerLink[] = [];
  const hooks: TeleporterHooks = {
    registry: { all: () => [pad] } as unknown as StructureRegistry,
    storage: {} as StorageService,
    sectorKey: () => 'near',
    isPowered: () => true,
    cycleScale: () => 0.001,
    shipsOnPad: () => aboard,
    onChanged: () => {},
    onSwapRemote: (_a, l) => { swaps.push(l); },
    remoteFind: () => null,
    hopsTo: () => 1,
    coldFind: (sk, uid) => (sk === 'far' && uid === 'pad-b' ? end : null),
  };
  return { sys: new TeleporterSubsystem(hooks), pad, end, swaps };
}

describe('cold sectors D4: a rule-fired cargo pad and an unloaded partner', () => {
  beforeEach(() => { warmed.length = 0; });

  it('runs its cycle alone and swaps with the cold far pad, building nothing', () => {
    const t = setup(0);
    let now = 1_000;
    t.sys.update(now);
    expect(t.pad.tpPhase).not.toBe(TP_PHASE.IDLE);
    for (let i = 0; i < 200 && t.swaps.length === 0; i++) { now += 100; t.sys.update(now); }
    expect(t.swaps).toHaveLength(1);
    expect(t.swaps[0]!.cold).toBe(t.end);
    for (let i = 0; i < 200 && t.pad.tpPhase !== TP_PHASE.IDLE; i++) { now += 100; t.sys.update(now); }
    expect(t.pad.tpPhase).toBe(TP_PHASE.IDLE);
    expect(t.pad.tpArrived).toBe(true); // the far pad's old load unloads here
    expect(warmed).toEqual([]);
  });

  it('with a player aboard it builds the far sector and waits for it', () => {
    const t = setup(1);
    expect(t.sys.fire(t.pad, 1_000)).toBe(false);
    expect(warmed).toEqual(['far']);
    expect(t.swaps).toEqual([]);
  });
});
