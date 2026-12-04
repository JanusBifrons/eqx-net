/**
 * Shots from the dark D (docs/architecture/sensors.md "Shots from the dark —
 * slice D"): a `laser_fired` whose shooter is GONE for a side reaches that
 * side clipped to its sight (eyes + `SHOT_SIGHT_MARGIN_U`): from the entry
 * point (never the muzzle), the shooter masked as `?<slot>`, one anonymous
 * slot per shooter per side. Out of sight: not sent. Switch off: as before.
 * Parity (#15): the server clip and the client clip agree.
 */
import { describe, expect, it } from 'vitest';
import type { Client } from 'colyseus';
import type { LaserFiredEvent } from '../../shared-types/messages.js';
import { HIDDEN_SHOOTER, SHOT_SIGHT_MARGIN_U } from '../../shared-types/sensors/shotSight.js';
import { shipSenses } from '../../core/sensors/kindSenses.js';
import { EyeCircles } from '../../core/sensors/placementSight.js';
import { newSightSpan } from '../../core/sensors/sightSpan.js';
import { SHIP_EYE, SHIP_FAR, shipWorld } from './__fixtures__/shipWorld.js';
import { SideEventGate } from './sideEventGate.js';

interface Sent { type: string; msg: LaserFiredEvent }

/** One client per side ('me' at x = 0, 'foe' far and GONE, 'third' far the other way). */
function rig(enabled = true) {
  const w = shipWorld(enabled);
  const got = new Map<string, Sent[]>();
  const push = (sid: string, type: string, msg: unknown): void => {
    const l = got.get(sid) ?? []; l.push({ type, msg: structuredClone(msg) as LaserFiredEvent }); got.set(sid, l);
  };
  const clients = ['me', 'foe', 'third'].map((sessionId) => ({ sessionId, send: (t: string, m: unknown) => push(sessionId, t, m) })) as unknown as Client[];
  const plain: unknown[] = [];
  const gate = new SideEventGate({
    enabled: () => w.s.enabled,
    viewFor: (pid) => w.s.structureViewFor(pid),
    clients: () => clients,
    playerOf: (sid) => sid,
    swarm: () => w.host.swarmRegistry as never,
    hullOf: (id) => w.hullOf(id),
    eyeCovers: (side, x, y, r) => w.s.picture.sideEyeCovers(side, x, y, r),
    broadcast: (type, msg, options) => {
      plain.push([type, msg, options]);
      const ex = (options?.except ?? []) as Client[];
      for (const c of clients) if (!ex.includes(c)) push(c.sessionId, type, msg);
    },
  });
  w.beat();
  return { w, gate, got, plain };
}

/** The foe's beam from its muzzle (SHIP_FAR - 20, 0) to (toX, 0). */
const beam = (toX: number, shooterId = 'foe', mountId = 'forward'): LaserFiredEvent =>
  ({ type: 'laser_fired', shooterId, mountId, fromX: SHIP_FAR - 20, fromY: 0, toX, toY: 0, hit: true, targetId: 'me' });

