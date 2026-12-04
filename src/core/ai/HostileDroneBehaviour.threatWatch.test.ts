/**
 * Sensors S7e: run from what they spot (`pilot/threatWatch.ts`).
 * Guide: docs/architecture/sensors.md "S7e run from what they spot".
 *
 * A pilot with no target looks round once per beat with the same side count,
 * sensor scan and morale die combat uses; a SEEN far-bigger threat rolls
 * (an unseen one never does). Flee runs and warps, Fall back flies to the
 * nearest friendly capital, Fight on carries on. A lone Aggressive fighter
 * that picks a battleship rolls on its first decision. Followers take their
 * leader's roll. Driven through the kinematic model of `applyShipInput`.
 */
import { describe, expect, it } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import type { AiEntity, AiIntent, AiSwarmView, AiTickStats, AiWorldView, IAiNeighbourQuery } from '../contracts/IAiBehaviour.js';
import { stepKinematic } from './pilotTestKit.js';
import { MANOEUVRE_FALL_BACK, MANOEUVRE_FLEE } from './tactics/manoeuvre.js';
import { MORALE_OUTCOME, type MoraleInputs, type MoraleOutcome } from './tactics/morale.js';
import { SquadMoraleBoard } from './pilot/threatWatch.js';

type Mut<T> = { -readonly [K in keyof T]: T[K] };
type Body = Mut<AiEntity> & { angvel: number };

const SCOUT = getShipKind('scout');
const FIGHTER = getShipKind('fighter');
const BS_R = getShipKind('battleship').radius;

interface Contact { id: string; x: number; y: number; side: string; radius: number; capital?: boolean }

interface Rig {
  b: HostileDroneBehaviour;
  self: Body;
  kind: ShipKind;
  view: Mut<AiWorldView>;
  contacts: Contact[];
  seen: Set<string>;
  fading: Map<string, { x: number; y: number }>;
  rolls: MoraleInputs[];
  stats: AiTickStats;
  tick: number;
}

/** Brute-force neighbour index over the rig's contacts plus its own ship. */
function grid(r: Rig): IAiNeighbourQuery {
  const at = (i: number): Contact => r.contacts[i]!;
  return {
    get count() { return r.contacts.length; },
    queryNeighbours(x, y, rad, maxK, out, excludeId) {
      let n = 0;
      for (let i = 0; i < r.contacts.length && n < maxK && n < out.length; i++) {
        const e = at(i);
        if (e.id !== excludeId && Math.hypot(e.x - x, e.y - y) <= rad) out[n++] = i;
      }
      return n;
    },
    idAt: (i) => at(i).id,
    xAt: (i) => at(i).x,
    yAt: (i) => at(i).y,
    vxAt: () => 0,
    vyAt: () => 0,
    radiusAt: (i) => at(i).radius,
    sideAt: (i) => at(i).side,
    isPilotAt: () => false,
    isCapitalAt: (i) => at(i).capital === true,
  };
}

function rig(kind: ShipKind, opts: { sensors?: boolean; forced?: MoraleOutcome; id?: string } = {}): Rig {
  const b = new HostileDroneBehaviour(kind, { side: 'players', ownerId: 'owner-1' });
  const r: Rig = {
    b, kind, self: { id: opts.id ?? 'own-1', x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 },
    contacts: [], seen: new Set(), fading: new Map(), rolls: [], stats: { decisions: 0, threatWatches: 0 }, tick: 1,
    view: { players: [], tick: 0, dtSec: 1 / 60 },
  };
  r.view.neighbours = grid(r);
  r.view.stats = r.stats;
  r.view.swarms = [];
  if (opts.sensors !== false) {
    r.view.sees = (_o, t) => r.seen.has(t);
    r.view.lastKnown = (_o, t, out) => {
      const s = r.fading.get(t);
      if (s === undefined) return false;
      out.x = s.x; out.y = s.y;
      return true;
    };
  }
  const forced = opts.forced ?? MORALE_OUTCOME.Flee;
  b.setMoraleRoll((inputs) => { r.rolls.push({ ...inputs }); return forced; });
  return r;
}

/** Add an enemy contact (robots side) the side SEES (or not). */
function enemy(r: Rig, id: string, x: number, y: number, radius: number, seen = true): Contact {
  const c: Contact = { id, x, y, side: 'robots', radius };
  r.contacts.push(c);
  (r.view.swarms as Mut<AiSwarmView>[]).push({ id, x, y, vx: 0, vy: 0, allegiance: 'robots', kindId: radius >= BS_R ? 'battleship' : null });
  if (seen) r.seen.add(id);
  return c;
}

