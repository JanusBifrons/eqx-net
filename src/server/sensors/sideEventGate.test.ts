/**
 * Sensors B2.6: structure combat events per side (`SideEventGate`), counted
 * per recipient: a turret's beams, hits on a structure and its death reach
 * only the sides that see it (B1d: a death reaches a side that remembers it
 * only once its memory learns of the death, shooter blanked); a hit
 * on your own ship or building always reaches you; switch off sends every
 * event exactly as before. Non-capital kind (a Turret): S9 shows capitals.
 * Guide: docs/architecture/sensors.md "B2.6 hidden turret events".
 */
import { describe, expect, it } from 'vitest';
import type { Client } from 'colyseus';
import { FADE_SECONDS } from '../../shared-types/sensors/spotting.js';
import type { DamageEvent, DestroyEvent, LaserFiredEvent } from '../../shared-types/messages.js';
import { EYE, FAR, structureWorld, type StructureWorld } from './__fixtures__/structureWorld.js';
import { SideEventGate, swarmWireEntityId } from './sideEventGate.js';

const TURRET = 'turret';
const near = (w: StructureWorld): void => w.moveMe(FAR - EYE / 2);
const far = (w: StructureWorld): void => w.moveMe(0);

interface Rig {
  w: StructureWorld;
  gate: SideEventGate;
  /** Deliveries per session, by event type. */
  got: Map<string, number>;
  calls: Array<{ type: string; msg: unknown; options: unknown }>;
  /** Per-client sends (B1b blanked hits, B1d held deaths), with the shooter at send time. */
  sends: Array<{ to: string; type: string; shooterId?: string }>;
}

/** Sessions: 'me' (my side), 'foe' (the turret's own side), 'other' (a third side). */
function rig(enabled = true): Rig {
  const w = structureWorld(enabled);
  w.addStructure('t1', 1, FAR, 0, 0, 'enemy', TURRET); // entity 101
  w.addStructure('mine', 2, 0, 900, 0, 'me', TURRET); // entity 102, my own
  const players = new Map([['me', 'me'], ['foe', 'enemy'], ['other', 'third']]);
  const got = new Map<string, number>();
  // B1b: a hit whose shooter is hidden goes to that client alone (`send`), shooter blanked.
  const sends: Rig['sends'] = [];
  const clients = ['me', 'foe', 'other'].map((sessionId) => ({ sessionId, send: (type: string, msg: { shooterId?: string }) => {
    got.set(`${sessionId}:${type}`, (got.get(`${sessionId}:${type}`) ?? 0) + 1);
    sends.push({ to: sessionId, type, shooterId: msg.shooterId });
  } })) as unknown as Client[];
  const calls: Rig['calls'] = [];
  const gate = new SideEventGate({
    enabled: () => w.s.enabled,
    viewFor: (pid) => w.s.structureViewFor(pid),
    clients: () => clients,
    playerOf: (sid) => players.get(sid),
    swarm: () => w.host.swarmRegistry as never,
    broadcast: (type, msg, options) => {
      calls.push({ type, msg, options });
      const ex = options?.except ?? [];
      for (const c of clients) if (!ex.includes(c)) got.set(`${c.sessionId}:${type}`, (got.get(`${c.sessionId}:${type}`) ?? 0) + 1);
    },
  });
  w.s.deathLearned = (side, eid) => gate.deathLearned(side, eid); // B1d: as the room wires it
  return { w, gate, got, calls, sends };
}

const beam = (shooterId: string, targetId = 'me'): LaserFiredEvent =>
  ({ type: 'laser_fired', shooterId, fromX: 0, fromY: 0, toX: 1, toY: 1, hit: true, targetId });
const hit = (targetId: string, shooterId = 't1'): DamageEvent =>
  ({ type: 'damage', targetId, damage: 5, newHealth: 50, shooterId, newShield: 0, shieldMax: 0, hullMax: 100, hitLayer: 'hull' });
const death = (targetId: string): DestroyEvent => ({ type: 'destroy', targetId, shooterId: 'x' });

/** One of each structure event from / on the enemy turret. */
function volley(r: Rig): void {
  r.gate.laserFired(beam('t1'));
  r.gate.damage(hit('swarm-101'));
}

const n = (r: Rig, key: string): number => r.got.get(key) ?? 0;

