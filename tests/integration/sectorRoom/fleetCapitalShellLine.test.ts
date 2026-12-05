/**
 * A fleet capital's shells never fly into a friendly capital beside it.
 *
 * Found making the trailer (`showcase-trailer-battle`): the pilot's AI-flown
 * line (heavy cruiser, battlecruiser, battleship) killed its own
 * battlecruiser with 5" and 8" shells while its turrets engaged raider
 * fighters diving into the line. Two holes in the AI pilots' one
 * line-of-fire gate (`NpcLineOfFire.hullLineBlocked`):
 *   1. it measured the line to the brain's trigger target, but a capital's
 *      turrets fire on their own group locks with NO brain trigger, so the
 *      gate found no target and let every shell through unchecked;
 *   2. a naval shell's line ended at its target, but a shell that misses a
 *      fighter flies on for its whole reach into whoever is behind it.
 *
 * The scene: a pilot's heavy cruiser at the origin, AI-flown (spectating),
 * nose north, broadside east; another pilot's battlecruiser (a friendly body
 * to an owned hull's AI pilot) east of it, beam on. An idle robot cube
 * (hostile on sight) is the target:
 *   A. BEYOND the battlecruiser: the shells would hit the battlecruiser.
 *   B. IN FRONT of the battlecruiser: a shell that missed would hit it.
 * Either way no shell is fired while the battlecruiser is on the line; once
 * it moves off the line the cruiser's guns fire on the cube (the gate holds
 * fire, it doesn't silence the guns).
 *
 * Failing first: before the fix A's shells hit the battlecruiser (hole 1)
 * and B's shells were fired at the cube (hole 2).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { AiEntity, AiIntent, AiWorldView, IAiBehaviour } from '../../../src/core/contracts/IAiBehaviour.js';
import { getShipKind } from '../../../src/shared-types/shipKinds.js';
import { NAVAL_SHELL_WEAPON_IDS } from '../../../src/core/combat/shellFlight.js';
import type { WeaponId } from '../../../src/core/combat/WeaponCatalogue.js';

type DamageFn = (t: string, s: string, d: number, hx?: number, hy?: number, dx?: number, dy?: number, w?: string) => boolean;

const TARGET = 'shell-line-target';
/** The battlecruiser's centre, east of the cruiser's: a ~2,200 u gap between the hulls. */
const FRIEND_X = Math.round(getShipKind('heavy-cruiser').radius + getShipKind('battlecruiser').radius + 2200);
/** Real ms (4× game speed): 24 game s, long enough for a 5" shell to fly past the battlecruiser. */
const WATCH_MS = 6000;
/** Real ms (4× game speed) to wait for the first shell on the cube once the line is clear. */
const CLEAR_WAIT_MS = 8000;

describe('SectorRoom integration — a fleet capital\'s shells hold over a friendly capital', () => {
  let harness: SectorTestHarness;

  beforeEach(async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [], timeScale: 4 }); // 4× game speed: shells fly ~10 s
  }, 15_000);

  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  const room = (): SectorRoom => harness.getServerRoom()! as unknown as SectorRoom;

  /** The scene, the cube at (targetX, 0). Counts the cruiser's naval shell
   *  hits on the cube and on the battlecruiser. */
  async function scene(targetX: number): Promise<{ friendId: string; onTarget: () => number; onFriend: () => number }> {
    const friendId = randomUUID();
    await harness.connectActive(friendId, { shipKind: 'battlecruiser', spawnX: FRIEND_X, spawnY: 0, initialHull: 1_000_000_000, noselfdmg: 1 });

    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'heavy-cruiser', spawnX: 0, spawnY: 0, instantLock: true });
    const state = room().state as SectorState;
    let sid = '', friendSid = '';
    for (const [, s] of state.ships) {
      if (s.playerId === pid && s.isActive) sid = s.shipInstanceId;
      if (s.playerId === friendId && s.isActive) friendSid = s.shipInstanceId;
    }
    expect(sid).not.toBe('');
    expect(friendSid).not.toBe('');

    let onTarget = 0, onFriend = 0;
    const r = room() as unknown as { applyDamage: DamageFn };
    const orig = r.applyDamage.bind(room());
    r.applyDamage = (t, s, d, hx, hy, dx, dy, w) => {
      if (s === sid && w !== undefined && NAVAL_SHELL_WEAPON_IDS.has(w as WeaponId)) {
        if (t === TARGET) onTarget++;
        else if (t === friendId || t === friendSid) onFriend++;
      }
      return orig(t, s, d, hx, hy, dx, dy, w);
    };

    // Hand the cruiser to its AI pilot; it decides but holds still.
    client.send('spectate', { type: 'spectate' });
    await harness.advance(300);
    const internals = room()._internals;
    expect(internals.fleet.isAttached(sid)).toBe(true);
    internals.fleet.setStance(pid, [sid], 'aggressive');
    const brain = internals.aiBrainOf(sid)!;
    const decide = brain.tick.bind(brain);
    brain.tick = (self: AiEntity, view: AiWorldView): AiIntent => {
      const intent = decide(self, view);
      if (intent.input !== undefined) intent.input = 0;
      return intent;
    };

    // The target: an idle robot cube on the line.
    expect(internals.spawnTestDrone(TARGET, targetX, 0, 'robot-square')).toBe(true);
    const idle: AiIntent = { fx: 0, fy: 0, torque: 0 };
    (internals.aiBrainOf(TARGET) as IAiBehaviour).tick = () => idle;
    return { friendId, onTarget: () => onTarget, onFriend: () => onFriend };
  }

  /** Move the battlecruiser well off the line; the cruiser's guns then fire on the cube. */
  async function clearTheLine(friendId: string, onTarget: () => number): Promise<number> {
    room()._internals.postToWorker({
      type: 'SET_POSITION', entityId: friendId, x: FRIEND_X, y: 30_000, angle: 0, vx: 0, vy: 0, angvel: 0,
    });
    for (let i = 0; i < CLEAR_WAIT_MS / 100 && onTarget() === 0; i++) await harness.advance(100);
    return onTarget();
  }

  it('target BEYOND the battlecruiser: no shell hits it; off the line, the guns fire', async () => {
    const { friendId, onTarget, onFriend } = await scene(FRIEND_X * 2);
    await harness.advance(WATCH_MS);
    expect(onFriend(), 'shells that hit the friendly battlecruiser').toBe(0);
    expect(onTarget(), 'shells that reached the cube through the battlecruiser').toBe(0);
    expect(await clearTheLine(friendId, onTarget), 'line clear: shells on the cube').toBeGreaterThan(0);
  }, 60_000);

  it('target IN FRONT of the battlecruiser: no shell is fired (a miss would fly on into it); off the line, the guns fire', async () => {
    const { friendId, onTarget, onFriend } = await scene(Math.round(FRIEND_X * 0.5));
    await harness.advance(WATCH_MS);
    expect(onFriend(), 'shells that hit the friendly battlecruiser').toBe(0);
    expect(onTarget(), 'shells fired at the cube with the battlecruiser behind it').toBe(0);
    expect(await clearTheLine(friendId, onTarget), 'line clear: shells on the cube').toBeGreaterThan(0);
  }, 60_000);
});
