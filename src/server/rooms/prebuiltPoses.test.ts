/**
 * Deck only s1 — a test room's kind-only `prebuiltStructures` resolve to the
 * base generator's laid deck (`prebuiltPoses`), and a kind the deck leaves
 * out throws instead of seeding short.
 */
import { describe, expect, it } from 'vitest';
import { layDeckBase } from '../../core/bases/growDeck.js';
import { structureHalfExtents, type StructureKindId } from '../../shared-types/structureKinds.js';
import { StructureRegistry } from '../structures/StructureRegistry.js';
import { StructurePlacementSubsystem } from '../structures/StructurePlacementSubsystem.js';
import { laidPose, prebuiltPoses, type PrebuiltPose } from './prebuiltPoses.js';
import { BASE_BUILD_PREBUILT, RIG_SANDBOX, RIG_SANDBOX_PREBUILT, SCENARIO, STRUCTURE_SCENARIO_POSES } from './scenarioLayouts.js';
import { GATE_TEST, GATE_TEST_PREBUILT, gateApproach } from './gateTestLayout.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { TELEPORT_TEST, TELEPORT_TEST_POSES } from './teleportTestLayout.js';
import { onPad } from '../../shared-types/teleport.js';
import { RADAR_SANDBOX_PREBUILT, RADAR_SANDBOX_STRUCTURES } from './radarSandboxLayout.js';
import { TRADE_TEST_SPAWN } from './scenarioLayouts.js';
import { snapPlacementToDeck } from '../../core/structures/deckPlacement.js';
import type { DeckSnap } from '../../core/hex/deckSnap.js';
import { CARGO_ACCESS_RANGE } from '../../shared-types/messages/cargoMessages.js';

/** Place `poses` in order in a deck room; the ones refused. */
function deckRejections(poses: readonly PrebuiltPose[]): string[] {
  const registry = new StructureRegistry();
  registry.deck = true;
  let n = 0;
  const placement = new StructurePlacementSubsystem({
    spawnStructure: () => true, seedHealth: () => {}, despawn: () => {}, clamp: (x, y) => ({ x, y }), nextId: () => `s${n++}`, registry,
  });
  const out: string[] = [];
  for (const p of poses) if (placement.place('owner', p.kind, p.x, p.y, { rot: p.rot }) === null) out.push(`${p.kind} (${p.x}, ${p.y})`);
  return out;
}

/** Gap from (x, y) to the nearest laid footprint box (0 = inside one). */
function clearance(x: number, y: number, poses: readonly PrebuiltPose[] = STRUCTURE_SCENARIO_POSES): number {
  let min = Infinity;
  for (const p of poses) {
    const { hw, hh } = structureHalfExtents(p.kind as StructureKindId, p.rot ?? 0);
    min = Math.min(min, Math.hypot(Math.max(0, Math.abs(x - p.x) - hw), Math.max(0, Math.abs(y - p.y) - hh)));
  }
  return min;
}

