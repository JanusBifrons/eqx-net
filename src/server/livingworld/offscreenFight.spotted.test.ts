/**
 * Sensors S7g — the off-screen fight's morale counts only the enemies a side
 * has SPOTTED: SEEN this round, or FADING (seen within `FADE_SECONDS`, the
 * live picture's fade, through `contactState`). An enemy never spotted, or
 * GONE, does not make a ship feel outnumbered or outsized. Switch off: every
 * enemy counts, as before (the S7c golden test pins the whole fight).
 */
import { describe, expect, it } from 'vitest';
import { fightRound, startFight, type Fight, type FightShip, type FightShipInput } from './offscreenFight.js';
import { OFFSCREEN_FIGHT_OPTIONS, type OffscreenFightOptions } from './OffscreenFightOptions.js';
import { FADE_SECONDS } from '../../shared-types/sensors/spotting.js';

const ON: OffscreenFightOptions = { ...OFFSCREEN_FIGHT_OPTIONS, sensors: true };
const OFF: OffscreenFightOptions = { ...OFFSCREEN_FIGHT_OPTIONS, sensors: false };

function side(prefix: string, kind: string, n: number): FightShipInput[] {
  const out: FightShipInput[] = [];
  for (let i = 0; i < n; i++) out.push({ id: `${prefix}-${i}`, kind });
  return out;
}

/** Test hook: force a ship's per-round spot odds. */
function setOdds(s: FightShip, p: number): void {
  (s as { spotChance: number }).spotChance = p;
}

function disarm(s: FightShip): void {
  (s as { guns: unknown }).guns = [];
}

/** A lone fighter (+ optional ally) facing four fighters. Side 0 is never
 *  spotted and has no guns, so nobody is hurt: only the counting moves morale. */
function setup(opts: OffscreenFightOptions, allies: number): { f: Fight; subject: FightShip; ally: FightShip | undefined; enemies: FightShip[] } {
  const f = startFight(side('a', 'fighter', 1 + allies), side('b', 'fighter', 4), 17, opts);
  const own = f.ships.filter((s) => s.side === 0);
  const enemies = f.ships.filter((s) => s.side === 1);
  for (const s of own) { setOdds(s, 0); disarm(s); }
  return { f, subject: own[0]!, ally: own[1], enemies };
}

describe('offscreenFight sensors S7g: morale counts only spotted enemies', () => {
  it('four enemies never spotted do not make a lone fighter outnumbered (switch off: they do)', () => {
    const on = setup(ON, 0);
    for (const e of on.enemies) setOdds(e, 0);
    for (let r = 0; r < 10; r++) fightRound(on.f);
    expect(on.f.over).toBe(false);
    expect(on.subject.morale.triggerCount).toBe(0);
    expect(on.subject.state).toBe('fighting');

    const off = setup(OFF, 0);
    off.subject.shield = 1e12; // fire lands on the shield: no hull or burst trigger
    fightRound(off.f);
    expect(off.subject.hull).toBe(off.subject.maxHull);
    expect(off.subject.morale.triggerCount).toBe(1);
  });

  it('enemies seen once still count while FADING, and stop counting once GONE', () => {
    const roundsInFade = (FADE_SECONDS * 1000) / ON.roundMs; // 5 rounds at 2 s
    // Seen in round 1, then hidden; the ally leaves when `leaveAt` starts.
    const run = (leaveAt: number): number => {
      const t = setup(ON, 1);
      for (const e of t.enemies) setOdds(e, 1);
      fightRound(t.f); // round 1: SEEN, 4 enemies vs 2 ships: not outnumbered
      expect(t.subject.morale.triggerCount).toBe(0);
      for (const e of t.enemies) setOdds(e, 0);
      for (let r = 2; r < leaveAt; r++) fightRound(t.f);
      expect(t.subject.morale.triggerCount).toBe(0);
      t.ally!.state = 'fled';
      fightRound(t.f); // round `leaveAt`: alone against what it still counts
      return t.subject.morale.triggerCount;
    };
    // Last seen 2 s .. 8 s ago (round 1 at 2 s): FADING, the four still count.
    expect(run(2)).toBe(1);
    expect(run(roundsInFade)).toBe(1);
    // Last seen 10 s ago: GONE, nothing counts → no trigger.
    expect(run(1 + roundsInFade)).toBe(0);
  });

  it('only the spotted ones count: two seen of four is not outnumbered', () => {
    const t = setup(ON, 0);
    setOdds(t.enemies[0]!, 1);
    setOdds(t.enemies[1]!, 1);
    setOdds(t.enemies[2]!, 0);
    setOdds(t.enemies[3]!, 0);
    for (let r = 0; r < 10; r++) fightRound(t.f);
    expect(t.subject.morale.triggerCount).toBe(0);
    setOdds(t.enemies[2]!, 1);
    fightRound(t.f); // a third is seen: 3 ≥ 3 × 1
    expect(t.subject.morale.triggerCount).toBe(1);
  });
});