function fly(r: Rig, ticks: number, each?: (intent: AiIntent | null) => boolean | void): void {
  for (let i = 0; i < ticks; i++, r.tick++) {
    r.view.tick = r.tick;
    if (each?.(null) === true) return;
    const intent = r.b.tick(r.self, r.view);
    stepKinematic(r.self, r.kind, intent);
  }
}

const fleeDir = (b: HostileDroneBehaviour): { x: number; y: number } => {
  const f = (b as unknown as { _decide: { flee: { dirX: number; dirY: number } } })._decide.flee;
  return { x: f.dirX, y: f.dirY };
};

describe('sensors S7e: run from what they spot', () => {
  it('a Defensive scout with no target flees a SEEN battleship and warps out', () => {
    const r = rig(SCOUT);
    r.b.setEngageOnSight(false);
    const S = r.b.getSensorRange();
    fly(r, 30);
    enemy(r, 'bs', 0.6 * S, 0, BS_R);
    fly(r, 61);
    expect(r.rolls.length).toBe(1);
    expect(r.rolls[0]!.enemySize).toBeCloseTo(BS_R);
    expect(r.b.getManoeuvre()).toBe(MANOEUVRE_FLEE);
    expect(fleeDir(r.b).x).toBeLessThan(-0.9); // straight away from it
    const x0 = r.self.x;
    fly(r, 60);
    expect(r.self.x).toBeLessThan(x0); // running
    r.seen.delete('bs'); // out of sight: warps 2 s later
    let warpedAt = -1;
    fly(r, 60 * 5, () => { if (r.b.getWarpOutCount() > 0) { warpedAt = r.tick; return true; } });
    expect(r.b.getWarpOutCount()).toBe(1);
    expect(warpedAt).toBeGreaterThan(0);
  });

  it('a Fight-on roll carries on with its job', () => {
    const r = rig(SCOUT, { forced: MORALE_OUTCOME.FightOn });
    r.b.setEngageOnSight(false);
    r.b.setGuardPost(0, 0, 0);
    fly(r, 30);
    const job = r.b.getActivity();
    enemy(r, 'bs', 0.6 * r.b.getSensorRange(), 0, BS_R);
    fly(r, 120);
    expect(r.rolls.length).toBe(1);
    expect(r.b.getLastMoraleOutcome()).toBe(MORALE_OUTCOME.FightOn);
    expect(r.b.getManoeuvre()).not.toBe(MANOEUVRE_FLEE);
    expect(r.b.getActivity()).toBe(job);
    expect(r.b.getWarpOutCount()).toBe(0);
  });

  it('an unseen battleship triggers nothing', () => {
    const r = rig(SCOUT);
    r.b.setEngageOnSight(false);
    enemy(r, 'bs', 0.6 * r.b.getSensorRange(), 0, BS_R, false);
    fly(r, 300);
    expect(r.rolls.length).toBe(0);
    expect(r.b.getLastMoraleOutcome()).toBe(-1);
    expect(r.b.getManoeuvre()).not.toBe(MANOEUVRE_FLEE);
  });

  it('a lone Aggressive fighter that picks a battleship rolls morale on its first decision', () => {
    const r = rig(FIGHTER, { forced: MORALE_OUTCOME.FightOn });
    enemy(r, 'bs', 1200, 0, BS_R);
    let firstCombatTick = -1;
    fly(r, 120, () => { if (firstCombatTick < 0 && r.b.getTargetId() === 'bs') firstCombatTick = r.tick; });
    expect(firstCombatTick).toBeGreaterThan(0);
    expect(r.rolls.length).toBe(1);
    expect(r.rolls[0]!.enemySize).toBeCloseTo(BS_R);
    expect(r.b.getDecisionCount()).toBeGreaterThan(0);
  });

  it('a Fall-back roll flies to the nearest friendly capital', () => {
    const r = rig(SCOUT, { forced: MORALE_OUTCOME.FallBack });
    r.b.setEngageOnSight(false);
    const S = r.b.getSensorRange();
    r.contacts.push({ id: 'capFar', x: 0, y: 0.9 * S, side: 'players', radius: 1220, capital: true });
    r.contacts.push({ id: 'capNear', x: -0.5 * S, y: 0, side: 'players', radius: 1220, capital: true });
    fly(r, 10);
    enemy(r, 'bs', 0.6 * S, 0, BS_R);
    fly(r, 61);
    expect(r.b.getManoeuvre()).toBe(MANOEUVRE_FALL_BACK);
    fly(r, 60 * 6);
    // At the capital's hull (its centre is inside it), not the far one.
    expect(Math.hypot(r.self.x + 0.5 * S, r.self.y)).toBeLessThan(1220 + 400);
  });

  it('the flee line keeps away from a pursuer that turns FADING; a fresh contact bends it', () => {
    const r = rig(SCOUT);
    r.b.setEngageOnSight(false);
    const S = r.b.getSensorRange();
    fly(r, 10);
    const bs = enemy(r, 'bs', 0.6 * S, 0, BS_R);
    fly(r, 61);
    expect(r.b.getManoeuvre()).toBe(MANOEUVRE_FLEE);
    const d0 = fleeDir(r.b);
    // The battleship fades (last seen where it is); a small fighter shows up
    // on the escape side. Without the memory the line would turn back
    // toward the faded battleship.
    r.seen.delete('bs');
    r.fading.set('bs', { x: bs.x, y: bs.y });
    enemy(r, 'f1', r.self.x - 0.4 * S, r.self.y + 0.05 * S, 20);
    fly(r, 60);
    const d1 = fleeDir(r.b);
    expect(d1.x).toBeLessThan(-0.8);
    // A fresh big contact ahead and to one side bends it (no flip).
    enemy(r, 'cr', r.self.x - 0.5 * S, r.self.y - 0.5 * S, 1978);
    fly(r, 60);
    const d2 = fleeDir(r.b);
    const bend = Math.acos(Math.max(-1, Math.min(1, d2.x * d1.x + d2.y * d1.y)));
    expect(bend).toBeGreaterThan(0.2);
    expect(d2.x * d0.x + d2.y * d0.y).toBeGreaterThan(0); // not flipped back
  });

  it('the watch runs once per beat (view.stats)', () => {
    const r = rig(SCOUT);
    r.b.setEngageOnSight(false);
    fly(r, 600);
    expect(r.stats.threatWatches).toBe(10);
    const off = rig(SCOUT, { sensors: false });
    off.b.setEngageOnSight(false);
    fly(off, 600);
    expect(off.stats.threatWatches).toBe(0);
  });

  it('followers take the leader roll instead of rolling their own', () => {
    const board = new SquadMoraleBoard();
    const lead = rig(SCOUT, { id: 'lead' });
    const fol = rig(SCOUT, { id: 'fol', forced: MORALE_OUTCOME.FightOn });
    for (const q of [lead, fol]) { q.b.setEngageOnSight(false); q.view.squadMorale = board; }
    fol.b.setFlockFollow('lead', ['lead', 'fol']);
    const S = lead.b.getSensorRange();
    for (const q of [lead, fol]) enemy(q, 'bs', 0.6 * S, 0, BS_R);
    let followerFled = false;
    for (let i = 0; i < 180; i++) {
      fly(lead, 1);
      fly(fol, 1);
      if (fol.b.getManoeuvre() === MANOEUVRE_FLEE) followerFled = true;
    }
    expect(lead.rolls.length).toBe(1);
    expect(fol.rolls.length).toBe(0); // never rolled itself
    expect(followerFled).toBe(true);
    expect(fol.b.getLastMoraleOutcome()).toBe(MORALE_OUTCOME.Flee);
    expect(fleeDir(fol.b).x).toBeCloseTo(fleeDir(lead.b).x, 1);
  });

  it('with the sensors switch off, a battleship changes nothing (intents identical)', () => {
    const run = (withBs: boolean, sensors: boolean): string[] => {
      const r = rig(SCOUT, { sensors });
      r.b.setEngageOnSight(false);
      if (withBs) enemy(r, 'bs', 0.6 * r.b.getSensorRange(), 0, BS_R);
      const out: string[] = [];
      for (let i = 0; i < 300; i++, r.tick++) {
        r.view.tick = r.tick;
        const it = r.b.tick(r.self, r.view);
        out.push(JSON.stringify(it));
        stepKinematic(r.self, r.kind, it);
      }
      console.log('DBG', withBs, sensors, r.rolls.length, r.b.getManoeuvre(), r.self.x, r.self.y, r.b.getActivity());
      return out;
    };
    expect(run(true, false)).toEqual(run(false, false));
    expect(run(true, true)).not.toEqual(run(false, true)); // on, it runs
  });
});
