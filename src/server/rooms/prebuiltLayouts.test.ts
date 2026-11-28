/**
 * Every hand-written prebuilt layout seeds whole: placing its structures in
 * order through the real placement seam (`StructurePlacementSubsystem.place`,
 * the one `SectorRoom.seedStructureScenario` uses) rejects nothing. A rejected
 * structure is dropped silently at room seed (a log line), so a rule change
 * (e.g. a kind gaining a `keepClear` landing pad) can quietly unpower a test
 * or showcase base. This test names the layout, the structure and the reason.
 *
 * Layouts are collected from the modules' exports (any array of `{ kind }`
 * entries, or any object with `prebuiltStructures`), so a new export is
 * covered without editing this file. A list is resolved as a room resolves
 * it (`prebuiltPoses`: kind-only entries are laid on the deck) and seeded in
 * a deck registry when it lays a deck or its room is a deck room.
 */
import { describe, it, expect } from 'vitest';
import * as scenarioLayouts from './scenarioLayouts.js';
import * as showcaseRooms from './showcaseRooms.js';
import * as gateTestLayout from './gateTestLayout.js';
import * as teleportTestLayout from './teleportTestLayout.js';
import * as radarSandboxLayout from './radarSandboxLayout.js';
import * as baseLoopLayout from './baseLoopLayout.js';
import { prebuiltPoses, type PrebuiltEntry } from './prebuiltPoses.js';
import { StructureRegistry } from '../structures/StructureRegistry.js';
import { StructurePlacementSubsystem } from '../structures/StructurePlacementSubsystem.js';
import { placementRejection } from '../../core/structures/placementRules.js';

interface Seed { kind: string; x: number; y: number; rot?: number }
/** A collected list: its entries and whether its room is a deck room. */
interface Layout { entries: readonly PrebuiltEntry[]; deck: boolean }

function isSeedList(v: unknown): v is readonly PrebuiltEntry[] {
  return Array.isArray(v) && v.length > 0 && v.every((p) => p !== null && typeof p === 'object'
    && typeof (p as Seed).kind === 'string');
}

/** Layouts already collected (a room's options are exported twice). */
const seen = new Set<unknown>();

/** name → structures, from one module's exports (and SHOWCASE_ROOMS' rooms). */
function collect(prefix: string, mod: Record<string, unknown>, out: Map<string, Layout>): void {
  for (const [name, v] of Object.entries(mod)) {
    if (seen.has(v)) continue;
    seen.add(v);
    if (isSeedList(v)) out.set(`${prefix}.${name}`, { entries: v, deck: false });
    else if (v !== null && typeof v === 'object') {
      const pb = (v as { prebuiltStructures?: unknown }).prebuiltStructures;
      if (isSeedList(pb) && !seen.has(pb)) {
        seen.add(pb);
        out.set(`${prefix}.${name}.prebuiltStructures`, { entries: pb, deck: (v as { deck?: unknown }).deck === true });
      }
    }
  }
}

const LAYOUTS = new Map<string, Layout>();
collect('gateTestLayout', gateTestLayout as Record<string, unknown>, LAYOUTS);
collect('teleportTestLayout', teleportTestLayout as Record<string, unknown>, LAYOUTS);
collect('radarSandboxLayout', radarSandboxLayout as Record<string, unknown>, LAYOUTS);
collect('baseLoopLayout', baseLoopLayout as Record<string, unknown>, LAYOUTS);
// After the layout modules: it re-exports some of theirs (named by their home).
collect('scenarioLayouts', scenarioLayouts as Record<string, unknown>, LAYOUTS);
collect('showcaseRooms', showcaseRooms as Record<string, unknown>, LAYOUTS);
collect('SHOWCASE_ROOMS', showcaseRooms.SHOWCASE_ROOMS as Record<string, unknown>, LAYOUTS);

/** Seed `layout` the way a room does; returns one line per rejected structure. */
function seedRejections(layout: Layout): string[] {
  const poses = prebuiltPoses(layout.entries);
  const registry = new StructureRegistry();
  registry.deck = layout.deck || layout.entries.some((e) => !('x' in e));
  let n = 0;
  const placement = new StructurePlacementSubsystem({
    spawnStructure: () => true,
    seedHealth: () => {},
    despawn: () => {},
    clamp: (x, y) => ({ x, y }),
    nextId: () => `s${n++}`,
    registry,
  });
  const out: string[] = [];
  for (const p of poses) {
    const why = placementRejection(p.kind, p.x, p.y, registry.all(), null, p.rot ?? 0);
    const id = placement.place('owner', p.kind, p.x, p.y, { rot: p.rot });
    if (id === null) out.push(`${p.kind} (${p.x}, ${p.y}) rot ${p.rot ?? 0}: ${why ?? 'rejected'}`);
  }
  return out;
}

describe('prebuilt layouts seed whole (no structure rejected)', () => {
  it('finds the hand-written layouts', () => {
    for (const name of [
      'scenarioLayouts.STRUCTURE_SCENARIO_PREBUILT',
      'gateTestLayout.GATE_TEST_PREBUILT',
      'scenarioLayouts.RIG_SANDBOX_PREBUILT',
      'teleportTestLayout.TELEPORT_TEST_PREBUILT',
      'showcaseRooms.SHOWCASE_HOMESTEAD_OPTS.prebuiltStructures',
      'showcaseRooms.SHOWCASE_DEFENCE_OPTS.prebuiltStructures',
    ]) expect(LAYOUTS.has(name), name).toBe(true);
  });

  for (const [name, layout] of LAYOUTS) {
    it(name, () => {
      expect(seedRejections(layout)).toEqual([]);
    });
  }
});
