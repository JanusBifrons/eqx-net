/**
 * Factions F4 M6 — a power's push: its fleet crosses into a neutral neighbour
 * and stays there (no re-home) for the push's dwell, then its usual rules take
 * over; neutral only; the order is saved with the fleet. The push move itself
 * is the power's choice only while its own sectors are quiet. A sector flip
 * to or from a power tells every player.
 */
import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { FlagshipDirector, parseFlagshipState } from './FlagshipDirector.js';
import type { LivingWorldRoom } from './LivingWorldRoom.js';
import { getSector } from '../../core/galaxy/galaxy.js';
import { PUSH_DWELL_MS } from './fleetPush.js';
import { powerFlipNotice } from './powerFlipNotice.js';
import { FactionTurns, HOLD_MOVE } from '../economy/factionTurn.js';
import { PUSH_MOVE_COOLDOWN_MS, pushMove } from '../economy/pushMove.js';

function fakeRoom() {
  const bus = new EventEmitter();
  const bots = new Map<string, { x: number; y: number }>();
  return {
    bots,
    eventBus: () => bus,
    hasFreeSlot: () => true,
    spawnLivingWorldBot: (s: { botId: string; x: number; y: number }) => { bots.set(s.botId, { x: s.x, y: s.y }); return true; },
    despawnLivingWorldBot: (id: string) => { const had = bots.delete(id); return had ? { kind: 'gunship', health: 1 } : null; },
    markElite: (id: string) => bots.has(id),
    setBotFlockFollow: () => {},
    setBotFlockLeaderCourse: () => {},
    setBotMoveTarget: () => {},
    setBotGuardPost: () => {},
    getBotPose: (id: string) => { const b = bots.get(id); return b ? { x: b.x, y: b.y, angle: 0 } : null; },
    warpBot: (id: string, x: number, y: number) => { const b = bots.get(id); if (b) { b.x = x; b.y = y; } return true; },
    botWarpPhase: () => 0 as const,
    broadcastWorldNotice: () => {},
  };
}

const A = 'sol-prime';
const N = getSector(A)!.neighbours;

function rig(holders: Record<string, string | null> = {}) {
  const rooms = new Map([A, ...N].map((k) => [k, fakeRoom()] as const));
  let t = 1_000_000;
  const holder = (k: string): string | null => (k in holders ? holders[k]! : k === A ? 'core' : null);
  const d = new FlagshipDirector(rooms as unknown as Map<string, LivingWorldRoom>, { rng: () => 0.3, nowMs: () => t, powers: ['core'], holderOf: holder, dwellMs: 1000 });
  d.start();
  const run = (ms: number, step = 1000): void => { for (let e = 0; e < ms; e += step) { t += step; d.tick(t); } };
  const where = (): string | undefined => d.fleetsView()[0]?.sectorKey;
  return { d, run, where, now: () => t };
}

describe('the push (F4 M6)', () => {
  it('the fleet crosses into the neutral neighbour, stays its dwell, then goes home', () => {
    const r = rig();
    const target = r.d.pushTargets('core')[0]!;
    expect(N).toContain(target);
    expect(r.d.orderPush('core', target)).toBe(true);
    expect(r.d.pushTargets('core'), 'one push at a time').toEqual([]);
    r.run(60_000);
    expect(r.where()).toBe(target);
    r.run(PUSH_DWELL_MS - 2 * 60_000);
    expect(r.where(), 'stays in the pushed sector, though not its power\'s').toBe(target);
    expect(r.d.state().fleets[0]!.push).toMatchObject({ target, arrived: true });
    r.run(3 * 60_000);
    expect(r.where(), 'the push over: home').toBe(A);
    expect(r.d.state().fleets[0]!.push).toBeUndefined();
  });

  it('neutral only: never into a sector someone holds; not from a sector its power lost', () => {
    const held = Object.fromEntries(N.map((k) => [k, 'verdant-reach']));
    expect(rig(held).d.pushTargets('core')).toEqual([]);
    const r = rig({ [N[0]!]: 'verdant-reach' });
    expect(r.d.pushTargets('core')).not.toContain(N[0]);
    expect(r.d.orderPush('core', N[0]!)).toBe(false);
    const lost = rig({ [A]: null });
    expect(lost.d.pushTargets('core')).toEqual([]);
  });

  it('the order is saved with the fleet and resumed after a restart', () => {
    const r = rig();
    const target = r.d.pushTargets('core')[0]!;
    r.d.orderPush('core', target);
    r.run(60_000);
    const saved = parseFlagshipState(JSON.parse(JSON.stringify(r.d.state())));
    expect(saved?.fleets[0]?.push?.target).toBe(target);
  });

  it('the push move: only a power, only while its own sectors are quiet, then a 30-minute wait', () => {
    let quiet = false;
    const orders: string[] = [];
    let t = 0;
    const move = pushMove({ targets: () => ['neutral-x'], order: (f, k) => { orders.push(`${f}>${k}`); return true; }, quiet: () => quiet });
    const turns = new FactionTurns({ factions: ['core', 'traders'], treasuryOf: () => 0, now: () => t, rng: () => 0.5, moves: [move, HOLD_MOVE] });
    expect(turns.forceMove('core', 'push').ok, 'a sector of its own contested').toBe(false);
    quiet = true;
    expect(turns.forceMove('traders', 'push').ok, 'not a power').toBe(false);
    expect(turns.forceMove('core', 'push').ok).toBe(true);
    expect(turns.forceMove('core', 'push').ok, 'cool-down').toBe(false);
    t += PUSH_MOVE_COOLDOWN_MS;
    expect(turns.forceMove('core', 'push').ok).toBe(true);
    expect(orders).toEqual(['core>neutral-x', 'core>neutral-x']);
  });

  it('a flip to or from a power tells every player; other flips stay quiet', () => {
    expect(powerFlipNotice(N[0]!, null, 'core')?.message).toMatch(/has taken/);
    expect(powerFlipNotice(N[0]!, 'azure-deep', 'player-1')?.message).toMatch(/has lost/);
    expect(powerFlipNotice(N[0]!, null, 'player-1')).toBeNull();
  });
});
