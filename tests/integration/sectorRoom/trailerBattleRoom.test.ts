/**
 * Trailer B3: the trailer battle room (`showcase-trailer-battle`,
 * showcaseTrailerRooms.ts). Pins what the trailer's beat takes rely on:
 *   - the layout: all five siege guns bear on the rail battleship's arrival
 *     (inside every gun's ±30° arc and reach), and no other hostile is in any
 *     arc (one shell per gun every two minutes, saved for the rail ship); the
 *     shell's flight time to the arrival fits a shot, and its path is clear of
 *     our line; our line's head is the rail ship's nearest target, not the base;
 *   - the interest sizes the shots were framed for (the bigger-sectors stream
 *     may change them: re-check the shots if these move);
 *   - the room: the battery built, linked, powered and turned south; the
 *     pilot's line and V on its roster (AI-flown); the enemy cruiser, its
 *     fighters and the rail battleship hostile.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { SHOWCASE_ROOMS } from '../../../src/server/rooms/showcaseRooms.js';
import {
  ENEMY_CRUISER, RAIL_ARRIVAL, RAIL_WAIT, TRAILER_BASE_PREBUILT, TRAILER_GUN_ROT, TRAILER_LINE, TRAILER_SIEGE_GUNS,
} from '../../../src/server/rooms/showcaseTrailerRooms.js';
import { prebuiltPoses } from '../../../src/server/rooms/prebuiltPoses.js';
import { layoutGap } from '../../../src/server/rooms/showcaseDefenceLayouts.js';
import { getStructureKind } from '../../../src/shared-types/structureKinds.js';
import { getShipKind } from '../../../src/shared-types/shipKinds.js';
import { getWeapon } from '../../../src/core/combat/WeaponCatalogue.js';
import { CELL_SIZE } from '../../../src/server/interest/SpatialGrid.js';
import { shellViewHalfExtent } from '../../../src/shared-types/shipScale/tuning.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';

const GUN = getStructureKind('siege_gun_80cm');
const ARC_DEG = 30;
const SHELL = getWeapon('naval_siege' as never) as unknown as { speed: number };

/** Degrees off a south-facing bore from the gun at `g` to the point `p`. */
function offSouth(g: { x: number; y: number }, p: { x: number; y: number }): number {
  const dx = p.x - g.x, dy = p.y - g.y;
  return (Math.acos(-dy / Math.hypot(dx, dy)) * 180) / Math.PI;
}

/** Distance from `p` to the segment a-b. */
function segmentDist(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const ux = b.x - a.x, uy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * ux + (p.y - a.y) * uy) / (ux * ux + uy * uy)));
  return Math.hypot(p.x - (a.x + ux * t), p.y - (a.y + uy * t));
}

