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
import { prebuiltPoses, type PrebuiltPose } from './prebuiltPoses.js';
import { BASE_BUILD_PREBUILT, SCENARIO, STRUCTURE_SCENARIO_POSES } from './scenarioLayouts.js';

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
function clearance(x: number, y: number): number {
  let min = Infinity;
  for (const p of STRUCTURE_SCENARIO_POSES) {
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
    expect(Math.hypot(SCENARIO.asteroid.x - SCENARIO.minerSW.x, SCENARIO.asteroid.y - SCENARIO.minerSW.y)).toBeLessThan(800);
    expect(Math.hypot(SCENARIO.drone.x - SCENARIO.turretSE.x, SCENARIO.drone.y - SCENARIO.turretSE.y)).toBeLessThan(600);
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
