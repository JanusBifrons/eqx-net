/**
 * Sensors S7a (#19): AI pilots see only what their SIDE's picture SEES
 * (`SensorSubsystem.aiSees`, handed to brains as `view.sees`). FADING does not
 * count for the pick (it steers on live poses). The out-of-range "known foe"
 * fallback of the target pick reaches only SEEN contacts. S7d: a FADING target
 * is chased to its last-seen spot (`aiLastKnown`, `view.lastKnown`), never
 * its live pose. Switch off: always seen, no spot, so behaviour is unchanged.
 * Guide: docs/architecture/sensors.md "AI sight".
 */
import { describe, expect, it } from 'vitest';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';
import { SWARM_KIND_DRONE } from '../../shared-types/swarmWireFormat.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { HostileDroneBehaviour } from '../../core/ai/HostileDroneBehaviour.js';
import { stepKinematic } from '../../core/ai/pilotTestKit.js';
import type { AiEntity, AiWorldView } from '../../core/contracts/IAiBehaviour.js';
import { SensorSubsystem, type SensorHost, type SensorShipView } from './SensorSubsystem.js';

const FAR = 9_000_000;

interface Rig { s: SensorSubsystem; f: Float32Array; t: number; calls: number; move(slot: number, x: number): void }

/** Alice's scout (slot 0) and robot drone d1 (slot 1, a fighter). */
function rig(on: boolean, aliceX: number): Rig {
  const f = new Float32Array(slotBase(8));
  const pilots = new Map([['alice', 0]]);
  const alice: SensorShipView = { alive: true, isActive: true, playerId: 'alice', kind: 'scout' };
  const drone = { id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 1, entityId: 101 };
  const r = { f, t: 0, calls: 0 } as Rig;
  const tap = <T>(v: T): T => { r.calls++; return v; };
  const host: SensorHost = {
    playerToSlot: () => tap(pilots),
    getActiveShip: (pid) => (pid === 'alice' ? alice : undefined),
    lingeringSlots: () => tap(new Map<string, number>()),
    ship: () => undefined,
    swarmRegistry: {
      all: () => tap([drone].values()),
      get: (id: string) => (id === 'd1' ? drone : null),
      getByEntityId: (n: number) => (n === 101 ? drone : null),
    } as unknown as SensorHost['swarmRegistry'],
    structureRegistry: { all: () => tap([].values()) } as unknown as SensorHost['structureRegistry'],
    patrolFactionOf: () => 'robots',
    sabF32: () => tap(f),
    isTravelling: () => false,
    now: () => tap(r.t),
  };
  r.move = (slot, x) => { f[slotBase(slot) + SLOT_X_OFF] = x; f[slotBase(slot) + SLOT_Y_OFF] = 0; };
  r.move(0, aliceX);
  r.move(1, 0);
  r.s = new SensorSubsystem(host, on);
  r.s.beat();
  return r;
}

