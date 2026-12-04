/**
 * Sensors S7c — off-screen fight dice with the spot roll (owner pick
 * 2026-12-02: "spot roll each round"). Each round every ship in the fight
 * rolls to be seen with the live acquire odds (`spotChance(signatureFor)`);
 * an unseen ship cannot be picked as a target that round. Capitals roll like
 * every ship, as the live AI picture does (`SensorSubsystem.aiSees` has no
 * capital exception; "capitals stay visible" is the client fog's draw rule).
 * Switch off: the fight is the one rolled before S7c, draw for draw.
 */
import { describe, expect, it } from 'vitest';
import { fightRound, resolveFight, startFight, type Fight, type FightShip, type FightShipInput } from './offscreenFight.js';
import { OFFSCREEN_FIGHT_OPTIONS, type OffscreenFightOptions } from './OffscreenFightOptions.js';
import { spotChance } from '../../shared-types/sensors/spotting.js';
import { signatureFor } from '../../shared-types/combat/lockProfile.js';
import { getShipKind } from '../../shared-types/shipKinds.js';

const ON: OffscreenFightOptions = { ...OFFSCREEN_FIGHT_OPTIONS, sensors: true };
const OFF: OffscreenFightOptions = { ...OFFSCREEN_FIGHT_OPTIONS, sensors: false };

function side(prefix: string, kind: string, n: number): FightShipInput[] {
  const out: FightShipInput[] = [];
  for (let i = 0; i < n; i++) out.push({ id: `${prefix}-${i}`, kind });
  return out;
}

function summary(f: Fight): string {
  return f.ships.map((s) => `${s.id}:${s.state}:${s.hull.toFixed(6)}:${s.shield.toFixed(6)}:${s.leftAtRound}`).join('|') + `|w${f.winner}|r${f.round}`;
}

/** Test hook: force a ship's per-round spot odds. */
function setOdds(s: FightShip, p: number): void {
  (s as { spotChance: number }).spotChance = p;
}

describe('offscreenFight sensors S7c: a spot roll each round', () => {
  it('a ship that is never spotted is never targeted (its twin is)', () => {
    const f = startFight([{ id: 'a', kind: 'fighter' }], [{ id: 'hidden', kind: 'fighter' }, { id: 'seen', kind: 'fighter' }], 3, ON);
    const hidden = f.ships[1]!, seen = f.ships[2]!;
    setOdds(hidden, 0);
    setOdds(seen, 1);
    let rounds = 0;
    while (rounds < 50 && fightRound(f)) {
      rounds++;
      expect(hidden.spotted).toBe(false);
      expect(hidden.hull).toBe(hidden.maxHull);
      expect(hidden.shield).toBe(hidden.kind.shieldMax);
    }
    expect(rounds).toBeGreaterThan(0);
    // The seen twin took the fire.
    expect(seen.hull < seen.maxHull || seen.shield < seen.kind.shieldMax).toBe(true);
  });

  it('with every enemy unseen this round nobody on the other side fires', () => {
    const f = startFight(side('a', 'fighter', 3), side('b', 'fighter', 3), 11, ON);
    for (const s of f.ships) setOdds(s, s.side === 1 ? 0 : 1);
    for (let r = 0; r < 5; r++) fightRound(f);
    for (const s of f.ships) {
      if (s.side !== 1) continue;
      expect(s.hull).toBe(s.maxHull);
      expect(s.shield).toBe(s.kind.shieldMax);
    }
  });

  it('odds are the live acquire odds by size; a capital rolls too but is almost always seen', () => {
    const f = startFight([{ id: 'a', kind: 'fighter' }], [{ id: 'b', kind: 'battleship' }], 1, ON);
    const fighter = f.ships[0]!, cap = f.ships[1]!;
    expect(fighter.spotChance).toBe(spotChance(signatureFor(getShipKind('fighter'))));
    expect(fighter.spotChance).toBeCloseTo(0.5, 6);
    expect(cap.isCapital).toBe(true);
    expect(cap.spotChance).toBe(spotChance(signatureFor(getShipKind('battleship'))));
    expect(cap.spotChance).toBeGreaterThan(0.9);
    // Over many rounds the fighter hides about half of them; the capital seldom.
    const g = startFight(side('a', 'fighter', 1), side('b', 'battleship', 1), 5, ON);
    for (const s of g.ships) (s as { guns: unknown }).guns = []; // nobody shoots: just the rolls
    let fighterSeen = 0, capSeen = 0;
    const n = 400;
    for (let r = 0; r < n; r++) {
      g.over = false;
      fightRound(g);
      if (g.ships[0]!.spotted) fighterSeen++;
      if (g.ships[1]!.spotted) capSeen++;
    }
    expect(fighterSeen / n).toBeGreaterThan(0.4);
    expect(fighterSeen / n).toBeLessThan(0.6);
    expect(capSeen / n).toBeGreaterThan(cap.spotChance - 0.05);
  });

  it('switch off: the same fight as before S7c, draw for draw (golden from the old resolver)', () => {
    const golden1 = 'a-0:destroyed:0.000000:0.000000:3|a-1:destroyed:0.000000:0.000000:1|a-2:fled:26.050103:0.000000:3|a-3:destroyed:0.000000:0.000000:5|b-0:fighting:177.067163:0.000000:-1|b-1:destroyed:0.000000:0.000000:3|b-2:fled:286.350676:0.000000:2|w1|r5';
    // Re-recorded from origin/main's resolver after the battleship's stats changed there.
    const golden2 = 'a-0:destroyed:0.000000:0.000000:3|a-1:destroyed:0.000000:0.000000:1|a-2:destroyed:0.000000:0.000000:2|b-0:fighting:10495.274910:0.000000:-1|w1|r3';
    for (const opts of [OFFSCREEN_FIGHT_OPTIONS, OFF]) {
      expect(summary(resolveFight(side('a', 'fighter', 4), side('b', 'gunship', 3), 42, opts))).toBe(golden1);
      expect(summary(resolveFight(side('a', 'fighter', 3), side('b', 'battleship', 1), 7, opts))).toBe(golden2);
      // Nobody is ever unseen with the switch off.
      const f = startFight(side('a', 'fighter', 3), side('b', 'fighter', 3), 9, opts);
      while (fightRound(f)) for (const s of f.ships) expect(s.spotted).toBe(true);
    }
  });

  it('is deterministic with the switch on, and the spot roll changes small-ship fights', () => {
    const a = resolveFight(side('a', 'fighter', 4), side('b', 'gunship', 3), 42, ON);
    const b = resolveFight(side('a', 'fighter', 4), side('b', 'gunship', 3), 42, ON);
    expect(summary(a)).toBe(summary(b));
    let differ = 0;
    for (let s = 0; s < 10; s++) {
      const on = summary(resolveFight(side('a', 'fighter', 3), side('b', 'fighter', 3), s, ON));
      const off = summary(resolveFight(side('a', 'fighter', 3), side('b', 'fighter', 3), s, OFF));
      if (on !== off) differ++;
    }
    expect(differ).toBeGreaterThan(0);
  });
});