describe('prebuiltPoses', () => {
  it('passes hand poses through unchanged', () => {
    const hand = [{ kind: 'solar', x: 10, y: 20, rot: 90 }];
    expect(prebuiltPoses(hand)).toEqual(hand);
  });

  it('lays kind-only entries on the deck, Capital on the origin plate', () => {
    const out = prebuiltPoses([{ kind: 'capital' }, { kind: 'solar' }, { kind: 'solar' }, { kind: 'turret' }]);
    const laid = layDeckBase([{ kind: 'solar' }, { kind: 'solar' }, { kind: 'turret' }]).B.placements;
    expect(out.map((p) => [p.kind, p.x, p.y])).toEqual(laid.map((p) => [p.kind, p.x, p.y]));
    expect(out[0]).toMatchObject({ kind: 'capital', x: 0, y: 0 });
  });

  it('no Capital listed: a connector anchors the origin plate', () => {
    const out = prebuiltPoses([{ kind: 'solar' }]);
    expect(out[0]).toMatchObject({ kind: 'connector', x: 0, y: 0 });
    expect(out.some((p) => p.kind === 'capital')).toBe(false);
  });

  it('puts an entry\'s extras on its nth laid structure', () => {
    const out = prebuiltPoses([{ kind: 'capital' }, { kind: 'turret', nth: 1 }, { kind: 'turret', nth: 0, gateAccess: 'open' }]);
    const turrets = out.filter((p) => p.kind === 'turret');
    expect(turrets).toHaveLength(2);
    expect(turrets[0]!.gateAccess).toBe('open');
    expect(turrets[1]!.gateAccess).toBeUndefined();
  });

  it('throws when the deck leaves a listed kind out', () => {
    // A plate-slot kind has no outer-hex slot on a generated deck.
    expect(() => prebuiltPoses([{ kind: 'capital' }, { kind: 'teleporter_large' }])).toThrow(/teleporter_large #0/);
    // Two Capitals: the deck lays one.
    expect(() => prebuiltPoses([{ kind: 'capital' }, { kind: 'capital' }])).toThrow(/capital #1/);
  });
});

describe('the structure scenario base (deck only s2)', () => {
  it('seeds whole in a deck room', () => {
    expect(deckRejections(STRUCTURE_SCENARIO_POSES)).toEqual([]);
  });

  it('its rock is in the Miner reach, its drone in the Turret reach, its spawn on open floor', () => {
    const miner = laidPose(STRUCTURE_SCENARIO_POSES, 'miner');
    const turret = laidPose(STRUCTURE_SCENARIO_POSES, 'turret');
    expect(Math.hypot(SCENARIO.asteroid.x - miner.x, SCENARIO.asteroid.y - miner.y)).toBeLessThan(800);
    expect(Math.hypot(SCENARIO.drone.x - turret.x, SCENARIO.drone.y - turret.y)).toBeLessThan(600);
    expect(clearance(SCENARIO.asteroid.x, SCENARIO.asteroid.y)).toBeGreaterThan(SCENARIO.asteroid.radius);
    expect(clearance(SCENARIO.drone.x, SCENARIO.drone.y)).toBeGreaterThan(100);
    expect(clearance(SCENARIO.spawn.x, SCENARIO.spawn.y)).toBeGreaterThan(200);
  });
});

describe('more deck test bases (deck only s3)', () => {
  it('base-build-test seeds whole, and the next Solar slot the generator picks is placeable after it', () => {
    const base = prebuiltPoses(BASE_BUILD_PREBUILT);
    const next = prebuiltPoses([...BASE_BUILD_PREBUILT, { kind: 'solar' }]);
    expect(next.slice(0, base.length)).toEqual(base);
    expect(deckRejections(next)).toEqual([]);
  });

  it('a list with a Shield Gate is a fenced deck base: fence, gates and roads laid, all seeding whole', () => {
    const out = prebuiltPoses([{ kind: 'capital' }, { kind: 'solar' }, { kind: 'smelter' }, { kind: 'shield_gate', gateAccess: 'open' }]);
    const gates = out.filter((p) => p.kind === 'shield_gate');
    expect(gates.length).toBeGreaterThanOrEqual(2);
    expect(gates[0]!.gateAccess).toBe('open');
    expect(out.filter((p) => p.kind === 'shield_pylon').length).toBeGreaterThan(0);
    expect(out.some((p) => p.kind === 'road')).toBe(true);
    expect(deckRejections(out)).toEqual([]);
  });

  it('a fenced list puts its guns outside the ring, on bastions', () => {
    const plain = prebuiltPoses([{ kind: 'capital' }, { kind: 'solar' }, { kind: 'shield_gate' }]);
    const armed = prebuiltPoses([{ kind: 'capital' }, { kind: 'solar' }, { kind: 'shield_gate' }, { kind: 'turret' }]);
    const reach = (ps: readonly PrebuiltPose[], kind: string): number => Math.max(...ps.filter((p) => p.kind === kind).map((p) => Math.hypot(p.x, p.y)));
    expect(reach(armed, 'turret')).toBeGreaterThan(reach(plain, 'shield_pylon'));
  });
});

describe('gate-test and the rig sandbox on the deck (deck only s5a)', () => {
  const gatePoses = prebuiltPoses(GATE_TEST_PREBUILT);

  it('gate-test is a fenced base that seeds whole, powered, its open and locked gates laid', () => {
    expect(deckRejections(gatePoses)).toEqual([]);
    let out = 0;
    let use = 0;
    for (const p of gatePoses) {
      out += getStructureKind(p.kind as StructureKindId).powerOutput;
      use += getStructureKind(p.kind as StructureKindId).powerConsumption;
    }
    expect(out).toBeGreaterThan(use);
    const open = gatePoses.find((p) => p.kind === 'shield_gate' && p.gateAccess === 'open')!;
    const locked = gatePoses.find((p) => p.kind === 'shield_gate' && p.gateAccess === 'owner')!;
    expect([GATE_TEST.openGate.x, GATE_TEST.openGate.y]).toEqual([open.x, open.y]);
    expect([GATE_TEST.lockedGate.x, GATE_TEST.lockedGate.y]).toEqual([locked.x, locked.y]);
  });

  it('a ship 400 u out from either gate sits on open floor, nose in towards the base', () => {
    for (const g of [GATE_TEST.openGate, GATE_TEST.lockedGate]) {
      const at = gateApproach(g, 400);
      expect(clearance(at.x, at.y, gatePoses), `${g.x},${g.y}`).toBeGreaterThan(240);
      // The passage axis points in: the base's centre is ahead of the nose.
      expect(-Math.sin(at.angle) * -g.x + Math.cos(at.angle) * -g.y).toBeGreaterThan(0);
    }
  });

  it('the rig sandbox seeds whole; its pad, berths and spawn are open floor', () => {
    const poses = prebuiltPoses(RIG_SANDBOX_PREBUILT);
    expect(deckRejections(poses)).toEqual([]);
    expect(poses.map((p) => p.kind).sort()).toEqual(['capital', 'connector', 'freight_dock', 'turret']);
    for (const [name, p] of [['pad', RIG_SANDBOX.pad], ['padCorner', RIG_SANDBOX.padCorner], ['haulerEntry', RIG_SANDBOX.haulerEntry], ['offPad', RIG_SANDBOX.offPad], ['offPadFar', RIG_SANDBOX.offPadFar]] as const) {
      expect(clearance(p.x, p.y, poses), name).toBeGreaterThan(100);
    }
    expect(clearance(RIG_SANDBOX.spawn.x, RIG_SANDBOX.spawn.y, poses)).toBeGreaterThan(400);
  });
});

describe('teleport-test on the deck (deck only s5b)', () => {
  it('seeds whole: the Capital and both pads, powered', () => {
    expect(deckRejections(TELEPORT_TEST_POSES)).toEqual([]);
    expect(TELEPORT_TEST_POSES.filter((p) => p.kind === 'teleporter')).toHaveLength(2);
    let out = 0;
    let use = 0;
    for (const p of TELEPORT_TEST_POSES) {
      out += getStructureKind(p.kind as StructureKindId).powerOutput;
      use += getStructureKind(p.kind as StructureKindId).powerConsumption;
    }
    expect(out).toBeGreaterThan(use);
  });

  it('the rider point and the select point are on the from pad; the spawns on open floor', () => {
    const { from, to, rider, fromSelect, spawn, ownerSpawn } = TELEPORT_TEST;
    const a = (from.rot * Math.PI) / 180;
    expect(onPad('teleporter', from.x, from.y, rider.x, rider.y, a)).toBe(true);
    expect(Math.hypot(fromSelect.x - from.x, fromSelect.y - from.y)).toBeLessThan(getStructureKind('teleporter').footprint.h / 2);
    expect(Math.hypot(to.x - from.x, to.y - from.y)).toBeGreaterThan(1500);
    for (const p of [spawn, ownerSpawn]) expect(clearance(p.x, p.y, TELEPORT_TEST_POSES), `${p.x},${p.y}`).toBeGreaterThan(400);
  });
});

describe('radar-sandbox and trade-test on the deck (deck only s5c)', () => {
  const S = { x: -3000, y: -3000 };

  it('the radar base seeds whole, its Capital and Solar off screen from the spawn', () => {
    const poses = prebuiltPoses(RADAR_SANDBOX_PREBUILT);
    expect(deckRejections(poses)).toEqual([]);
    expect(poses).toContainEqual(expect.objectContaining(RADAR_SANDBOX_STRUCTURES.capital));
    expect(poses).toContainEqual(expect.objectContaining(RADAR_SANDBOX_STRUCTURES.solar));
    // Off a 1280 x 720 view at zoom 1, inside the 10 000 u radar range.
    expect(clearance(S.x, S.y, poses)).toBeGreaterThan(700);
    for (const c of [RADAR_SANDBOX_STRUCTURES.capital, RADAR_SANDBOX_STRUCTURES.solar]) {
      expect(Math.abs(c.x - S.x) > 640 || Math.abs(c.y - S.y) > 360).toBe(true);
      expect(Math.hypot(c.x - S.x, c.y - S.y)).toBeLessThan(10_000);
    }
  });

  it('trade-test: the E2E Capital snaps onto the origin plate, the spawn clear of it and in cargo reach', () => {
    const snap: DeckSnap = { x: 0, y: 0, rot: 0 } as DeckSnap;
    for (const y of [-450, -500, -800, -1150]) {
      snapPlacementToDeck('capital', 0, y, snap);
      const cap = [{ kind: 'capital', x: snap.x, y: snap.y, rot: snap.rot }];
      const gap = clearance(TRADE_TEST_SPAWN.x, TRADE_TEST_SPAWN.y, cap);
      expect(gap, `placed at y ${y}`).toBeGreaterThan(150);
      expect(gap).toBeLessThan(CARGO_ACCESS_RANGE - 100);
    }
  });
});
