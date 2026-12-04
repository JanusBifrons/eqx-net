/**
 * Sensors B1: ship combat events per side (`SideEventGate`), counted per
 * recipient: a hidden ship's beams, missiles and its hits / death reach only
 * the sides that may see it; a hit ON your own ship always reaches you (the
 * hit, not the shooter); switch off sends every event exactly as before.
 * Guide: docs/architecture/sensors.md "B1 ships per side".
 */
import { describe, expect, it } from 'vitest';
import type { Client } from 'colyseus';
import type { DamageEvent, DestroyEvent, LaserFiredEvent, MissileDetonatedEvent, MissileFiredEvent } from '../../shared-types/messages.js';
import { SHIP_EYE, SHIP_FAR, shipWorld, type ShipWorld } from './__fixtures__/shipWorld.js';
import { SideEventGate } from './sideEventGate.js';

interface Rig { w: ShipWorld; gate: SideEventGate; got: Map<string, number>; calls: Array<{ type: string; options: unknown }> }

/** Sessions: one client per side. */
function rig(enabled = true): Rig {
  const w = shipWorld(enabled);
  const got = new Map<string, number>();
  // B1b: a hit whose shooter is hidden goes to that client alone (`send`), shooter blanked.
  const clients = ['me', 'foe', 'third'].map((sessionId) => ({ sessionId, send: (type: string) => got.set(`${sessionId}:${type}`, (got.get(`${sessionId}:${type}`) ?? 0) + 1) })) as unknown as Client[];
  const calls: Rig['calls'] = [];
  const gate = new SideEventGate({
    enabled: () => w.s.enabled,
    viewFor: (pid) => w.s.structureViewFor(pid),
    clients: () => clients,
    playerOf: (sid) => sid,
    swarm: () => w.host.swarmRegistry as never,
    hullOf: (id) => w.hullOf(id),
    broadcast: (type, _msg, options) => {
      calls.push({ type, options });
      const ex = options?.except ?? [];
      for (const c of clients) if (!ex.includes(c)) got.set(`${c.sessionId}:${type}`, (got.get(`${c.sessionId}:${type}`) ?? 0) + 1);
    },
  });
  return { w, gate, got, calls };
}

/** At the foe, out of my sight (shots from the dark D sends a hidden
 *  shooter's beam only where it is in sight: sideEventGateBeams.test.ts). */
const beam = (shooterId: string, targetId = 'me'): LaserFiredEvent =>
  ({ type: 'laser_fired', shooterId, fromX: SHIP_FAR, fromY: 0, toX: SHIP_FAR + 1, toY: 1, hit: true, targetId });
const hit = (targetId: string, shooterId: string): DamageEvent =>
  ({ type: 'damage', targetId, damage: 5, newHealth: 50, shooterId, newShield: 0, shieldMax: 0, hullMax: 100, hitLayer: 'hull' });
const death = (targetId: string): DestroyEvent => ({ type: 'destroy', targetId, shooterId: 'me' });
const fired = (ownerId: string): MissileFiredEvent => ({ type: 'missile_fired', missileId: 1, ownerId, x: 0, y: 0, angle: 0, weaponId: 'missile' } as MissileFiredEvent);
const boom: MissileDetonatedEvent = { type: 'missile_detonated', missileId: 1, x: 0, y: 0, splashRadius: 10, weaponId: 'missile' } as MissileDetonatedEvent;
const n = (r: Rig, key: string): number => r.got.get(key) ?? 0;

/** One of each ship event from / on the foe's ships. */
function volley(r: Rig): void {
  const dFoe = `swarm-${r.w.drones.get('d-foe')!.entityId}`;
  r.gate.laserFired(beam('foe'));          // pilot beam
  r.gate.laserFired(beam(dFoe));           // AI beam (wire id)
  r.gate.route('laser_fired', beam('hull-foe')); // wingman beam via the resolvers' broadcast dep
  r.gate.damage(hit(dFoe, 'me'));          // my hit on the hidden drone
  r.gate.missileFired(fired('foe'));
  r.gate.missileDetonated(boom, 'foe');
  r.gate.route('shield', { type: 'shield', targetId: 'foe' });
}

