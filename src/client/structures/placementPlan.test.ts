/**
 * Plan then Build (owner 2026-11-27): Place plans, Build sends the whole plan
 * as ONE `place_structures` (all or nothing). ✕ and leaving build mode drop
 * the plan; a refusal keeps it and marks the refused items; the batch
 * server's `place_structures_placed` reply (matching batchId) clears it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Smelter stands in as a crate-stocked kind (only the Capital needs a crate
// today, and it places once), as in packedStockPlacement.test.ts.
vi.mock('../../shared-types/blueprints.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../shared-types/blueprints.js')>();
  return { ...real, needsPackedCrate: (k: string) => k === 'capital' || k === 'smelter' };
});

const sent: Array<{ type: string; msg: unknown }> = [];
const mirror = {
  localPlayerId: 'p1',
  ships: new Map([['p1', { x: 0, y: 0, angle: 0 }]]),
  structures: new Map<number, unknown>(),
  swarm: new Map<number, unknown>(),
  // Every room is a deck room: the batch check reads p1's plate (0, 0) off the preview.
  pendingPlacementPreview: { kind: 'solar', x: 0, y: 0, angle: 0, deckOwner: 'p1', deckPlates: [0, 0] },
};
vi.mock('../net/clientSingleton.js', () => ({
  getGameClient: () => ({
    mirror,
    getRoom: () => ({ send: (type: string, msg: unknown) => { sent.push({ type, msg: structuredClone(msg) }); } }),
    notePendingPlacement: () => {},
  }),
}));

import { useUIStore } from '../state/store.js';
import { PlaceStructuresSchema } from '../../shared-types/messages.js';
import { placementChosen, resetPlacementChosen } from './placementChosen.js';
import {
  buildPlacementPlan, cancelPlacement, commitPlacement, onPlaceStructuresPlaced, onPlaceStructuresRefused, stepPlacementPlan,
} from './placementCancel.js';
import {
  addPlannedPlacement, clearPlacementPlan, getPlacementPlanCount, isPlannedPlacementRefused, plannedPlacementAt, subscribePlacementPlan,
} from './placementPlan.js';
import { setPlacementMirror, setPlacementRotationDeg } from './structurePlacementClient.js';
import { snapPlacementToDeck } from '../../core/structures/deckPlacement.js';
import { deckHexCentreInto } from '../../core/hex/plates.js';

/** Ring hex (q, r) of plate (0, 0): one hex building each, on the deck. */
const hex = (q: number, r: number): { x: number; y: number } => deckHexCentreInto(q, r, { x: 0, y: 0 });
const A = hex(1, 0), B = hex(0, 1), C = hex(-1, 1), D = hex(-1, 0);

/** Tap Place with the ghost at (x, y). */
function place(kind: 'solar' | 'battery' | 'smelter', p: { x: number; y: number }): boolean {
  resetPlacementChosen();
  placementChosen.worldX = p.x;
  placementChosen.worldY = p.y;
  return commitPlacement(kind);
}

beforeEach(() => {
  sent.length = 0;
  cancelPlacement();
  clearPlacementPlan();
  mirror.structures.clear();
  mirror.swarm.clear();
  setPlacementRotationDeg(0);
  setPlacementMirror(false);
  useUIStore.setState({
    buildMode: true, placementKind: 'solar', packedStock: null, currentSectorKey: null, freeBuilds: false,
  });
});

