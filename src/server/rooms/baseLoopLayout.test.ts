/**
 * Perf scenes `base-loop` and `base-flow` (plan step 4I; deck only s4: both
 * laid on the deck by the base generator). Each base must seed whole in a deck
 * room as ONE powered network; base-loop's fence must be linked (its wall
 * forms) and its Shipyard on a recipe. A dropped link would quietly measure a
 * smaller, unpowered base. The scene's spawn, parked fleet, rocks and gate
 * are read against the laid base: on open floor, in reach, in view.
 */
import { describe, it, expect } from 'vitest';
import { BASE_FLOW_OPTS, BASE_FLOW_POSES } from './scenarioLayouts.js';
import { BASE_LOOP_OPTS, BASE_LOOP_POSES } from './baseLoopLayout.js';
import type { PrebuiltPose } from './prebuiltPoses.js';
import { StructureRegistry } from '../structures/StructureRegistry.js';
import { StructurePlacementSubsystem } from '../structures/StructurePlacementSubsystem.js';
import { getStructureKind, structureHalfExtents, type StructureKindId } from '../../shared-types/structureKinds.js';
import { perfSceneById } from '../../shared-types/perf/perfScenes.js';
import { resolveSectorConfig } from '../galaxy/GalaxyRegistry.js';

/** Seed `poses` in order in a deck room. */
function seed(poses: readonly PrebuiltPose[]): { registry: StructureRegistry; ids: string[] } {
  const registry = new StructureRegistry();
  registry.deck = true;
  let n = 0;
  const placement = new StructurePlacementSubsystem({
    spawnStructure: () => true,
    seedHealth: () => {},
    despawn: () => {},
    clamp: (x, y) => ({ x, y }),
    nextId: () => `s${n++}`,
    registry,
  });
  const ids: string[] = [];
  for (const p of poses) {
    const id = placement.place('owner', p.kind, p.x, p.y, { rot: p.rot });
    if (id !== null) ids.push(id);
  }
  return { registry, ids };
}

/** Ids not reached from the first structure over the seeded links, by kind. */
function unlinkedKinds(registry: StructureRegistry, ids: string[]): string[] {
  const adj = registry.adjacencyMap();
  const seen = new Set<string>([ids[0]!]);
  const queue = [ids[0]!];
  while (queue.length > 0) {
    const id = queue.pop()!;
    for (const c of adj.get(id) ?? []) {
      const o = c.getOtherNode(id);
      if (o !== null && !seen.has(o)) { seen.add(o); queue.push(o); }
    }
  }
  // A road takes no cable: it is on the deck, not the grid.
  return ids.filter((id) => !seen.has(id) && registry.get(id)!.kind !== 'road').map((id) => { const r = registry.get(id)!; return `${r.kind}@${r.x},${r.y}`; });
}

/** Gap from a box of half-size `half` at (x, y) to the nearest laid footprint. */
function gap(poses: readonly PrebuiltPose[], x: number, y: number, half = 0): number {
  let min = Infinity;
  for (const p of poses) {
    const { hw, hh } = structureHalfExtents(p.kind as StructureKindId, p.rot ?? 0);
    min = Math.min(min, Math.hypot(Math.max(0, Math.abs(x - p.x) - hw - half), Math.max(0, Math.abs(y - p.y) - hh - half)));
  }
  return min;
}

/** Inside a sideways phone's view of the scene: the runner's phone-proxy hold,
 *  915 x 412 CSS px at zoom x 915 / 1920. */
function inView(sceneId: string, x: number, y: number, half: number): boolean {
  const cam = perfSceneById(sceneId)!.camera;
  const scale = cam.zoom * (915 / 1920);
  return Math.abs(x - cam.x) + half <= 915 / 2 / scale && Math.abs(y - cam.y) + half <= 412 / 2 / scale;
}

