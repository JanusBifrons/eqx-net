/**
 * Factions F3 T1 — the faction turn: every money-keeping faction takes a turn
 * every 3–5 game minutes (spread out, a few per tick), the only move is Hold,
 * each turn is logged, and the schedule survives a restart of any length.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setAuditSink, type AuditEvent } from '../audit/GameplayAuditLog.js';
import { clearEvents, getRecentEventsByTag } from '../debug/ServerEventLog.js';
import { MINOR_FACTIONS, npcFactions } from '../../shared-types/factions.js';
import { earnsMoney } from './factionTreasury.js';
import { WorldNoticeSchema } from '../../shared-types/worldNotice.js';
import {
  FACTION_TURN_MAX_MS, FACTION_TURN_MIN_MS, FACTION_TURNS_PER_TICK, FactionTurns, HOLD_MOVE, companiesOnly, isCompanyFaction, isRaiderFaction, powersOnly, raidersOnly, type FactionMove,
} from './factionTurn.js';

function rig(factions: readonly string[], extra: Partial<ConstructorParameters<typeof FactionTurns>[0]> = {}) {
  let t = 1_000_000;
  const saves: string[] = [];
  const turns = new FactionTurns({ factions, treasuryOf: (f) => (f === 'core' ? 100_000 : 5_000), now: () => t, rng: () => 0.5, save: (j) => saves.push(j), ...extra });
  const run = (ms: number, step = 1500): void => { for (let e = 0; e < ms; e += step) { t += step; turns.tick(t); } };
  return { turns, saves, run, now: () => t };
}

afterEach(() => setAuditSink(null));

describe('the faction turn (F3 T1)', () => {
  it('every money-keeping faction takes Hold turns 3–5 game minutes apart, logged', () => {
    const factions = [...npcFactions()].filter(earnsMoney).map((f) => f.id);
    expect(factions.length).toBeGreaterThan(50);
    const audit: AuditEvent[] = [];
    setAuditSink((e) => audit.push(e));
    clearEvents();
    const { turns, run } = rig(factions);
    run(FACTION_TURN_MAX_MS + 60_000);
    const r = turns.readout();
    for (const f of factions) {
      expect(r[f]?.turns, f).toBeGreaterThanOrEqual(1);
      expect(r[f]?.last?.move, f).toBe('hold');
    }
    const turnsAudit = audit.filter((e) => e.event === 'faction_turn');
    expect(turnsAudit.length).toBe(Object.values(r).reduce((n, s) => n + s.turns, 0));
    expect(turnsAudit.find((e) => e.event === 'faction_turn' && e.faction === 'core')).toMatchObject({ move: 'hold', treasury: 100_000 });
    expect(getRecentEventsByTag('faction_turn').length).toBeGreaterThan(0);
    // The next turn is 3–5 minutes after the last.
    for (const f of factions) {
      const gap = r[f]!.nextAtMs - r[f]!.last!.atMs;
      expect(gap).toBeGreaterThanOrEqual(FACTION_TURN_MIN_MS);
      expect(gap).toBeLessThanOrEqual(FACTION_TURN_MAX_MS);
    }
  });

  it('spreads first turns out and caps the turns in one tick', () => {
    const factions = Array.from({ length: 40 }, (_, i) => `co-${i}`);
    const { turns, run } = rig(factions);
    run(FACTION_TURN_MAX_MS / 2);
    const firstHalf = Object.values(turns.readout()).filter((s) => s.turns > 0).length;
    expect(firstHalf, 'not all at once').toBeGreaterThan(5);
    expect(firstHalf).toBeLessThan(40);
    // A long downtime: everything is overdue; one tick takes only a few.
    const late = rig(factions);
    late.turns.tick(late.now() + 24 * 3600_000);
    expect(Object.values(late.turns.readout()).filter((s) => s.turns > 0)).toHaveLength(FACTION_TURNS_PER_TICK);
  });

  it('picks the first move the faction can really do; Hold is the fallback', () => {
    const done: string[] = [];
    const rich: FactionMove = { id: 'spend', canDo: (l) => l.treasury > 50_000, act: (l) => { done.push(l.faction); } };
    const hold: FactionMove = { id: 'hold', canDo: () => true, act: () => undefined };
    const { turns, run } = rig(['core', 'pirates'], { moves: [rich, hold] });
    run(FACTION_TURN_MAX_MS + 1500);
    expect(turns.readout()['core']?.last?.move).toBe('spend');
    expect(turns.readout()['pirates']?.last?.move).toBe('hold');
    expect(done).toContain('core');
    expect(done).not.toContain('pirates');
  });

  it('saves the schedule and resumes it after a restart of any length', () => {
    const { turns, saves, run } = rig(['core', 'traders']);
    run(FACTION_TURN_MAX_MS + 60_000);
    turns.persist();
    const row = saves.at(-1)!;
    const before = turns.readout();
    // Restart a day later: the saved schedule is kept, then the overdue turns run.
    let t = before['core']!.nextAtMs + 24 * 3600_000;
    const again = new FactionTurns({ factions: ['core', 'traders'], treasuryOf: () => 1, restore: row, now: () => t, rng: () => 0.5 });
    expect(again.readout()['core']).toEqual(before['core']);
    t += 1500;
    again.tick(t);
    expect(again.readout()['core']!.turns).toBe(before['core']!.turns + 1);
    // A corrupt row starts a fresh schedule rather than failing.
    expect(new FactionTurns({ factions: ['core'], treasuryOf: () => 1, restore: '{bad' }).readout()['core']!.turns).toBe(0);
  });

  it('saves at most every 30 s while turns run', () => {
    const { saves, run } = rig(Array.from({ length: 30 }, (_, i) => `co-${i}`));
    run(FACTION_TURN_MAX_MS);
    expect(saves.length).toBeGreaterThan(0);
    expect(saves.length).toBeLessThanOrEqual(Math.ceil(FACTION_TURN_MAX_MS / 30_000) + 1);
  });
});

describe('faction moves (F4)', () => {
  it('empire moves run for the four powers only; a refused move falls through; a cool-down holds it off and is saved', () => {
    let tries = 0;
    let refuse = true;
    const fort: FactionMove = powersOnly({ id: 'fort', canDo: () => true, act: () => { tries++; return !refuse; }, cooldownMs: 30 * 60_000 });
    const { turns, saves, run, now } = rig(['core', 'traders'], { moves: [fort, HOLD_MOVE] });
    run(FACTION_TURN_MAX_MS + 1500);
    expect(turns.readout()['traders']?.last?.move, 'not a power').toBe('hold');
    expect(turns.readout()['core']?.last?.move, 'refused: falls through to hold').toBe('hold');
    expect(tries).toBeGreaterThan(0);
    refuse = false;
    expect(turns.forceMove('core', 'fort')).toEqual({ ok: true });
    expect(turns.readout()['core']?.last?.move).toBe('fort');
    expect(turns.readout()['core']?.cooldowns?.['fort']).toBe(now() + 30 * 60_000);
    expect(turns.forceMove('core', 'fort'), 'on its cool-down').toEqual({ ok: false, reason: 'cannot do it now' });
    expect(turns.forceMove('traders', 'fort'), 'powers only').toEqual({ ok: false, reason: 'cannot do it now' });
    expect(turns.forceMove('core', 'nope').ok).toBe(false);
    turns.persist();
    const again = new FactionTurns({ factions: ['core'], treasuryOf: () => 1, restore: saves.at(-1)!, now, moves: [fort, HOLD_MOVE] });
    expect(again.readout()['core']?.cooldowns?.['fort'], 'cool-down survives a restart').toBe(now() + 30 * 60_000);
    expect(again.forceMove('core', 'fort').ok).toBe(false);
  });

  it('company moves (F5) run for the minor companies only: never a power, a raider band or the traders guild', () => {
    const minors = MINOR_FACTIONS;
    const company = minors.find((f) => f.specialty !== 'raider')!.id;
    const raider = minors.find((f) => f.specialty === 'raider')!.id;
    expect(isCompanyFaction(company)).toBe(true);
    for (const f of [raider, 'traders', 'core', 'robots', 'player-1']) expect(isCompanyFaction(f), f).toBe(false);
    let made = 0;
    const route: FactionMove = companiesOnly({ id: 'route', canDo: () => true, act: () => { made++; } });
    const { turns, run } = rig([company, raider, 'traders', 'core'], { moves: [route, HOLD_MOVE] });
    run(FACTION_TURN_MAX_MS + 1500);
    expect(turns.readout()[company]?.last?.move).toBe('route');
    for (const f of [raider, 'traders', 'core']) expect(turns.readout()[f]?.last?.move, f).toBe('hold');
    expect(made).toBeGreaterThan(0);
  });

  it('raider moves (F6) run for the raider bands only: never a company, a power or the traders guild', () => {
    const company = MINOR_FACTIONS.find((f) => f.specialty !== 'raider')!.id;
    const raider = MINOR_FACTIONS.find((f) => f.specialty === 'raider')!.id;
    expect(isRaiderFaction(raider)).toBe(true);
    for (const f of [company, 'traders', 'core', 'robots', 'player-1']) expect(isRaiderFaction(f), f).toBe(false);
    let made = 0;
    const raid: FactionMove = raidersOnly({ id: 'raid', canDo: () => true, act: () => { made++; } });
    const { turns, run } = rig([company, raider, 'traders', 'core'], { moves: [raid, HOLD_MOVE] });
    run(FACTION_TURN_MAX_MS + 1500);
    expect(turns.readout()[raider]?.last?.move).toBe('raid');
    for (const f of [company, 'traders', 'core']) expect(turns.readout()[f]?.last?.move, f).toBe('hold');
    expect(made).toBeGreaterThan(0);
  });

  it('a faction notice is a world notice both sides accept', () => {
    expect(WorldNoticeSchema.safeParse({ type: 'world_notice', kind: 'faction', message: 'The Sol Dominion has fortified a border.' }).success).toBe(true);
  });
});