describe('plan then Build', () => {
  it('Place adds to the plan and sends nothing', () => {
    expect(place('solar', A)).toBe(true);
    expect(place('battery', B)).toBe(true);
    expect(sent).toEqual([]);
    expect(getPlacementPlanCount()).toBe(2);
    expect(plannedPlacementAt(0)).toEqual({ kind: 'solar', x: A.x, y: A.y, rot: 0, mirror: false });
    const b = snapPlacementToDeck('battery', B.x, B.y, { x: 0, y: 0, q: 0, r: 0, rhombus: -1, slot: 'small', rot: -1 }, 0);
    expect(plannedPlacementAt(1)).toMatchObject({ kind: 'battery', x: b.x, y: b.y });
    expect(useUIStore.getState().placementKind).toBe('solar'); // placing goes on
  });

  it('Build sends ONE place_structures with every item in order, passing the server schema', () => {
    place('solar', A);
    place('battery', B);
    place('solar', C);
    expect(buildPlacementPlan()).toBe(true);
    expect(sent.map((s) => s.type)).toEqual(['place_structures']);
    const parsed = PlaceStructuresSchema.safeParse(sent[0]!.msg);
    expect(parsed.success).toBe(true);
    expect(parsed.data!.items.map((i) => [i.kind, i.x])).toEqual([['solar', A.x], ['battery', plannedPlacementAt(1)!.x], ['solar', C.x]]);
    // In flight: no second send, no new plan items.
    expect(buildPlacementPlan()).toBe(false);
    expect(place('solar', D)).toBe(false);
    expect(sent.length).toBe(1);
  });

  it('✕ (Stop placing) clears the plan, as does leaving build mode', () => {
    place('solar', A);
    cancelPlacement();
    expect(getPlacementPlanCount()).toBe(0);
    useUIStore.setState({ placementKind: 'solar' });
    place('solar', A);
    expect(getPlacementPlanCount()).toBe(1);
    useUIStore.setState({ buildMode: false });
    expect(getPlacementPlanCount()).toBe(0);
  });

  /** The batchId of the last place_structures sent. */
  const lastBatchId = (): number => (sent[sent.length - 1]!.msg as { batchId: number }).batchId;

  it('a refused reply (matching batchId) keeps the plan and marks the refused indices', () => {
    place('solar', A);
    place('battery', B);
    place('solar', C);
    buildPlacementPlan();
    const id = lastBatchId();
    onPlaceStructuresRefused(id + 1, [{ index: 1 }]); // another batch's reply: ignored
    expect([0, 1, 2].map(isPlannedPlacementRefused)).toEqual([false, false, false]);
    expect(buildPlacementPlan()).toBe(false); // still in flight
    onPlaceStructuresRefused(id, [{ index: 0 }, { index: 2 }]);
    expect(getPlacementPlanCount()).toBe(3);
    expect([0, 1, 2].map(isPlannedPlacementRefused)).toEqual([true, false, true]);
    // Build may be pressed again (the flags reset for the fresh verdict), with a new batchId.
    expect(buildPlacementPlan()).toBe(true);
    expect(sent.length).toBe(2);
    expect(lastBatchId()).not.toBe(id);
    expect(isPlannedPlacementRefused(0)).toBe(false);
  });

  it('only the placed reply with the matching batchId clears the plan; a timeout keeps it', () => {
    place('solar', A);
    place('battery', B);
    buildPlacementPlan();
    const id = lastBatchId();
    onPlaceStructuresPlaced(id + 1); // a stale or foreign id: nothing happens
    expect(getPlacementPlanCount()).toBe(2);
    // Both buildings are in the snapshot (placementPlanLanding.test.ts: the plan stays drawn until they are).
    for (const sid of [1, 2]) { mirror.structures.set(sid, {}); mirror.swarm.set(sid, {}); }
    onPlaceStructuresPlaced(id);
    expect(getPlacementPlanCount()).toBe(0);
    // Timeout: the plan stays, Build may be pressed again; a late placed for the old id is ignored.
    place('solar', A);
    buildPlacementPlan();
    const late = lastBatchId();
    stepPlacementPlan(5000);
    stepPlacementPlan(9000);
    expect(getPlacementPlanCount()).toBe(1);
    expect(buildPlacementPlan()).toBe(true);
    onPlaceStructuresPlaced(late);
    expect(getPlacementPlanCount()).toBe(1);
    mirror.structures.set(3, {}); mirror.swarm.set(3, {});
    onPlaceStructuresPlaced(lastBatchId());
    expect(getPlacementPlanCount()).toBe(0);
  });

  it('the shared batch check marks a clashing plan red before any send (#15)', () => {
    place('solar', A);
    // Overlaps the planned solar (the same hex). Planned straight in: a Place there now
    // removes the solar instead (placementPlanGhosts.test.ts).
    addPlannedPlacement('battery', A.x + 5, A.y, 0, false);
    expect(buildPlacementPlan()).toBe(false);
    expect(sent).toEqual([]);
    expect(isPlannedPlacementRefused(0)).toBe(false);
    expect(isPlannedPlacementRefused(1)).toBe(true);
  });

  it('the crate cap counts planned buildings of the kind', () => {
    useUIStore.setState({ placementKind: 'smelter', currentSectorKey: 'sol', packedStock: { 'structure:smelter': 2 } });
    expect(place('smelter', A)).toBe(true);
    expect(useUIStore.getState().placementKind).toBe('smelter'); // one crate left unplanned
    expect(place('smelter', D)).toBe(true);
    expect(useUIStore.getState().placementKind).toBe(null); // the last crate is planned
    expect(getPlacementPlanCount()).toBe(2);
  });
});

describe('placementPlan storage', () => {
  it('refuses the same pose twice and notifies count changes only', () => {
    const heard = vi.fn();
    const off = subscribePlacementPlan(heard);
    expect(addPlannedPlacement('solar', 10, 20, 0, false)).toBe(true);
    expect(addPlannedPlacement('solar', 10, 20, 0, false)).toBe(false);
    clearPlacementPlan();
    clearPlacementPlan();
    expect(heard).toHaveBeenCalledTimes(2);
    off();
  });

  it('stores the pose the server places at: the deck snap', () => {
    expect(addPlannedPlacement('solar', 13.7, -41.2, 0, false)).toBe(true);
    const s = snapPlacementToDeck('solar', 13.7, -41.2, { x: 0, y: 0, q: 0, r: 0, rhombus: -1, slot: 'small', rot: -1 }, 0);
    expect(plannedPlacementAt(0)).toEqual({ kind: 'solar', x: s.x, y: s.y, rot: s.rot, mirror: false });
  });
});
