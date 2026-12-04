/**
 * Sensors S7c — a cold sector's dice fight rolls spotting when the sector's
 * sensors switch (`sensorsOnFor`) is on, and is the old fight when it is off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { planColdFight } from './coldSectorFights.js';
import { parkBot, takeParkedBots } from './coldBotPark.js';
import { sensorsOnFor } from './SensorSubsystem.js';
import { resolveFight, type Fight, type FightShipInput } from '../livingworld/offscreenFight.js';
import { OFFSCREEN_FIGHT_OPTIONS } from '../livingworld/OffscreenFightOptions.js';
import { fnv1a32 } from '../../core/random/rng.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { BotCarry } from '../livingworld/botTypes.js';

const ON_KEY = 'sandbox';
const OFF_KEY = GALAXY_SECTORS[5]!.key;

function carry(kind: string): BotCarry {
  return { kind: kind as BotCarry['kind'], health: getShipKind(kind).maxHealth, x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
}

/** Three drone fighters and two robots parked in `key`, as fight inputs. */
function park(key: string): { a: FightShipInput[]; b: FightShipInput[] } {
  const a: FightShipInput[] = [], b: FightShipInput[] = [];
  for (let i = 0; i < 3; i++) {
    parkBot(key, { botId: `lw-${i}`, carry: carry('fighter') });
    a.push({ id: `lw-${i}`, kind: 'fighter', hull: getShipKind('fighter').maxHealth });
  }
  for (let i = 0; i < 2; i++) {
    parkBot(key, { botId: `rb-${i}`, carry: carry('robot-square') });
    b.push({ id: `rb-${i}`, kind: 'robot-square', hull: getShipKind('robot-square').maxHealth });
  }
  return { a, b };
}

function hullsOf(f: Fight): string {
  return f.ships.map((s) => `${s.id}:${s.hull}`).sort().join('|');
}

function planHulls(key: string, now: number): string {
  const plan = planColdFight(key, now);
  expect(plan).not.toBeNull();
  return [...plan!.hulls].map(([id, h]) => `${id}:${h}`).sort().join('|');
}

describe('cold sector fights: sensors S7c switch', () => {
  afterEach(() => { takeParkedBots(ON_KEY); takeParkedBots(OFF_KEY); });

  it('a sensors sector plays the spot-roll dice; another sector plays the old dice', () => {
    expect(sensorsOnFor(ON_KEY)).toBe(true);
    expect(sensorsOnFor(OFF_KEY)).toBe(false);
    let checked = 0;
    for (let now = 1000; now < 1040 && checked < 3; now++) {
      const { a, b } = park(ON_KEY);
      const seed = fnv1a32(`${ON_KEY}:${now}`);
      const on = resolveFight(a, b, seed, { ...OFFSCREEN_FIGHT_OPTIONS, sensors: true });
      const off = resolveFight(a, b, seed, OFFSCREEN_FIGHT_OPTIONS);
      if (hullsOf(on) !== hullsOf(off)) {
        expect(planHulls(ON_KEY, now)).toBe(hullsOf(on));
        checked++;
      }
      takeParkedBots(ON_KEY);
    }
    expect(checked).toBeGreaterThan(0);
    const { a, b } = park(OFF_KEY);
    expect(planHulls(OFF_KEY, 1000)).toBe(hullsOf(resolveFight(a, b, fnv1a32(`${OFF_KEY}:1000`), OFFSCREEN_FIGHT_OPTIONS)));
  });
});
