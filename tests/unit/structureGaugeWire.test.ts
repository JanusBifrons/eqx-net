/**
 * Structure-shapes S10 — the gauge data, two-sided (invariant #15): the server
 * row writers fill a row, and the client's `decodeStructureState` must read
 * back the level the server holds, to within
 * one gauge step (and never 0 while anything is left). Every value comes from
 * state the server holds on each sync, so a late joiner's join payload alone
 * rebuilds it (#16). The schema bytes themselves (the fields are declared and
 * survive the encoder) are locked in tests/integration/wire/structureStateWire.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { decodeStructureState, emptyStructureRow } from '../../src/client/net/structureStateDecode.js';
import { GAUGE_STEPS, decodeGaugeSteps, encodeGaugeSteps, type StructureStateView } from '../../src/shared-types/structureStateWire.js';
import { AMMO_SHOTS_PER_UNIT } from '../../src/shared-types/ammo.js';
import { encodeProdFrac } from '../../src/shared-types/production.js';
import { getStructureKind } from '../../src/shared-types/structureKinds.js';
import { SHIELD_WALL_STUN_MS } from '../../src/core/structures/ShieldWall.js';
import { CONNECTION_THROUGHPUT } from '../../src/core/structures/structureGridConstants.js';
import type { StructureRenderState } from '../../src/core/contracts/render/StructureRenderState.js';
import { LabBoard } from '../../src/server/economy/LabBoard.js';
import type { StorageService } from '../../src/server/cargo/StorageService.js';
import { writeGaugeRow } from '../../src/server/structures/structureStateRows.js';
import { ShieldWallManager } from '../../src/server/structures/ShieldWallManager.js';
import { ResearchLabSubsystem, RESEARCH_LAB_KIND } from '../../src/server/structures/ResearchLabSubsystem.js';
import { StructureRegistry, type StructureRecord } from '../../src/server/structures/StructureRegistry.js';

const OWNERS = { ids: ['p1'], names: ['Ada'] };
const STEP = 1 / GAUGE_STEPS;

type Row = Omit<StructureStateView, 'connTo'> & { connTo: StructureStateView['connTo'] };
const NO_LINKS = { length: 0, at: () => undefined };

/** A fresh server row (every field unset, like a new `StructureState`). */
function newRow(): Row {
  return { connTo: NO_LINKS };
}

/** Server row → client row (what the client decodes from it). */
function toClient(st: Row, kind: string): StructureRenderState {
  const out = emptyStructureRow();
  decodeStructureState(st, OWNERS, out, kind);
  return out;
}

/** The client's level must sit within one step ABOVE the server's truth
 *  (steps round up), and read 0 / undefined only when the truth is 0. */
function expectLevel(client: number | undefined, truth: number): void {
  if (truth <= 0) {
    expect(client).toBeUndefined();
    return;
  }
  expect(client).toBeDefined();
  expect(client!).toBeGreaterThanOrEqual(truth - 1e-9);
  expect(client!).toBeLessThanOrEqual(truth + STEP + 1e-9);
}

describe('gauge steps', () => {
  it('round up, cap at full, 0 only for nothing', () => {
    expect(encodeGaugeSteps(0, 40)).toBe(0);
    expect(encodeGaugeSteps(1, 40)).toBe(1);
    expect(encodeGaugeSteps(40, 40)).toBe(GAUGE_STEPS);
    expect(encodeGaugeSteps(99, 40)).toBe(GAUGE_STEPS);
    expect(encodeGaugeSteps(5, 0)).toBe(0);
    expect(encodeGaugeSteps(Number.NaN, 10)).toBe(0);
    expect(decodeGaugeSteps(GAUGE_STEPS)).toBe(1);
    expect(decodeGaugeSteps(undefined)).toBe(0);
  });
});

describe('S10 ammo gauge: server magazine → client ammoFill', () => {
  for (const [kind, per] of Object.entries(AMMO_SHOTS_PER_UNIT) as Array<[string, number]>) {
    it(`${kind}: every magazine count reads back within a step`, () => {
      for (let ammo = 0; ammo <= per; ammo++) {
        const st = newRow();
        writeGaugeRow({ kind, ammo } as StructureRecord, st, 0);
        expectLevel(toClient(st, kind).ammoFill, ammo / per);
      }
    });
  }

  it('a kind without ammo leaves the field unset (no bytes)', () => {
    const st = newRow();
    writeGaugeRow({ kind: 'laser_turret', ammo: 3 } as StructureRecord, st, 0);
    expect(st.ammoFill).toBeUndefined();
  });

  it('writes on step change only (a 40-shot magazine patches 16 times, not 40)', () => {
    const st = newRow();
    const writes: number[] = [];
    let v: number | undefined;
    Object.defineProperty(st, 'ammoFill', { get: () => v, set: (n: number) => { v = n; writes.push(n); } });
    const per = AMMO_SHOTS_PER_UNIT.autocannon_turret!;
    for (let ammo = per; ammo >= 0; ammo--) writeGaugeRow({ kind: 'autocannon_turret', ammo } as StructureRecord, st, 0);
    expect(writes.length).toBe(GAUGE_STEPS + 1); // full, then each step down to 0
  });
});

