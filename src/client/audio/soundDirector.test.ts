/**
 * Sound spike: the railgun charge is timed to the drawn shot. It joins a
 * charge at the point reached, peaks as the slug shows, and is cut (fast) on
 * that frame; a cancelled charge just fades.
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '@core/contracts/render/RenderMirror';
import type { IAudio } from '@core/contracts/IAudio';
import { isCapitalKindId } from '@core/combat/capitalHits.js';
import { SHIP_KINDS_LIST } from '../../shared-types/shipKinds/catalogueOrder.js';
import { CHARGE_CUT_MS, CHARGE_WAIT_MAX_MS, SoundDirector } from './soundDirector.js';
import { DISPLAY_DELAY_MS } from '../net/swarmDelaySizing.js';

const CAP = SHIP_KINDS_LIST.find((k) => isCapitalKindId(k.id))!.id;
const EID = 7;

type Call = { op: 'hold' | 'release' | 'play'; key: string; offset?: number };
function fakeAudio(calls: Call[]): IAudio {
  return {
    playLaserFire() {}, playExplosion() {}, setClockRate() {}, setListener() {},
    play(soundId) { calls.push({ op: 'play', key: soundId }); },
    hold(key, soundId, _x, _y, _s, _r, offsetSec) { calls.push({ op: 'hold', key: `${key}|${soundId}`, offset: offsetSec }); },
    release(key) { calls.push({ op: 'release', key }); },
    endFrame() {}, suspendAll: async () => {}, resumeAll: async () => {}, dispose() {},
  };
}

function mirror(mask: number, startTick: number, nowTick: number, shot = false): RenderMirror {
  const drone = {
    x: 0, y: 0, vx: 0, vy: 0, kind: 1, shipKind: CAP, chargingMask: mask, chargeStartTick: mask ? startTick : undefined,
    lastUpdateTick: nowTick,
  };
  const projectiles = new Map(shot ? [['p1', { x: 0, y: 0, ownerId: `swarm-${EID}`, weaponId: 'railgun', isGhost: false }]] : []);
  return { swarm: new Map([[EID, drone]]), ships: new Map(), projectiles, localPlayerId: null } as unknown as RenderMirror;
}

function rig() {
  const calls: Call[] = [];
  let t = 0;
  const dir = new SoundDirector(fakeAudio(calls), () => t);
  return { calls, dir, at: (ms: number) => { t = ms; calls.length = 0; } };
}

describe('railgun charge sound timing', () => {
  it('joins a charge part-way at the point reached, behind the server by the display delay', () => {
    const { calls, dir, at } = rig();
    at(0);
    dir.step(mirror(1, 0, 180), 0, 0, 900); // 3 s into the server's charge
    const h = calls.find((c) => c.op === 'hold')!;
    expect(h.key).toBe('c:7|rail_charge');
    expect(h.offset).toBeCloseTo(3 - DISPLAY_DELAY_MS / 1000, 3);
  });

  it('switches to the steady peak loop once the charge passes its peak', () => {
    const { calls, dir, at } = rig();
    at(0);
    dir.step(mirror(1, 0, 420), 0, 0, 900); // 7 s: still waiting to bear
    expect(calls.filter((c) => c.op === 'hold').map((c) => c.key)).toEqual(['ch:7|rail_charge_hold']);
  });

  it('holds a full charge after the mask clears until the slug shows, then cuts it that frame', () => {
    const { calls, dir, at } = rig();
    at(0); dir.step(mirror(1, 0, 359), 0, 0, 900);
    at(16); dir.step(mirror(0, 0, 360), 0, 0, 900); // server fired: mask off, slug not drawn yet
    expect(calls.some((c) => c.op === 'hold' && (c.key.startsWith('c:7') || c.key.startsWith('ch:7')))).toBe(true);
    expect(calls.some((c) => c.op === 'release')).toBe(false);
    at(110); dir.step(mirror(0, 0, 366, true), 0, 0, 900); // the slug shows
    expect(calls.filter((c) => c.op === 'play').map((c) => c.key)).toContain('rail_fire');
    expect(calls.filter((c) => c.op === 'release').map((c) => c.key).sort()).toEqual(['c:7', 'ch:7']);
    expect(calls.some((c) => c.op === 'hold' && c.key.includes('charge'))).toBe(false);
    expect(CHARGE_CUT_MS).toBeLessThanOrEqual(60);
  });

  it('plays a rail shot with no heard charge in the bed, not as the hero', () => {
    const { calls, dir, at } = rig();
    at(0); dir.step(mirror(0, 0, 100), 0, 0, 900);
    at(16); dir.step(mirror(0, 0, 101, true), 0, 0, 900);
    const plays = calls.filter((c) => c.op === 'play').map((c) => c.key);
    expect(plays).toContain('rail_fire_bed');
    expect(plays).not.toContain('rail_fire');
  });

  it('lets a full charge fade if no slug shows within the wait cap', () => {
    const { calls, dir, at } = rig();
    at(0); dir.step(mirror(1, 0, 359), 0, 0, 900);
    at(16); dir.step(mirror(0, 0, 360), 0, 0, 900);
    at(16 + CHARGE_WAIT_MAX_MS + 1); dir.step(mirror(0, 0, 380), 0, 0, 900);
    expect(calls.some((c) => c.op === 'hold' && c.key.includes('charge'))).toBe(false);
    expect(calls.some((c) => c.op === 'release')).toBe(false); // normal fade, not a cut
  });

  it('a cancelled charge (well short of full) just fades', () => {
    const { calls, dir, at } = rig();
    at(0); dir.step(mirror(1, 0, 120), 0, 0, 900);
    at(16); dir.step(mirror(0, 0, 121), 0, 0, 900);
    expect(calls.some((c) => c.op === 'hold' && c.key.includes('charge'))).toBe(false);
    expect(calls.some((c) => c.op === 'release')).toBe(false);
  });
});