describe('trailer battle room (showcase-trailer-battle)', () => {
  const guns = prebuiltPoses(TRAILER_BASE_PREBUILT).filter((p) => p.kind === 'siege_gun_80cm');

  it('every siege gun bears on the rail arrival, and on nothing else of the battle', () => {
    expect(guns).toHaveLength(TRAILER_SIEGE_GUNS);
    for (const g of guns) {
      expect(g.rot, 'turned south').toBe(TRAILER_GUN_ROT);
      expect(offSouth(g, RAIL_ARRIVAL), 'the arrival is in the arc').toBeLessThan(ARC_DEG - 5);
      const d = Math.hypot(RAIL_ARRIVAL.x - g.x, RAIL_ARRIVAL.y - g.y);
      expect(d, 'the arrival is in reach').toBeLessThan(GUN.weaponRange!);
      // Flight time to the arrival (the shot holds on the shells' flight).
      const s = d / SHELL.speed;
      expect(s, 'shell flight time (s)').toBeGreaterThan(5);
      expect(s, 'shell flight time (s)').toBeLessThan(12);
      // No other hostile is in the arc (the one shell is saved for the rail ship).
      for (const p of [ENEMY_CRUISER, RAIL_WAIT]) {
        expect(offSouth(g, p), `(${p.x}, ${p.y}) is out of the arc`).toBeGreaterThan(ARC_DEG + 5);
      }
      // The shell's path to the arrival passes clear of our line.
      for (const s of TRAILER_LINE) {
        expect(segmentDist(s, g, RAIL_ARRIVAL), `the ${s.kind} is clear of the shell path`).toBeGreaterThan(getShipKind(s.kind).radius + 500);
      }
    }
  });

  it("our line's head is nearer the arrival than any structure, so the rail ship's slugs go down the line", () => {
    // A heavy gun ranks capitals and structures alike and takes the nearer
    // (`mountPriority`): the base must not be the rail ship's nearest target.
    const head = TRAILER_LINE[0]!;
    const headGap = Math.hypot(head.x - RAIL_ARRIVAL.x, head.y - RAIL_ARRIVAL.y) - getShipKind(head.kind).radius;
    const baseGap = layoutGap(prebuiltPoses(TRAILER_BASE_PREBUILT), RAIL_ARRIVAL.x, RAIL_ARRIVAL.y);
    expect(headGap + 2000, `head ${Math.round(headGap)} u vs base ${Math.round(baseGap)} u`).toBeLessThan(baseGap);
    // The line lies along the slug's path: every hull centre on y = arrival y, west of it.
    for (const s of TRAILER_LINE) { expect(s.y).toBe(RAIL_ARRIVAL.y); expect(s.x).toBeLessThan(RAIL_ARRIVAL.x); }
  });

  it('pins the interest sizes the shots were framed for', () => {
    expect(CELL_SIZE).toBe(2048);
    expect(Math.round(shellViewHalfExtent(getShipKind('fighter')))).toMatchInlineSnapshot(`6400`);
  });

  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 15_000);

  it('seeds the battery, the pilot\'s line and V, and the hostiles', { timeout: 60_000 }, async () => {
    harness = await bootSectorTestServer(structuredClone(SHOWCASE_ROOMS['showcase-trailer-battle']) as unknown as Record<string, unknown>);
    const pid = randomUUID();
    await harness.connectActive(pid, { shipKind: 'fighter' });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    const internal = room._internals;

    // The battery: built, linked, powered, every gun facing south.
    for (let i = 0; i < 5; i++) internal.pulseStructureGrid();
    internal.rebuildStructuresSlice();
    const rows = internal.getStructuresSlice() ?? [];
    const sieges = [...internal.structureRegistry.all()].filter((r) => r.kind === 'siege_gun_80cm');
    expect(sieges).toHaveLength(TRAILER_SIEGE_GUNS);
    const adj = internal.structureRegistry.adjacencyMap();
    for (const g of sieges) {
      expect(g.isConstructed, 'built').toBe(true);
      expect(g.rot, 'facing south').toBe(TRAILER_GUN_ROT);
      expect((adj.get(g.id) ?? []).length, 'linked').toBeGreaterThan(0);
    }
    expect(rows.filter((r) => r.kind === 'siege_gun_80cm').every((r) => r.powered), 'all powered').toBe(true);

    // The pilot's own hulls (scene `fleet`): the line and the V, AI-flown.
    const own = (): string[] => [...state.ships.values()]
      .filter((s) => s.playerId === pid && internal.fleet.isAttached(s.shipInstanceId)).map((s) => s.kind as string);
    for (let i = 0; i < 100 && own().length < TRAILER_LINE.length + 4; i++) await harness.advance(100);
    expect(own().sort()).toEqual([...TRAILER_LINE.map((s) => s.kind as string), 'fighter', 'fighter', 'fighter', 'fighter'].sort());

    // The hostiles: the cruiser, its fighters and the rail battleship (waiting
    // far east until it warps in).
    const swarm = [...internal.swarmRegistry.all()].filter((r) => r.kind === 1);
    const of = (k: string) => swarm.filter((r) => r.shipKind === k);
    expect(of('light-cruiser')).toHaveLength(1);
    expect(of('fighter')).toHaveLength(6);
    expect(of('battleship-rail')).toHaveLength(1);
    for (const r of [...of('light-cruiser'), ...of('fighter'), ...of('battleship-rail')]) {
      expect(internal.npcHostileTo(r.id, pid), `${r.shipKind} hostile`).toBe(true);
    }
  });
});