describe('base-loop perf base', () => {
  it('seeds whole in a deck room, every structure in one network', () => {
    const { registry, ids } = seed(BASE_LOOP_POSES);
    expect(ids).toHaveLength(BASE_LOOP_POSES.length);
    expect(unlinkedKinds(registry, ids)).toEqual([]);
  });

  it('is a fenced base: linked pylons (the wall forms) and the Turret outside the ring', () => {
    const { registry } = seed(BASE_LOOP_POSES);
    const pylons = [...registry.all()].filter((r) => r.kind === 'shield_pylon');
    expect(pylons.length).toBeGreaterThan(2);
    expect(pylons.some((a) => pylons.some((b) => a !== b && registry.hasConnection(a.id, b.id)))).toBe(true);
    const inner = Math.min(...pylons.map((p) => Math.hypot(p.x, p.y)));
    const turret = BASE_LOOP_POSES.find((p) => p.kind === 'turret')!;
    expect(Math.hypot(turret.x, turret.y)).toBeGreaterThan(inner);
  });

  it('makes more power than it uses', () => {
    let out = 0;
    let use = 0;
    for (const p of BASE_LOOP_POSES) {
      out += getStructureKind(p.kind as StructureKindId).powerOutput;
      use += getStructureKind(p.kind as StructureKindId).powerConsumption;
    }
    expect(out).toBeGreaterThan(use);
  });

  it('puts the Shipyard on a blueprint recipe', () => {
    expect(BASE_LOOP_POSES.find((p) => p.kind === 'shipyard')?.recipe).toBe('build_interceptor');
  });

  it('fits sol-prime centre clearing, the Ancients gate too, clear of the base', () => {
    const clearing = resolveSectorConfig('sol-prime').cutField!.clearings!.find((c) => c.x === 0 && c.y === 0)!;
    for (const p of BASE_LOOP_POSES) {
      const { hw, hh } = structureHalfExtents(p.kind as StructureKindId, p.rot ?? 0);
      expect(Math.hypot(Math.abs(p.x) + hw, Math.abs(p.y) + hh), `${p.kind} ${p.x},${p.y}`).toBeLessThan(clearing.r);
    }
    const gate = BASE_LOOP_OPTS.testAlienGate;
    expect(Math.hypot(gate.x, gate.y) + getStructureKind('alien_gate').radius).toBeLessThan(clearing.r);
    expect(gap(BASE_LOOP_POSES, gate.x, gate.y, getStructureKind('alien_gate').footprint.w / 2)).toBeGreaterThan(100);
  });

  it('spawns the pilot and parks the fleet on open floor', () => {
    const scene = perfSceneById('base-loop')!;
    expect(gap(BASE_LOOP_POSES, scene.spawn.x, scene.spawn.y)).toBeGreaterThan(400);
    for (const s of scene.room['sceneScript'] as { action: string; tag?: string; x?: number; y?: number }[]) {
      if (s.action === 'fleet') expect(gap(BASE_LOOP_POSES, s.x!, s.y!), s.tag).toBeGreaterThan(400);
    }
  });
});

describe('base-loop teleporters (redesign T6)', () => {
  it('puts the paired pads and the Ancients gate inside a sideways phone view', () => {
    const pads = BASE_LOOP_POSES.filter((p) => p.kind === 'teleporter');
    expect(pads).toHaveLength(2);
    expect(BASE_LOOP_OPTS.pairTeleporters).toBe(true);
    const padHalf = getStructureKind('teleporter').footprint.w / 2;
    for (const p of pads) expect(inView('base-loop', p.x, p.y, padHalf), `pad ${p.x},${p.y}`).toBe(true);
    const gate = BASE_LOOP_OPTS.testAlienGate;
    expect(inView('base-loop', gate.x, gate.y, getStructureKind('alien_gate').footprint.w / 2)).toBe(true);
  });
});

describe('base-flow perf base', () => {
  it('seeds whole in a deck room into one network', () => {
    const { registry, ids } = seed(BASE_FLOW_POSES);
    expect(ids).toHaveLength(BASE_FLOW_POSES.length);
    expect(unlinkedKinds(registry, ids)).toEqual([]);
  });

  it('gives every Miner a rock in reach, clear of the base', () => {
    const miners = BASE_FLOW_POSES.filter((p) => p.kind === 'miner');
    expect(BASE_FLOW_OPTS.scenarioAsteroids).toHaveLength(miners.length);
    const reach = getStructureKind('miner').miningRange!;
    miners.forEach((m, i) => {
      const rock = BASE_FLOW_OPTS.scenarioAsteroids[i]!;
      expect(Math.hypot(rock.x - m.x, rock.y - m.y)).toBeLessThan(reach);
      expect(gap(BASE_FLOW_POSES, rock.x, rock.y)).toBeGreaterThan(rock.radius + 100);
    });
  });

  it('spawns on open floor with the Capital and the Miner hex in view', () => {
    const scene = perfSceneById('base-flow')!;
    expect(gap(BASE_FLOW_POSES, scene.spawn.x, scene.spawn.y)).toBeGreaterThan(400);
    const cap = BASE_FLOW_POSES.find((p) => p.kind === 'capital')!;
    expect(inView('base-flow', cap.x, cap.y, structureHalfExtents('capital', cap.rot ?? 0).hw)).toBe(true);
    for (const m of BASE_FLOW_POSES.filter((p) => p.kind === 'miner').slice(0, 3)) {
      expect(inView('base-flow', m.x, m.y, 300), `miner ${m.x},${m.y}`).toBe(true);
    }
  });
});
