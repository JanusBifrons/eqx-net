/**
 * A battleship against a coastal battery, through a real SectorRoom.
 *
 * Reported 2026-11-10 from a frame-by-frame review of the `coastal-duel`
 * showcase shot (room `showcase-coastal-duel`) filmed on main: "The battleship
 * never fires. Its main turrets stay trained fore and aft for the whole clip
 * and never turn toward the coastal battery."
 *
 * Root cause (a real bug, older than lock-to-fire: the room behaves the same
 * on the commit before #385): NPC capital turrets only ever took PILOTS as
 * targets (`WeaponMountTicker.tickDrone` built the candidate list from
 * players) and a capital never fires as a hull (`AiFireResolver.resolve`
 * returns early for it), so a battleship could not shoot a structure at all,
 * even one that was shelling it.
 *
 * This test uses the showcase room's battery but parks the battleship where
 * every gun and the battleship's 16" guns can reach (~1,500-3,700 u off the
 * battery's deck plate). The
 * showcase room's own 5,200 u is out of the 8" casemate's (3,542 u) and 11"
 * turret's (4,862 u) reach, and of the battleship's guns (~3,584 u), by
 * layout; that is reported, not changed.
 *
 * The pilot joins as the shot does (fighter, huge hull) and sends
 * `test_aggro`. No `instantLock`: every gun completes a real lock (#19).
 *
 * The pilot waits out of the battleship's reach. Each turret picks its own
 * target and a hostile pilot in reach comes first, so at real ranges (the
 * default: the 16" reaches ~38.7 km) a pilot by the battery draws every turret
 * and the battery is never engaged. Out of reach, the battleship's only
 * candidates are the battery's structures. The pilot is then too far to be
 * sent the battleship's salvos, so "it fired" is read from the turret reload
 * stamps the mount ticker sets on every fire.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { matchMaker } from 'colyseus';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { SHOWCASE_COASTAL_DUEL_OPTS, SHOWCASE_PILOT_ID } from '../../../src/server/rooms/showcaseRooms.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { navalGunEngageReach } from '../../../src/shared-types/combat/navalGuns.js';
import { LOCK_TUNING } from '../../../src/shared-types/combat/lockProfile.js';
import { COASTAL_DUEL_POSES } from '../../../src/server/rooms/showcaseDefenceLayouts.js';
import { laidPose } from '../../../src/server/rooms/prebuiltPoses.js';

const BATTERY = ['coastal_casemate_8in', 'coastal_turret_11in', 'coastal_barbette_16in'] as const;

describe('SectorRoom integration — battleship vs coastal battery', () => {
  let harness: SectorTestHarness;
  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it('the battery fires on the battleship, and the battleship trains on the battery and fires back', { timeout: 60_000 }, async () => {
    const opts = structuredClone(SHOWCASE_COASTAL_DUEL_OPTS) as unknown as Record<string, unknown>;
    // The battery stands on its deck plate (read off the laid layout). The
    // battleship parks off it, out from the base between the 8" casemate (the
    // shortest reach, ~3,500 u) and the 16" barbette, in every gun's reach
    // and arc (the arc guns face away from the Capital) and in reach of its
    // own 16" guns.
    const casemate = laidPose(COASTAL_DUEL_POSES, 'coastal_casemate_8in');
    const barbette = laidPose(COASTAL_DUEL_POSES, 'coastal_barbette_16in');
    const mx = (casemate.x + barbette.x) / 2, my = (casemate.y + barbette.y) / 2;
    const out = Math.hypot(mx, my);
    const bsX = Math.round(mx + (mx / out) * 3000), bsY = Math.round(my + (my / out) * 3000);
    opts['dronePoses'] = [{ kind: 'battleship', x: bsX, y: bsY, angle: Math.atan2(-my, -mx) }];
    // The pilot spawns away from the battery, past the battleship's longest
    // lock reach (follows the naval range mode).
    opts['defaultSpawnX'] = bsX;
    opts['defaultSpawnY'] = Math.round(bsY + navalGunEngageReach('naval_xl') * LOCK_TUNING.reachSlack + 5000);
    harness = await bootSectorTestServer(opts);
    const cr = await harness.connectActive(SHOWCASE_PILOT_ID, { shipKind: 'fighter', initialHull: 1_000_000, noselfdmg: 1 });
    const room = matchMaker.getLocalRoomById(cr.roomId) as unknown as SectorRoom;
    const internal = room._internals;
    for (let i = 0; i < 5; i++) internal.pulseStructureGrid();

    const bs = [...internal.swarmRegistry.all()].find((r) => r.kind === 1 && r.shipKind === 'battleship');
    expect(bs, 'the room has a battleship').toBeDefined();
    const guns = [...internal.structureRegistry.all()].filter((r) => (BATTERY as readonly string[]).includes(r.kind));
    expect(guns.map((g) => g.kind).sort()).toEqual([...BATTERY].sort());
    const gunIds = new Set(guns.map((g) => g.id));
    const allIds = new Set([...internal.structureRegistry.all()].map((r) => r.id));

    // Whether a battleship turret is on a structure, and whether one fired
    // (its reload stamp moved off the never-fired sentinel).
    const ticker = (room as unknown as {
      mountTicker: { droneMountTargetIds: Map<string, (string | null)[]>; droneMountReload: Map<string, Int32Array> };
    }).mountTicker;
    const mountTargets = ticker.droneMountTargetIds;
    const bsFired = (): boolean => (ticker.droneMountReload.get(bs!.id) ?? []).some((t) => t >= 0);
    let bsOnBattery = false;

    cr.send('test_aggro', { type: 'test_aggro' });
    const done = (): boolean => bsFired() && bsOnBattery && guns.every((g) => g.lastTurretFireMs !== undefined);
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline && !done()) {
      await new Promise((r) => setTimeout(r, 200));
      if ((mountTargets.get(bs!.id) ?? []).some((t) => t !== null && allIds.has(t))) bsOnBattery = true;
    }

    for (const g of guns) expect(g.lastTurretFireMs, `the ${g.kind} trained on the battleship and fired`).toBeDefined();
    expect(bsOnBattery, 'a battleship turret trained on a structure of the battery').toBe(true);
    expect(bsFired(), 'the battleship fired at the battery').toBe(true);
    expect(gunIds.size).toBe(3);
  });
});