describe('sensors B1: ship events per side', () => {
  it('never seen: the foe\'s beams, missiles and hits on its ships reach only its own side', () => {
    const r = rig();
    r.w.beat();
    volley(r);
    expect(n(r, 'foe:laser_fired')).toBe(3);
    expect(n(r, 'me:laser_fired')).toBe(0);
    expect(n(r, 'third:laser_fired')).toBe(0);
    expect(n(r, 'me:damage')).toBe(0);
    expect(n(r, 'me:missile_fired') + n(r, 'me:missile_detonated') + n(r, 'me:shield')).toBe(0);
    expect(n(r, 'foe:missile_fired') + n(r, 'foe:missile_detonated') + n(r, 'foe:shield')).toBe(3);
  });

  it('a hit on MY ship from a hidden shooter always reaches me (the hit, not the beam)', () => {
    const r = rig();
    r.w.beat();
    r.gate.damage(hit('me', 'foe'));
    r.gate.damage(hit('hull-me', 'foe'));
    r.gate.laserFired(beam('foe', 'me'));
    expect(n(r, 'me:damage')).toBe(2);
    expect(n(r, 'me:laser_fired')).toBe(0);
    expect(n(r, 'third:damage')).toBe(0); // the third side sees none of it
  });

  it('seen: everything reaches me; GONE again: withheld; a hidden ship\'s death is withheld, a seen one\'s sent', () => {
    const r = rig();
    r.w.place('foe', SHIP_EYE / 2); r.w.place('d-foe', SHIP_EYE / 2, 100); r.w.place('hull-foe', SHIP_EYE / 2, -100);
    r.w.beat();
    volley(r);
    expect(n(r, 'me:laser_fired')).toBe(3);
    expect(n(r, 'me:damage') + n(r, 'me:missile_fired') + n(r, 'me:missile_detonated') + n(r, 'me:shield')).toBe(4);
    r.gate.destroy(death(`swarm-${r.w.drones.get('d-foe')!.entityId}`));
    expect(n(r, 'me:destroy')).toBe(1);
    expect(n(r, 'third:destroy')).toBe(0);
    r.w.place('foe', 1e9); r.w.place('d-foe', 1e9); r.w.place('hull-foe', 1e9);
    for (let k = 0; k < 15; k++) r.w.beat();
    r.got.clear();
    volley(r);
    r.gate.destroy(death('foe'));
    expect(n(r, 'me:laser_fired') + n(r, 'me:damage') + n(r, 'me:destroy')).toBe(0);
    expect(n(r, 'foe:destroy')).toBe(1);
  });

  it('beams of an unseen enemy capital are withheld (S9: capitals fog too); non-ship events go out plain', () => {
    const r = rig();
    r.w.beat();
    r.gate.laserFired(beam(`swarm-${r.w.drones.get('d-cap')!.entityId}`));
    r.gate.route('bot_aggro', { type: 'bot_aggro' });
    expect(n(r, 'me:laser_fired')).toBe(0);
    expect(n(r, 'foe:laser_fired')).toBe(1);
    expect(n(r, 'third:bot_aggro')).toBe(1);
    expect(r.calls.at(-1)!.options).toBeUndefined();
  });

  it('switch off: every event is the plain broadcast (no except list), nothing filtered', () => {
    const r = rig(false);
    r.w.beat();
    volley(r);
    r.gate.destroy(death('foe'));
    expect(r.calls.every((c) => c.options === undefined)).toBe(true);
    expect(r.gate.stats.filtered).toBe(0);
    expect(n(r, 'me:laser_fired')).toBe(3);
  });
});
