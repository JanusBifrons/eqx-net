/**
 * Coastal defences (plan coastal-defences) through a real SectorRoom: the
 * showcase gun line — every battery from the quad AA to the 80 cm siege gun,
 * owned by the pilot and powered by Reactors — builds, links, powers up and
 * opens fire, each gun on the target its calibre prefers, and the server
 * sends the turning barrels' angles to the client (the only writer, #12).
 * Boots the EXACT options the showcase registers.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { matchMaker } from 'colyseus';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { SHOWCASE_COASTAL_OPTS } from '../../../src/server/rooms/showcaseRooms.js';
import { coastalWatchSpawn, COASTAL_POSES } from '../../../src/server/rooms/showcaseDefenceLayouts.js';
import type { SnapshotMessage } from '../../../src/shared-types/messages.js';
import type { ShellSalvo } from '../../../src/shared-types/messages/shellEvents.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { COASTAL_DEFENCE_KINDS } from '../../../src/shared-types/structureKinds.js';
import { laidPose } from '../../../src/server/rooms/prebuiltPoses.js';

describe('SectorRoom integration — coastal defences', () => {
  let harness: SectorTestHarness;
  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it('the gun line powers up, every battery opens fire, and its barrels ride the snapshot', { timeout: 90_000 }, async () => {
    harness = await bootSectorTestServer(structuredClone(SHOWCASE_COASTAL_OPTS) as unknown as Record<string, unknown>);
    // Two watchers, each on open space by the gun it watches: the quad AA's
    // short autocannon bolts ride projectiles[] (±3,072 u box), and a naval
    // salvo reaches only viewers its path crosses (the 16" barbette's battleship
    // stands off the far flank, out of the AA watcher's view).
    const watchAt = [coastalWatchSpawn('aa_quad_40mm'), coastalWatchSpawn('coastal_barbette_16in')];
    const aa = laidPose(COASTAL_POSES, 'aa_quad_40mm');
    expect(Math.max(Math.abs(aa.x - watchAt[0]!.x), Math.abs(aa.y - watchAt[0]!.y)), 'the AA inside the projectile box').toBeLessThan(2500);
    const watchers = [];
    for (const p of watchAt) watchers.push(await harness.connectActive(randomUUID(), { initialHull: 1_000_000, spawnX: p.x, spawnY: p.y }));
    const cr = watchers[0]!;
    const room = matchMaker.getLocalRoomById(cr.roomId) as unknown as SectorRoom;
    const internal = room._internals;

    // Every gun is built, linked and powered.
    for (let i = 0; i < 5; i++) internal.pulseStructureGrid();
    internal.rebuildStructuresSlice();
    const rows = internal.getStructuresSlice() ?? [];
    const guns = [...internal.structureRegistry.all()].filter((r) => (COASTAL_DEFENCE_KINDS as readonly string[]).includes(r.kind));
    expect(guns.map((g) => g.kind).sort()).toEqual([...COASTAL_DEFENCE_KINDS].sort());
    const adj = internal.structureRegistry.adjacencyMap();
    for (const g of guns) {
      expect(g.isConstructed, `${g.kind} built`).toBe(true);
      expect((adj.get(g.id) ?? []).length, `${g.kind} linked`).toBeGreaterThan(0);
    }
    expect(rows.filter((r) => (COASTAL_DEFENCE_KINDS as readonly string[]).includes(r.kind as string)).every((r) => r.powered), 'all powered').toBe(true);

    // Watch the snapshots: which shells fly, and the server's mount angles.
    const seen = new Set<string>();
    let maxXl = 0;
    let anglesSeen = 0;
    for (const w of watchers) w.onMessage('snapshot', (snap: SnapshotMessage) => {
      let xl = 0;
      for (const p of snap.projectiles ?? []) {
        if (p.weaponId) seen.add(p.weaponId);
        if (p.weaponId === 'naval_xl') xl++;
      }
      maxXl = Math.max(maxXl, xl);
      if ((snap.structureMountAngles?.length ?? 0) > 0) anglesSeen++;
    });
    // Naval shells travel as events (shell-events.md slice 4): one salvo per
    // turret firing, one shell per barrel.
    for (const w of watchers) w.onMessage('shell_salvo', (m: ShellSalvo) => {
      seen.add(m.w);
      if (m.w === 'naval_xl') maxXl = Math.max(maxXl, m.sh.length);
    });
    // Every battery fires, and the pilot sees every calibre's shells — the
    // super-guns' too, though they fly thousands of units beyond the
    // projectile box (a structure in view sends its shells, like a capital).
    const want = ['autocannon', 'naval_s', 'naval_m', 'naval_l', 'naval_xl', 'naval_xxl', 'naval_siege'];
    const deadline = Date.now() + 70_000;
    const allFired = () => guns.every((g) => g.lastTurretFireMs !== undefined);
    while (Date.now() < deadline && !(allFired() && want.every((w) => seen.has(w)))) await new Promise((r) => setTimeout(r, 200));
    for (const g of guns) expect(g.lastTurretFireMs, `${g.kind} fired`).toBeDefined();
    for (const w of want) expect(seen.has(w), `a ${w} shell flew (seen: ${[...seen].join(', ')})`).toBe(true);
    expect(maxXl, 'the 16" barbette fires a two-shell salvo').toBeGreaterThanOrEqual(2);
    expect(anglesSeen, 'the turning barrels ride the snapshot').toBeGreaterThan(0);
  });
});