describe('S10 fuel gauge: server fuelTimer → client fuelFill', () => {
  const kind = 'reactor';
  const every = getStructureKind(kind).fuelEveryPulses!;

  it('the burning unit reads back within a step; unfuelled reads none', () => {
    expect(every).toBeGreaterThan(0);
    for (let t = 0; t <= every; t++) {
      const st = newRow();
      writeGaugeRow({ kind, fueled: true, fuelTimer: t } as StructureRecord, st, 0);
      expectLevel(toClient(st, kind).fuelFill, t / every);
    }
    const dry = newRow();
    writeGaugeRow({ kind, fueled: false, fuelTimer: every } as StructureRecord, dry, 0);
    expect(toClient(dry, kind).fuelFill).toBeUndefined();
  });
});

describe('S10 stun gauge: wall stun summarised per pylon → client stunFill', () => {
  function pylon(id: string, x: number): StructureRecord {
    return {
      id, owner: 'p1', kind: 'shield_pylon', subtypeIndex: 0, x, y: 0, radius: 12,
      isConstructed: true, constructionProgress: 500, constructionCost: 500,
      isDeconstructing: false, minerals: 0, storedPower: 0,
    };
  }

  it('a stunned wall drains both posts\' stunFill to none over SHIELD_WALL_STUN_MS', () => {
    const registry = new StructureRegistry();
    const mgr = new ShieldWallManager({
      registry,
      powerSummaryFor: () => ({ netPower: 50, powered: true }),
      componentBatteryCharge: () => 0,
      drainComponentBatteries: () => 0,
      spawnWall: () => {}, setWallActive: () => {}, removeWall: () => {},
    });
    registry.add(pylon('a', 0));
    registry.add(pylon('b', 200));
    registry.add(pylon('c', 400));
    registry.addConnection('a', 'b', CONNECTION_THROUGHPUT);
    mgr.update(1000);
    expect(mgr.stunRemainingMsFor('a', 1000)).toBe(0);
    expect(mgr.onWallHit('wall-a|b', 80, 2000)).toBe(true); // overwhelms: stuns a|b
    for (const at of [2000, 3000, 4500, 6999, 7000, 9000]) {
      const truth = Math.max(0, 2000 + SHIELD_WALL_STUN_MS - at) / SHIELD_WALL_STUN_MS;
      for (const post of ['a', 'b']) {
        const st = newRow();
        writeGaugeRow({ kind: 'shield_pylon' } as StructureRecord, st, mgr.stunRemainingMsFor(post, at));
        expectLevel(toClient(st, 'shield_pylon').stunFill, truth);
      }
    }
    // A pylon with no stunned wall stays unset.
    const st = newRow();
    writeGaugeRow({ kind: 'shield_pylon' } as StructureRecord, st, mgr.stunRemainingMsFor('c', 2500));
    expect(st.stunFill).toBeUndefined();
  });
});

describe('S10 lab progress: job board → prodFrac → client prodFrac', () => {
  it('reads back the job fraction the board holds', () => {
    const registry = new StructureRegistry();
    const lab = { id: 'lab', uid: 'lab-uid', kind: RESEARCH_LAB_KIND, owner: 'p1', isConstructed: true, x: 0, y: 0 } as StructureRecord;
    registry.add(lab);
    const board = new LabBoard({ persistence: () => null });
    const labs = new ResearchLabSubsystem({
      board: () => board,
      wallet: () => ({ debitDeferred: () => null, flush: () => {} }) as never,
      storage: { networkFor: () => [], commitChanged: () => {} } as unknown as StorageService,
      registry,
      powered: () => true,
      sectorKey: () => 'sol-prime',
    });
    expect(labs.jobFraction(lab)).toBe(0);
    board.set({
      labUid: 'lab-uid', owner: 'p1', sectorKey: 'sol-prime', spec: { kind: 'copy', uid: 'b1', runs: 3 },
      inputs: [{ uid: 'b1', product: 'hull:gunship', kind: 'bpo', runs: null, material: 2, output: 30, research: 0 }],
      pulses: 7, done: 0, seed: 7, startedAtMs: 1,
    });
    for (let p = 0; p < 7; p++) {
      const truth = board.get('lab-uid')!.done / 7;
      const st = newRow();
      st.prodFrac = encodeProdFrac(labs.jobFraction(lab)); // as structuresSlice writes it
      const got = toClient(st, RESEARCH_LAB_KIND).prodFrac;
      if (truth === 0) expect(got).toBeUndefined();
      else expect(got!).toBeCloseTo(truth, 2);
      labs.pulse(); // advances one powered pulse (no storage: a finished job waits)
    }
  });
});