describe('shots from the dark D: a GONE shooter beam is clipped per side', () => {
  it('from the sight entry point, never the muzzle; shooter masked; the foe side gets it whole', () => {
    const r = rig();
    const msg = beam(0);
    r.gate.laserFired(msg);
    const mine = r.got.get('me')!;
    expect(mine).toHaveLength(1);
    const m = mine[0]!.msg;
    expect(m.shooterId.startsWith(HIDDEN_SHOOTER)).toBe(true);
    expect(m.shooterId).not.toContain('foe');
    expect(m.fromX).not.toBe(msg.fromX);
    expect(m.fromX).toBeLessThanOrEqual(SHIP_EYE + SHOT_SIGHT_MARGIN_U + 0.01); // float rounding of the long beam
    expect(m.fromX).toBeGreaterThan(SHIP_EYE);
    expect([m.toX, m.toY, m.hit, m.targetId, m.mountId]).toEqual([0, 0, true, 'me', 'forward']); // ends in sight: the hit stands
    expect(r.got.get('foe')!.map((s) => s.msg)).toEqual([msg]); // its own side: untouched
    expect(r.got.get('third')).toBeUndefined(); // nowhere near the third side
    expect(msg.shooterId).toBe('foe'); // the event itself is not mutated
    expect(r.gate.stats.clipped).toBe(1);
  });

  it('a beam that leaves my sight before its end is a miss with no target', () => {
    const r = rig();
    r.gate.laserFired(beam(-SHIP_FAR / 2));
    const m = r.got.get('me')![0]!.msg;
    expect(m.toX).toBeCloseTo(-(m.fromX), 0); // symmetric about my eye
    expect(m.hit).toBe(false);
    expect(m.targetId).toBeUndefined();
  });

  it('two hidden shooters get distinct slots; one shooter keeps its slot', () => {
    const r = rig();
    r.w.place('hull-foe', SHIP_FAR, 0); // the foe's parked hull: also GONE to me
    r.w.beat();
    r.gate.laserFired(beam(0, 'foe'));
    r.gate.laserFired(beam(0, 'hull-foe'));
    r.gate.laserFired(beam(0, 'foe'));
    const ids = r.got.get('me')!.map((s) => s.msg.shooterId);
    expect(ids).toHaveLength(3);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[2]).toBe(ids[0]);
  });

  it('a beam wholly out of sight is not sent', () => {
    const r = rig();
    r.gate.laserFired(beam(SHIP_FAR / 2));
    expect(r.got.get('me')).toBeUndefined();
    expect(r.got.get('foe')).toHaveLength(1);
    expect(r.gate.stats.clipped).toBe(0);
  });

  it('a seen shooter beam goes whole, unmasked', () => {
    const r = rig();
    r.w.place('foe', SHIP_EYE / 2);
    r.w.beat();
    const msg = { ...beam(0), fromX: SHIP_EYE / 2 - 20 };
    r.gate.laserFired(msg);
    expect(r.got.get('me')!.map((s) => s.msg)).toEqual([msg]);
  });

  it('switch off: one plain broadcast of the same event, byte-identical', () => {
    const r = rig(false);
    const msg = beam(0);
    const before = JSON.stringify(msg);
    r.gate.laserFired(msg);
    expect(r.plain).toEqual([['laser_fired', msg, undefined]]);
    expect(JSON.stringify(r.got.get('me')![0]!.msg)).toBe(before);
    expect(r.gate.stats).toEqual({ filtered: 0, withheld: 0, blanked: 0, clipped: 0 });
  });
});

describe('shots from the dark D: server clip and client clip agree (#15)', () => {
  it('the same eyes and segment give the same span', () => {
    const r = rig();
    // My side's eyes in the ship world: 'me' (0, 0), 'hull-me' (0, 300) scouts, 'd-mine' (0, -300) fighter.
    const eyes = new EyeCircles();
    eyes.add(0, 0, shipSenses('scout').eye + SHOT_SIGHT_MARGIN_U);
    eyes.add(0, 300, shipSenses('scout').eye + SHOT_SIGHT_MARGIN_U);
    eyes.add(0, -300, shipSenses('fighter').eye + SHOT_SIGHT_MARGIN_U);
    const a = newSightSpan(), b = newSightSpan();
    const segs: Array<[number, number, number, number]> = [
      [SHIP_FAR, 0, 0, 0], [SHIP_FAR, 1000, -SHIP_FAR, -1000], [SHIP_FAR, 0, SHIP_FAR / 2, 0], [-50, -50, 50, 50], [3 * SHIP_EYE, 3 * SHIP_EYE, 0, 0],
    ];
    for (const [x0, y0, x1, y1] of segs) {
      const server = r.w.s.picture.sideEyeClip('me', x0, y0, x1, y1, SHOT_SIGHT_MARGIN_U, a);
      const client = eyes.clipSegment(x0, y0, x1, y1, b);
      expect(server).toBe(client);
      if (server) expect([a.fromX, a.fromY, a.toX, a.toY]).toEqual([b.fromX, b.fromY, b.toX, b.toY]);
    }
  });
});