describe('sensors S7a: SensorSubsystem.aiSees', () => {
  it('SEEN only: FADING and GONE are unseen to an AI pilot (a lock may still build through FADING)', () => {
    const r = rig(true, 800);
    expect(r.s.aiSees('d1', 'alice')).toBe(true);
    r.move(0, FAR); r.t = 1_000; r.s.beat(); // out of every detection range: FADING
    expect(r.s.trackableOn('d1', 'alice')).toBe(true);
    expect(r.s.aiSees('d1', 'alice')).toBe(false);
    r.t = 12_000; r.s.beat(); // past FADE_SECONDS: GONE
    expect(r.s.aiSees('d1', 'alice')).toBe(false);
  });

  it('switch off: always seen', () => {
    expect(rig(false, FAR).s.aiSees('d1', 'alice')).toBe(true);
  });

  it("S7d aiLastKnown: the last SEEN beat's spot while FADING; nothing while SEEN, GONE or switched off", () => {
    const out = { x: 0, y: 0 };
    const r = rig(true, 800);
    expect(r.s.aiLastKnown('d1', 'alice', out)).toBe(false); // SEEN: the pick has the live contact
    r.move(0, 900); r.t = 1_000; r.s.beat();
    r.move(0, FAR); r.t = 2_000; r.s.beat(); // FADING
    expect(r.s.aiLastKnown('d1', 'alice', out)).toBe(true);
    expect(out.x).toBeCloseTo(900); // the last SEEN beat, not the live FAR
    r.t = 14_000; r.s.beat(); // GONE
    expect(r.s.aiLastKnown('d1', 'alice', out)).toBe(false);
    const off = rig(false, 800);
    off.move(0, FAR); off.t = 1_000; off.s.beat();
    expect(off.s.aiLastKnown('d1', 'alice', out)).toBe(false);
  });

  it('steady state: one clock read per lookup, no registry walk, the reused read object', () => {
    const r = rig(true, 800);
    const before = r.calls;
    for (let i = 0; i < 1000; i++) r.s.aiSees('d1', 'alice');
    expect(r.calls - before).toBe(1000); // only `now()`: no list walked, no SAB read
    const a = r.s.picture.stateOf('robots', 'alice', 0);
    expect(r.s.picture.stateOf('robots', 'alice', 0)).toBe(a); // scratch reused, nothing allocated
  });
});

describe('sensors S7a: an AI pilot only chases what its side sees', () => {
  const KIND = getShipKind('fighter');
  const self: AiEntity = { id: 'd1', x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
  function view(r: Rig, x: number, on: boolean): AiWorldView & { tick: number } {
    return {
      players: [{ id: 'alice', x, y: 0, vx: 0, vy: 0, angle: 0, health: 100, maxHealth: 100, kindId: 'scout' }],
      tick: 0, dtSec: 1 / 60,
      sees: on ? (o: string, t: string) => r.s.aiSees(o, t) : undefined,
      lastKnown: on ? (o: string, t: string, out: { x: number; y: number }) => r.s.aiLastKnown(o, t, out) : undefined,
    } as unknown as AiWorldView & { tick: number };
  }
  function run(b: HostileDroneBehaviour, v: AiWorldView & { tick: number }, from: number): void {
    for (let t = from; t < from + 5; t++) { v.tick = t; self.x = 0; self.y = 0; b.tick(self, v); }
  }

  it('a known foe far away is ignored until the side sees it; once it fades, the pilot flies to the last-seen spot', () => {
    const r = rig(true, FAR);
    const b = new HostileDroneBehaviour(KIND);
    b.markHostile('alice', 100);
    const v = view(r, FAR, true);
    run(b, v, 100);
    expect(b.getTargetId()).toBeNull(); // the old uncapped fallback would chase it

    r.move(0, 800); r.t = 1_000; r.s.beat(); // inside the drone's eye: SEEN
    (v.players[0] as { x: number }).x = 800;
    run(b, v, 110);
    expect(b.getTargetId()).toBe('alice');

    r.move(0, -FAR); r.t = 2_000; r.s.beat(); // gone off every radar: FADING
    (v.players[0] as { x: number }).x = -FAR;
    run(b, v, 120);
    expect(b.getPursuitId()).toBe('alice'); // picks stay SEEN-only: a chase, not a fight
    expect(b.getActivity()).toBe('chasing');
    // It heads for the last-seen spot (+x, 800), not the live pose (-x).
    const body = { ...self };
    for (let t = 130; t < 130 + 60 * 8; t++) { v.tick = t; stepKinematic(body, KIND, b.tick(body, v)); }
    expect(body.x).toBeGreaterThan(400);
  });

  it('switch off (no view.sees): the known foe is chased from across the sector, as before', () => {
    const r = rig(false, FAR);
    const b = new HostileDroneBehaviour(KIND);
    b.markHostile('alice', 100);
    run(b, view(r, FAR, false), 100);
    expect(b.getTargetId()).toBe('alice');
  });
});