describe('sensors B2.6: structure events per side', () => {
  it('never seen: the turret\'s beams and hits on it reach only its own side', () => {
    const r = rig();
    r.w.beat();
    volley(r);
    expect(n(r, 'me:laser_fired')).toBe(0);
    expect(n(r, 'me:damage')).toBe(0);
    expect(n(r, 'other:laser_fired')).toBe(0);
    expect(n(r, 'foe:laser_fired')).toBe(1);
    expect(n(r, 'foe:damage')).toBe(1);
    r.gate.destroy(death('swarm-101'));
    expect(n(r, 'me:destroy')).toBe(0); // never seen, not remembered: no death either
    expect(n(r, 'foe:destroy')).toBe(1);
    expect(r.gate.stats).toEqual({ filtered: 3, withheld: 6, blanked: 0 });
  });

  it('seen: every event reaches the side', () => {
    const r = rig();
    near(r.w);
    r.w.beat();
    volley(r);
    r.gate.destroy(death('swarm-101'));
    expect([n(r, 'me:laser_fired'), n(r, 'me:damage'), n(r, 'me:destroy')]).toEqual([1, 1, 1]);
    expect(n(r, 'other:destroy')).toBe(0);
  });

  it('remembered but hidden: no beams or hits; its death only once the side learns of it (B1d)', () => {
    const r = rig();
    near(r.w);
    r.w.beat();
    far(r.w);
    for (let k = 0; k < FADE_SECONDS + 3; k++) r.w.beat();
    expect(r.w.s.rememberedCount('me')).toBe(1);
    expect(r.w.s.structureViewFor('me')!.hides(101, 't1')).toBe(true);
    volley(r);
    r.gate.destroy(death('swarm-101'));
    r.w.structures.delete('t1'); // the room removes the dead structure
    expect(n(r, 'me:laser_fired')).toBe(0);
    expect(n(r, 'me:damage')).toBe(0);
    expect(n(r, 'me:destroy')).toBe(0); // its picture has not learned of the death
    expect(n(r, 'foe:destroy')).toBe(1);
    for (let k = 0; k < 3; k++) r.w.beat(); // still out of sight: still remembered, nothing sent
    expect([n(r, 'me:destroy'), r.w.s.rememberedCount('me')]).toEqual([0, 1]);
    near(r.w); // my eye covers the remembered spot: the memory learns, the death is sent
    r.w.beat();
    expect([n(r, 'me:destroy'), r.w.s.rememberedCount('me')]).toEqual([1, 0]);
    expect(r.sends.filter((x) => x.type === 'destroy')).toEqual([{ to: 'me', type: 'destroy', shooterId: '' }]);
    r.w.beat();
    expect(n(r, 'me:destroy')).toBe(1); // once
    expect(n(r, 'other:destroy')).toBe(0); // the third side never saw it
    expect(r.gate.deaths).toEqual({ held: 1, delivered: 1 });
  });

  it('a death seen live is not sent again when the memory forgets it (B1d)', () => {
    const r = rig();
    near(r.w);
    r.w.beat();
    r.gate.destroy(death('swarm-101'));
    r.w.structures.delete('t1');
    r.w.beat();
    expect([n(r, 'me:destroy'), r.w.s.rememberedCount('me')]).toEqual([1, 0]);
    expect(r.gate.deaths).toEqual({ held: 0, delivered: 0 });
  });

  it('a hidden turret hitting my ship or my building: the hit still reaches me (the beam does not)', () => {
    const r = rig();
    r.w.beat();
    r.gate.laserFired(beam('t1', 'me'));
    r.gate.damage(hit('me')); // my ship: never a structure
    r.gate.damage(hit('swarm-102')); // my own building
    expect(n(r, 'me:laser_fired')).toBe(0);
    expect(n(r, 'me:damage')).toBe(2);
    expect(r.gate.stats.blanked).toBe(3); // B1b: the hidden turret's id blanked: me twice, the third side once (the unclassified ship hit)
  });

  it('events with no structure (ships, drones, unknown ids) are plain broadcasts', () => {
    const r = rig();
    r.w.beat();
    r.gate.laserFired(beam('pilot-1'));
    r.gate.damage(hit('swarm-999', 'pilot-1')); // B1b: a hidden shooter would be blanked
    r.gate.destroy(death('pilot-2'));
    expect(r.gate.stats.filtered).toBe(0);
    expect(r.calls.every((c) => c.options === undefined)).toBe(true);
  });

  it('switch off: every event goes out as before (same call, no except list)', () => {
    const r = rig(false);
    r.w.beat();
    volley(r);
    r.gate.destroy(death('swarm-101'));
    expect(r.gate.stats.filtered).toBe(0);
    expect(r.calls.map((c) => [c.type, c.options])).toEqual([['laser_fired', undefined], ['damage', undefined], ['destroy', undefined]]);
    expect(n(r, 'me:laser_fired') + n(r, 'me:damage') + n(r, 'me:destroy')).toBe(3);
  });

  it('per-tick bolts and the shell hub read the same verdict (hidesShooter / hidesFor)', () => {
    const r = rig();
    r.w.beat();
    const v = r.w.s.structureViewFor('me')!;
    expect(v.hidesShooter('t1')).toBe(true);
    expect(v.hidesShooter('mine')).toBe(false);
    expect(v.hidesShooter('pilot-1')).toBe(false);
    expect(r.gate.hidesFor(r.gate.structureEntityOf('t1'), 'me')).toBe(true);
    expect(r.gate.hidesFor(r.gate.structureEntityOf('t1'), 'enemy')).toBe(false);
    near(r.w);
    r.w.beat();
    expect(r.w.s.structureViewFor('me')!.hidesShooter('t1')).toBe(false);
    expect(rig(false).gate.structureEntityOf('t1')).toBe(-1); // switch off: never a structure
  });

  it('parses swarm wire ids by hand', () => {
    expect(swarmWireEntityId('swarm-101')).toBe(101);
    expect(swarmWireEntityId('swarm-')).toBe(-1);
    expect(swarmWireEntityId('swarm-1x')).toBe(-1);
    expect(swarmWireEntityId('pstruct-1')).toBe(-1);
  });
});
