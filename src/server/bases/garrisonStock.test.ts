/**
 * F3 S3 — a garrison flies only ships it has: a ship to put up takes a packed
 * interceptor from storage to a Shipyard on the network, launches from the
 * yard's bay when it is ready, and is packed back into storage when the room
 * goes (never paid as money). Garrisons not from stock stay free.
 */
import { describe, expect, it } from 'vitest';
import { npcOwner } from '../../shared-types/relations.js';
import { SANDBOX_SECTOR_KEY } from '../rooms/sealedSectors.js';
import type { StructureRecord, StructureRegistry } from '../structures/StructureRegistry.js';
import type { StorageService } from '../cargo/StorageService.js';
import { stepUnpack } from '../structures/shipyardUnpack.js';
import { GARRISON_HULL, garrisonStockHooks } from './garrisonStock.js';
import { PatrolSubsystem } from './PatrolSubsystem.js';

const OWNER = npcOwner('core', 'b0');
const BOX = { x0: -500, x1: 500, y0: -400, y1: 400 };

const rec = (id: string, kind: string, extra: Partial<StructureRecord> = {}): StructureRecord =>
  ({ id, kind, owner: OWNER, isConstructed: true, x: 0, y: 0, minerals: 0, ...extra }) as StructureRecord;

function rig(crates: number, sectorKey: string | null = 'g-1-1', withYard = true) {
  const bay = rec('bay', 'cargo_bay', { hold: { goods: {}, blueprints: [], packed: Array.from({ length: crates }, () => ({ product: GARRISON_HULL, quality: 60 })) } });
  const yard = rec('yard', 'shipyard', { packOutput: true });
  const recs = withYard ? [bay, yard] : [bay];
  const byId = new Map(recs.map((r) => [r.id, r]));
  const registry = { all: () => byId.values(), get: (id: string) => byId.get(id) } as unknown as StructureRegistry;
  const commits: string[][] = [];
  const storage = {
    networkFor: () => [bay],
    commitChanged: (t: readonly StructureRecord[]) => { commits.push(t.map((r) => r.id)); },
  } as unknown as StorageService;
  const poses = new Map<string, { x: number; y: number }>();
  const moves: Array<{ id: string; x: number; y: number }> = [];
  const sub = new PatrolSubsystem({
    spawn: (id, x, y) => { poses.set(id, { x, y }); return true; },
    poseOf: (id, out) => {
      const p = poses.get(id);
      if (!p) return false;
      out.x = p.x; out.y = p.y;
      return true;
    },
    moveTo: (id, x, y) => { moves.push({ id, x, y }); },
    markHostile: () => undefined,
    forEachPilot: () => undefined,
    isHostileToOwner: () => false,
    ...garrisonStockHooks({ registry: () => registry, componentOf: () => recs.map((r) => r.id), storage: () => storage, sectorKey: () => sectorKey }),
  });
  sub.addBase('s-mil', OWNER, 'core', BOX, 0, 0, 3);
  // The yard's launch hook, as the room wires it for an NPC owner.
  const launch = (r: StructureRecord, kind: string, q: number): boolean => sub.launchFrom(r.owner, kind, q, { x: 7, y: 8, parkX: 70, parkY: 80 });
  const pulse = (): void => { for (let i = 0; i < 20; i++) stepUnpack(yard, { powered: () => true, launchHull: launch }); };
  return { sub, poses, moves, bay, yard, commits, pulse };
}

const packed = (r: StructureRecord): number => r.hold?.packed?.filter((p) => p.product === GARRISON_HULL).length ?? 0;

describe('garrison from stock (F3 S3)', () => {
  it('ships come from crates through the yard, out of its bay', () => {
    const { sub, poses, moves, bay, yard, pulse } = rig(2);
    sub.tick(0);
    expect(poses.size, 'nothing appears from nowhere').toBe(0);
    expect(packed(bay)).toBe(0);
    expect(yard.unpacking).toHaveLength(2); // two crates, three ships short: one stays short
    pulse();
    expect(poses.size).toBe(2);
    expect([...poses.values()][0]).toEqual({ x: 7, y: 8 }); // on the yard's keel
    expect(moves.some((m) => m.x === 70 && m.y === 80)).toBe(true); // flies out to its park spot
    sub.tick(1000);
    expect(poses.size, 'no crate left: still short').toBe(2);
  });

  it('crates already at a yard are not asked for twice', () => {
    const { sub, bay, yard } = rig(5);
    sub.tick(0);
    sub.tick(1000);
    expect(yard.unpacking).toHaveLength(3);
    expect(packed(bay)).toBe(2);
  });

  it('a lost ship is replaced from stock after the respawn wait', () => {
    const { sub, poses, yard, pulse } = rig(4);
    sub.tick(0);
    pulse();
    expect(poses.size).toBe(3);
    poses.delete([...poses.keys()][0]!);
    sub.onDestroyed('x', 0);
    sub.tick(1000);
    expect(yard.unpacking ?? []).toHaveLength(0); // waits PATROL_RESPAWN_MS first
    sub.tick(120_000);
    expect(yard.unpacking).toHaveLength(1);
    pulse();
    expect(poses.size).toBe(3);
  });

  it('with no Shipyard the garrison stays short and the crates stay put', () => {
    const { sub, poses, bay } = rig(3, 'g-1-1', false);
    sub.tick(0);
    expect(poses.size).toBe(0);
    expect(packed(bay)).toBe(3);
  });

  it('the living garrison is packed back into storage when the room goes, once', () => {
    const { sub, bay, pulse } = rig(3);
    sub.tick(0);
    pulse();
    expect(packed(bay)).toBe(0);
    sub.bankLive();
    expect(packed(bay)).toBe(3);
    expect(bay.hold!.packed!.every((p) => p.quality === 60)).toBe(true); // the hulls they flew
    sub.bankLive();
    expect(packed(bay), 'banks once only').toBe(3);
  });

  it('a yard launch nobody is short of is refused (the yard keeps it)', () => {
    const { sub } = rig(0);
    expect(sub.launchFrom(OWNER, 'interceptor', 50, { x: 0, y: 0, parkX: 0, parkY: 0 })).toBe(true); // ship 0 was never up
    expect(sub.launchFrom(OWNER, 'gunship', 50, { x: 0, y: 0, parkX: 0, parkY: 0 }), 'not a garrison hull').toBe(false);
  });

  it('not from stock (the sandbox): free ships at the waypoints, nothing taken', () => {
    const { sub, poses, bay } = rig(3, SANDBOX_SECTOR_KEY);
    sub.tick(0);
    expect(poses.size).toBe(3);
    expect(packed(bay)).toBe(3);
    sub.bankLive();
    expect(packed(bay), 'nothing banked').toBe(3);
  });
});
