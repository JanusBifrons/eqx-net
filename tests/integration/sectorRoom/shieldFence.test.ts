/**
 * Shield-fence plan — the shield wall through the real SectorRoom (the "new
 * visible entity ⇒ integration test through the full path" mandate). Seeds a
 * powered fenced base laid on the hex deck (the gate-test base: the Capital and
 * Solars inside a ring of pre-built, connected `shield_pylon`s), takes one laid
 * pylon and the neighbour it pairs with, and asserts the wall the manager forms is
 * surfaced on the `structures[]` snapshot slice (shieldWallTo + wallActive), then
 * that it drops on power loss and tears down when a pylon is destroyed. The
 * grid-power/stun hit model + the weapon-vs-wall geometry are locked at the unit
 * level (ShieldWallManager / ShieldWall); this locks the server WIRING + wire.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SnapshotMessage } from '../../../src/shared-types/messages.js';
import { GATE_TEST_PREBUILT } from '../../../src/server/rooms/gateTestLayout.js';

type Slice = NonNullable<SnapshotMessage['structures']>;
const entry = (slice: Slice | undefined, id: number): Slice[number] | undefined =>
  slice?.find((s) => s.id === id);

describe('SectorRoom integration — shield fence (shield-fence plan)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); });

  /** The powered fenced deck base; `pylons` = two laid pylons whose walls
   *  reach each other (the first wall each surfaces is to the other: a pair
   *  beside a gate, where the ring breaks). */
  async function bootFence() {
    harness = await bootSectorTestServer({
      asteroidConfig: [],
      deck: true,
      prebuiltStructures: GATE_TEST_PREBUILT.map((p) => ({ ...p })),
    });
    await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;
    const eidOf = (sid: string): number => internals.swarmRegistry.get(sid)!.entityId;
    for (let i = 0; i < 3; i++) internals.pulseStructureGrid();
    const laid = [...internals.structureRegistry.all()].filter((r) => r.kind === 'shield_pylon');
    const slice = internals.getStructuresSlice();
    const wallTo = (r: { id: string }): number | undefined => entry(slice, eidOf(r.id))?.shieldWallTo;
    const a = laid.find((r) => laid.some((q) => wallTo(r) === eidOf(q.id) && wallTo(q) === eidOf(r.id)));
    const b = a && laid.find((q) => eidOf(q.id) === wallTo(a));
    const pylons = a && b ? [a, b] : [];
    /** Cut the grid's power: every generator (the Capital and the Solars) destroyed. */
    const cutPower = (): void => {
      for (const r of [...internals.structureRegistry.all()]) {
        if (r.kind === 'capital' || r.kind === 'solar') internals.applyDamage(r.id, 'player-1', 999_999);
      }
    };
    return { internals, pylons, eidOf, cutPower };
  }

  it('two connected pylons project a powered, ACTIVE wall surfaced on the slice', async () => {
    const { internals, pylons, eidOf } = await bootFence();
    expect(pylons).toHaveLength(2);
    for (let i = 0; i < 3; i++) internals.pulseStructureGrid();
    const slice = internals.getStructuresSlice();
    const ea = eidOf(pylons[0]!.id);
    const eb = eidOf(pylons[1]!.id);
    const a = entry(slice, ea)!;
    expect(a.shieldWallTo).toBe(eb);
    expect(a.wallActive).toBe(true);
    expect(entry(slice, eb)?.shieldWallTo).toBe(ea); // reciprocal on the pair
  }, 25_000);

  it('losing grid power drops the wall to inactive (still formed)', async () => {
    const { internals, pylons, eidOf, cutPower } = await bootFence();
    for (let i = 0; i < 2; i++) internals.pulseStructureGrid();
    cutPower(); // destroy every generator → no power
    for (let i = 0; i < 2; i++) internals.pulseStructureGrid();
    const a = entry(internals.getStructuresSlice(), eidOf(pylons[0]!.id))!;
    expect(a.shieldWallTo).toBeDefined(); // the pair is still connected
    expect(a.wallActive).toBe(false); // but unpowered → down (passable)
  }, 25_000);

  it('a Shield Pylon is UNDAMAGEABLE while its wall is up (R2.18)', async () => {
    const { internals, pylons, eidOf } = await bootFence();
    for (let i = 0; i < 3; i++) internals.pulseStructureGrid();
    const ea = eidOf(pylons[0]!.id);
    expect(entry(internals.getStructuresSlice(), ea)?.wallActive).toBe(true); // wall up
    // A LETHAL hit on the pylon body is absorbed by the wall → the pylon
    // SURVIVES and still projects its wall. Without the R2.18 guard the pylon
    // would be destroyed and removed from the registry (the failing-first lock).
    internals.applyDamage(pylons[0]!.id, 'player-1', 999_999);
    for (let i = 0; i < 2; i++) internals.pulseStructureGrid();
    expect(internals.structureRegistry.get(pylons[0]!.id)).toBeDefined(); // not destroyed
    expect(entry(internals.getStructuresSlice(), ea)?.shieldWallTo).toBeDefined(); // wall intact
  }, 25_000);

  it('destroying a pylon tears the wall down — but only once the wall is DOWN (R2.18)', async () => {
    const { internals, pylons, eidOf, cutPower } = await bootFence();
    for (let i = 0; i < 2; i++) internals.pulseStructureGrid();
    const survivor = eidOf(pylons[1]!.id);
    const gone = eidOf(pylons[0]!.id);
    expect(entry(internals.getStructuresSlice(), gone)?.shieldWallTo).toBe(survivor); // the pair's wall, before
    // R2.18 — the pylon is undamageable while its wall is up, so down the wall
    // first (kill the generators → grid unpowered), THEN the lethal hit lands and
    // the destroyed pylon's wall tears down. (This is also the negative control
    // for the test above: the protection is the WALL, not blanket immunity.)
    cutPower();
    for (let i = 0; i < 2; i++) internals.pulseStructureGrid(); // wall → unpowered/down
    internals.applyDamage(pylons[0]!.id, 'player-1', 999_999); // now destroyable
    for (let i = 0; i < 2; i++) internals.pulseStructureGrid();
    expect(internals.structureRegistry.get(pylons[0]!.id)).toBeUndefined(); // destroyed
    // No wall reaches the destroyed pylon any more: the survivor's wall to it
    // is gone (a ring-fence survivor may still pair with its other neighbour).
    const after = internals.getStructuresSlice();
    expect(entry(after, survivor)?.shieldWallTo).not.toBe(gone);
    expect(after?.some((s) => s.shieldWallTo === gone)).toBe(false);
  }, 25_000);
});
