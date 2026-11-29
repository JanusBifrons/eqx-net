import { describe, expect, it } from 'vitest';
import {
  fightRound,
  pacedFightMs,
  resolveFight,
  startFight,
  trackingFactor,
  type Fight,
  type FightShipInput,
} from './offscreenFight.js';
import { OFFSCREEN_FIGHT_OPTIONS } from './OffscreenFightOptions.js';
import { MOUNT_SIZE_TUNING } from '../../shared-types/shipScale/tuning.js';
import { getShipKind } from '../../shared-types/shipKinds.js';

function side(prefix: string, kind: string, n: number): FightShipInput[] {
  const out: FightShipInput[] = [];
  for (let i = 0; i < n; i++) out.push({ id: `${prefix}-${i}`, kind });
  return out;
}

function summary(f: Fight): string {
  return f.ships.map((s) => `${s.id}:${s.state}:${Math.round(s.hull)}:${s.leftAtRound}`).join('|') + `|w${f.winner}|r${f.round}`;
}

describe('offscreenFight (empty-sectors S6a)', () => {
  it('is replayable: the same ships and seed fight the same fight', () => {
    const a = resolveFight(side('a', 'fighter', 4), side('b', 'gunship', 3), 42);
    const b = resolveFight(side('a', 'fighter', 4), side('b', 'gunship', 3), 42);
    expect(summary(a)).toBe(summary(b));
    // A different seed rolls different dice.
    const seeds = new Set<string>();
    for (let s = 0; s < 8; s++) seeds.add(summary(resolveFight(side('a', 'fighter', 4), side('b', 'gunship', 3), s)));
    expect(seeds.size).toBeGreaterThan(1);
  });

  it('the bigger force wins, and wins more often than not across seeds', () => {
    let wins = 0;
    for (let s = 0; s < 40; s++) {
      const f = resolveFight(side('a', 'fighter', 6), side('b', 'fighter', 2), s);
      expect(f.over).toBe(true);
      if (f.winner === 0) wins++;
    }
    expect(wins).toBeGreaterThanOrEqual(36);
  });

  it('a fight runs over several rounds, never in one blow', () => {
    const f = resolveFight(side('a', 'fighter', 3), side('b', 'fighter', 3), 7);
    expect(f.round).toBeGreaterThan(2);
    expect(pacedFightMs(f.round)).toBeGreaterThanOrEqual(OFFSCREEN_FIGHT_OPTIONS.minFightMs);
    expect(pacedFightMs(10_000)).toBe(10_000 * OFFSCREEN_FIGHT_OPTIONS.roundMs * OFFSCREEN_FIGHT_OPTIONS.durationMul);
  });

  it('big guns track small ships worse (anti-fighter vs anti-capital from MOUNT_SIZE_TUNING)', () => {
    const fighterR = getShipKind('fighter').radius;
    const capitalR = getShipKind('battleship').radius;
    const xl = MOUNT_SIZE_TUNING.XL.radius;
    const aa = MOUNT_SIZE_TUNING.AA.radius;
    expect(trackingFactor(fighterR, xl, OFFSCREEN_FIGHT_OPTIONS)).toBeLessThan(trackingFactor(fighterR, aa, OFFSCREEN_FIGHT_OPTIONS));
    expect(trackingFactor(capitalR, xl, OFFSCREEN_FIGHT_OPTIONS)).toBe(1);
  });

  it('a gunless hauler is still a target: raiders win by killing or chasing it off', () => {
    for (let s = 0; s < 10; s++) {
      const f = resolveFight(side('h', 'trader-hauler', 1), side('r', 'fighter', 3), s);
      expect(f.winner).toBe(1);
      expect(['destroyed', 'fled']).toContain(f.ships[0]!.state);
    }
  });

  it('nobody armed: over at once, no winner', () => {
    const f = startFight(side('a', 'cargo-pod', 1), side('b', 'cargo-pod', 1), 1);
    expect(f.over).toBe(true);
    expect(f.winner).toBeNull();
    expect(fightRound(f)).toBe(false);
  });

  it('starts from the hull and shield it is given', () => {
    const f = startFight([{ id: 'a', kind: 'fighter', hull: 10, shield: 0 }], side('b', 'fighter', 1), 3);
    expect(f.ships[0]!.hull).toBe(10);
    expect(f.ships[0]!.shield).toBe(0);
    while (fightRound(f)) { /* run */ }
    expect(f.winner).toBe(1);
  });

  it('the real morale dice make losers run: some outgunned ships flee across seeds', () => {
    let fled = 0;
    for (let s = 0; s < 30; s++) {
      const f = resolveFight(side('a', 'scout', 2), side('b', 'heavy', 6), s);
      for (const sh of f.ships) if (sh.side === 0 && sh.state === 'fled') fled++;
    }
    expect(fled).toBeGreaterThan(0);
  });

  it('a mining laser cannot cut a raised shield (weaponTargetFactor per layer)', () => {
    const f = startFight(side('m', 'mining-skiff', 1), [{ id: 't', kind: 'fighter', hull: 263 }], 5);
    const target = f.ships[1]!;
    for (let i = 0; i < 5 && fightRound(f); i++) { /* run */ }
    // The fighter is on the other side and shoots back, but its own shield only
    // ever falls to the skiff's zero-shield-factor laser if something else hit it.
    expect(target.shield).toBe(getShipKind('fighter').shieldMax);
  });
});
