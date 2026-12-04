/**
 * Sensors B1b: the leftover ship and point events per side (`SideEventGate`),
 * counted per recipient, plus the per-side `structureTargets` tractor cut,
 * the blanked shooter of a hit, and the on-the-spot verdict of a ship that
 * arrived between beats. Switch off: every call is the plain broadcast.
 * Non-capital structures only (S9 shows a broadcasting Capital to everyone).
 * Guide: docs/architecture/sensors.md "B1b leftover events".
 */
import { describe, expect, it } from 'vitest';
import type { Client } from 'colyseus';
import type { DamageEvent, DestroyEvent } from '../../shared-types/messages.js';
import type { GridPulseEvent } from '../../shared-types/messages/gridMessages.js';
import { BEAM_LINK_TRACTOR, type BeamLinks } from '../../shared-types/beamLinksWire.js';
import { SHIP_EYE, SHIP_FAR, shipWorld, type ShipWorld } from './__fixtures__/shipWorld.js';
import { SideEventGate } from './sideEventGate.js';

interface Sent { type: string; msg: unknown; options: unknown }
interface Rig {
  w: ShipWorld;
  gate: SideEventGate;
  /** Deliveries per `session:type`. */
  got: Map<string, number>;
  /** Broadcast calls, and per-client sends (with the shooter id at send time). */
  calls: Sent[];
  sends: Array<{ to: string; type: string; shooterId?: string; flashed?: unknown }>;
  clients: Client[];
}

const SESSIONS = ['me', 'foe', 'third', 'p-new'];

function rig(enabled = true): Rig {
  const w = shipWorld(enabled);
  const got = new Map<string, number>();
  const calls: Sent[] = [];
  const sends: Rig['sends'] = [];
  const bump = (k: string): void => { got.set(k, (got.get(k) ?? 0) + 1); };
  const clients = SESSIONS.map((sessionId) => ({
    sessionId,
    send: (type: string, msg: { shooterId?: string; flashed?: unknown[] }) => {
      bump(`${sessionId}:${type}`);
      sends.push({ to: sessionId, type, shooterId: msg.shooterId, flashed: msg.flashed ? msg.flashed.slice() : undefined });
    },
  })) as unknown as Client[];
  const gate = new SideEventGate({
    enabled: () => w.s.enabled,
    viewFor: (pid) => w.s.structureViewFor(pid),
    clients: () => clients,
    playerOf: (sid) => sid,
    swarm: () => w.host.swarmRegistry as never,
    hullOf: (id) => w.hullOf(id),
    eyeCovers: (side, x, y, r) => w.s.picture.sideEyeCovers(side, x, y, r),
    pointSubjectSeen: (side, id) => w.s.pointSubjectSeen(side, id), // B1d
    broadcast: (type, msg, options) => {
      calls.push({ type, msg, options });
      const ex = options?.except;
      for (const c of clients) {
        if (ex !== undefined && (ex === c || (Array.isArray(ex) && ex.includes(c)))) continue;
        bump(`${c.sessionId}:${type}`);
      }
    },
  });
  return { w, gate, got, calls, sends, clients };
}

const hit = (targetId: string, shooterId: string): DamageEvent =>
  ({ type: 'damage', targetId, damage: 5, newHealth: 50, shooterId, newShield: 0, shieldMax: 0, hullMax: 100, hitLayer: 'hull' });
const n = (r: Rig, key: string): number => r.got.get(key) ?? 0;
const IN_MY_EYE = SHIP_EYE / 2;
const swarmId = (r: Rig, id: string): string => `swarm-${r.w.drones.get(id)!.entityId}`;

describe('sensors B1b: warp_in / warp_out', () => {
  it('a drone warping in INSIDE my eye between beats: the event and its swarm verdict reach me at once', () => {
    const r = rig();
    r.w.beat();
    r.w.addDrone('d-new', 'fighter', 'foe', 9);
    r.w.place('d-new', IN_MY_EYE);
    r.gate.route('warp_in', { type: 'warp_in', playerId: 'd-new', x: IN_MY_EYE, y: 0 });
    expect(n(r, 'me:warp_in')).toBe(1);
    expect(n(r, 'foe:warp_in')).toBe(1);
    expect(n(r, 'third:warp_in')).toBe(0);
    const v = r.w.s.structureViewFor('me')!;
    const before = v.stats.eyeTests;
    expect(v.hides(209, 'd-new')).toBe(false); // on the spot, not next beat
    expect(v.stats.eyeTests).toBe(before + 1);
    expect(r.w.s.structureViewFor('third')!.hides(209, 'd-new')).toBe(true);
  });

  it('a drone warping in far from every eye of mine: withheld, and hidden until a beat sees it', () => {
    const r = rig();
    r.w.beat();
    r.w.addDrone('d-new', 'fighter', 'foe', 9);
    r.w.place('d-new', SHIP_FAR);
    r.gate.route('warp_in', { type: 'warp_in', playerId: 'd-new', x: SHIP_FAR, y: 0 });
    expect(n(r, 'me:warp_in')).toBe(0);
    expect(n(r, 'foe:warp_in')).toBe(1);
    expect(r.w.s.structureViewFor('me')!.hides(209, 'd-new')).toBe(true);
  });

  it('a pilot arriving between beats: its own client always gets its warp_in; a hull in my eye is shown at once', () => {
    const r = rig();
    r.w.beat();
    r.gate.route('warp_in', { type: 'warp_in', playerId: 'p-new', x: SHIP_FAR, y: 0, arrivalTick: 9 }); // no hull yet
    expect(n(r, 'p-new:warp_in')).toBe(1);
    expect(n(r, 'me:warp_in')).toBe(0);
    r.w.addPilot('p-new', 10);
    r.w.place('p-new', IN_MY_EYE);
    expect(r.w.s.structureViewFor('me')!.hidesHull('p-new', 'p-new')).toBe(false);
    r.w.place('p-new', SHIP_FAR);
    expect(r.w.s.structureViewFor('me')!.hidesHull('p-new', 'p-new')).toBe(true);
  });

  it('warp_out of a hidden ship is withheld; the transit leaver stays excluded', () => {
    const r = rig();
    r.w.beat();
    r.gate.route('warp_out', { type: 'warp_out', playerId: 'foe', x: SHIP_FAR, y: 0 });
    expect([n(r, 'me:warp_out'), n(r, 'foe:warp_out'), n(r, 'third:warp_out')]).toEqual([0, 1, 0]);
    r.got.clear();
    // The leaver (here 'me', seen by nobody else) is passed as `except`.
    const meClient = r.clients[0]!;
    r.gate.route('warp_out', { type: 'warp_out', playerId: 'me', x: 0, y: 0 }, { except: meClient });
    expect(n(r, 'me:warp_out')).toBe(0);
    expect(n(r, 'foe:warp_out')).toBe(0);
  });
});

describe('sensors B1b: collision, bot_aggro, ship_level_up', () => {
  it('a collision involving my ship always reaches me; one between two hidden ships does not', () => {
    const r = rig();
    r.w.beat();
    r.gate.route('collision_resolved', { type: 'collision_resolved', aId: 'me', bId: 'foe' });
    expect([n(r, 'me:collision_resolved'), n(r, 'foe:collision_resolved'), n(r, 'third:collision_resolved')]).toEqual([1, 1, 0]);
    r.gate.route('collision_resolved', { type: 'collision_resolved', aId: 'foe', bId: swarmId(r, 'd-foe') });
    expect(n(r, 'me:collision_resolved')).toBe(1);
    expect(n(r, 'foe:collision_resolved')).toBe(2);
  });

  it('bot_aggro naming me reaches me from a hidden bot; nobody else who cannot see it', () => {
    const r = rig();
    r.w.beat();
    r.gate.route('bot_aggro', { type: 'bot_aggro', botEntityId: swarmId(r, 'd-foe'), targetPlayerId: 'me', tick: 1 });
    expect([n(r, 'me:bot_aggro'), n(r, 'foe:bot_aggro'), n(r, 'third:bot_aggro')]).toEqual([1, 1, 0]);
  });

  it('ship_level_up of a hidden hull is withheld; of my own hull sent', () => {
    const r = rig();
    r.w.beat();
    r.gate.route('ship_level_up', { type: 'ship_level_up', shipInstanceId: 'hull-foe', newLevel: 2 });
    r.gate.route('ship_level_up', { type: 'ship_level_up', shipInstanceId: 'hull-me', newLevel: 2 });
    expect(n(r, 'me:ship_level_up')).toBe(1);
    expect(n(r, 'foe:ship_level_up')).toBe(1);
    expect(n(r, 'third:ship_level_up')).toBe(0);
  });
});

describe('sensors B1b: point events (blast, wall hit, mine)', () => {
  it('shell_blast: by the shooter or the blast point', () => {
    const r = rig();
    r.w.beat();
    r.gate.pointEvent('shell_blast', { type: 'shell_blast' }, SHIP_FAR, 0, 50, 'foe');
    expect([n(r, 'me:shell_blast'), n(r, 'foe:shell_blast')]).toEqual([0, 1]);
    r.gate.pointEvent('shell_blast', { type: 'shell_blast' }, IN_MY_EYE, 0, 50, 'foe'); // a hidden shooter's shell lands by me
    expect([n(r, 'me:shell_blast'), n(r, 'third:shell_blast')]).toEqual([1, 0]);
  });

  it('wall_hit: always on my own wall, else only where my eyes reach', () => {
    const r = rig();
    r.w.addStructure('my-post', 'me', 20, SHIP_FAR * 2);
    r.w.addStructure('foe-post', 'foe', 21, SHIP_FAR * 2 + 500);
    r.w.beat();
    r.gate.pointEvent('wall_hit', { type: 'wall_hit' }, SHIP_FAR * 2, 0, 0, 'my-post');
    r.gate.pointEvent('wall_hit', { type: 'wall_hit' }, SHIP_FAR * 2 + 500, 0, 0, 'foe-post');
    expect(n(r, 'me:wall_hit')).toBe(1);
    expect(n(r, 'foe:wall_hit')).toBe(1);
    expect(n(r, 'third:wall_hit')).toBe(0);
  });

  it('mine_detonated: by the layer, the ship it hit, or the blast point', () => {
    const r = rig();
    r.w.beat();
    r.gate.pointEvent('mine_detonated', { type: 'mine_detonated' }, SHIP_FAR, 0, 30, 'foe', swarmId(r, 'd-foe'));
    expect([n(r, 'me:mine_detonated'), n(r, 'foe:mine_detonated')]).toEqual([0, 1]);
    r.gate.pointEvent('mine_detonated', { type: 'mine_detonated' }, 0, 0, 30, 'foe', 'me'); // a hidden layer's mine hits me
    expect([n(r, 'me:mine_detonated'), n(r, 'third:mine_detonated')]).toEqual([1, 0]);
  });

  it('B1d: a subject my side sees only by radar (not in my eyes) does not give the spot away', () => {
    const r = rig();
    r.w.locks.push(['me', 'p:foe']); // my lock holds the foe SEEN at any range: a track, not a view
    r.w.beat();
    expect(r.w.s.structureViewFor('me')!.hidesHull('foe', 'foe')).toBe(false); // its own data still flows
    const blast = { type: 'shell_blast' };
    r.gate.pointEvent('shell_blast', blast, SHIP_FAR + 2000, 0, 50, 'foe');
    expect([n(r, 'me:shell_blast'), n(r, 'foe:shell_blast')]).toEqual([0, 1]); // withheld, not moved
    r.gate.pointEvent('shell_blast', blast, IN_MY_EYE, 0, 50, 'foe'); // it lands where I look
    expect(n(r, 'me:shell_blast')).toBe(1);
    r.w.place('foe', IN_MY_EYE); // the shooter in my eye: its blasts anywhere reach me, as before
    r.w.beat();
    r.gate.pointEvent('shell_blast', blast, SHIP_FAR, 0, 50, 'foe');
    expect(n(r, 'me:shell_blast')).toBe(2);
    r.gate.pointEvent('wall_hit', { type: 'wall_hit' }, SHIP_FAR * 3, 0, 0, swarmId(r, 'd-mine')); // my own subject: always
    expect(n(r, 'me:wall_hit')).toBe(1);
  });

  it('B1d: warp_in keeps the B1b rule (its spot is the ship itself)', () => {
    const r = rig();
    r.w.locks.push(['me', 'p:foe']);
    r.w.beat();
    r.gate.route('warp_out', { type: 'warp_out', playerId: 'foe', x: SHIP_FAR, y: 0 });
    expect(n(r, 'me:warp_out')).toBe(1);
  });
});

describe('sensors B1b: grid pulse and tractor links per side', () => {
  it('grid_pulse: the owner gets it whole, a side seeing part of the grid a cut copy, a blind side nothing', () => {
    const r = rig();
    r.w.addStructure('g1', 'foe', 20, IN_MY_EYE, 200);
    r.w.addStructure('g2', 'foe', 21, IN_MY_EYE, -200);
    r.w.addStructure('g3', 'foe', 22, SHIP_FAR * 2);
    r.w.beat();
    const pulse: GridPulseEvent = { type: 'grid_pulse', flashed: [[120, 121, 'minerals'], [121, 122, 'minerals']], material: 'minerals' };
    r.gate.gridPulse(pulse);
    expect([n(r, 'me:grid_pulse'), n(r, 'foe:grid_pulse'), n(r, 'third:grid_pulse')]).toEqual([1, 1, 0]);
    expect(r.sends).toEqual([{ to: 'me', type: 'grid_pulse', shooterId: undefined, flashed: [[120, 121, 'minerals']] }]);
    expect(pulse.flashed.length).toBe(2); // the source is untouched
  });

  it('structureTargets: a tractor link naming a hidden ship is dropped for that side only', () => {
    const r = rig();
    r.w.beat();
    const dFoe = r.w.drones.get('d-foe')!.entityId;
    const links: BeamLinks = [BEAM_LINK_TRACTOR, 'foe', 'tractor', 'me', 0, 10, BEAM_LINK_TRACTOR, dFoe, 'tractor', 'hull-foe', 0, 10];
    expect(r.w.s.structureViewFor('me')!.targets(links, 1)).toBeUndefined();
    expect(r.w.s.structureViewFor('foe')!.targets(links, 1)).toEqual(links.slice(6)); // my ship, its first link's target, is hidden from the foe
    r.w.place('foe', IN_MY_EYE);
    r.w.beat();
    expect(r.w.s.structureViewFor('me')!.targets(links, 2)).toEqual(links.slice(0, 6));
  });
});

describe('sensors B1b: a hit from a hidden shooter', () => {

  it('reaches me with shooterId blanked; the shooter\'s side gets the id; the message is restored', () => {
    const r = rig();
    r.w.beat();
    const msg = hit('me', 'foe');
    r.gate.damage(msg);
    expect(n(r, 'me:damage')).toBe(1);
    expect(r.sends).toEqual([{ to: 'me', type: 'damage', shooterId: '', flashed: undefined }]);
    expect(n(r, 'foe:damage')).toBe(0); // the target (my ship) is hidden from the foe
    expect(msg.shooterId).toBe('foe');
    expect(r.gate.stats.blanked).toBe(1);
    const death: DestroyEvent = { type: 'destroy', targetId: 'me', shooterId: swarmId(r, 'd-foe') };
    r.gate.destroy(death);
    expect(r.sends.at(-1)).toEqual({ to: 'me', type: 'destroy', shooterId: '', flashed: undefined });
  });

  it('a seen shooter is named as before (no blanking)', () => {
    const r = rig();
    r.w.place('foe', IN_MY_EYE);
    r.w.beat();
    r.gate.damage(hit('me', 'foe'));
    expect(r.sends).toEqual([]);
    expect(n(r, 'me:damage')).toBe(1);
    expect(n(r, 'foe:damage')).toBe(1);
  });
});

describe('sensors B1b: switch off', () => {
  it('every leftover event is the plain broadcast with the same arguments; nothing is sent per client', () => {
    const r = rig(false);
    r.w.beat();
    const opt = { except: [] as Client[] };
    const msgs: Array<[string, unknown]> = [
      ['warp_in', { type: 'warp_in', playerId: 'd-foe', x: 0, y: 0 }],
      ['warp_out', { type: 'warp_out', playerId: 'foe', x: 0, y: 0 }],
      ['collision_resolved', { type: 'collision_resolved', aId: 'foe', bId: 'third' }],
      ['bot_aggro', { type: 'bot_aggro', botEntityId: 'swarm-203', targetPlayerId: 'me', tick: 1 }],
      ['ship_level_up', { type: 'ship_level_up', shipInstanceId: 'hull-foe', newLevel: 2 }],
    ];
    for (const [t, m] of msgs) r.gate.route(t, m);
    r.gate.route('warp_out', msgs[1]![1], opt);
    r.gate.pointEvent('shell_blast', { type: 'shell_blast' }, 0, 0, 5, 'foe');
    r.gate.gridPulse({ type: 'grid_pulse', flashed: [], material: 'minerals' });
    r.gate.damage(hit('me', 'foe'));
    expect(r.calls.map((c) => [c.type, c.options])).toEqual([
      ...msgs.map(([t]) => [t, undefined]), ['warp_out', opt], ['shell_blast', undefined], ['grid_pulse', undefined], ['damage', undefined],
    ]);
    for (let i = 0; i < msgs.length; i++) expect(r.calls[i]!.msg).toBe(msgs[i]![1]);
    expect(r.sends).toEqual([]);
    expect(r.gate.stats).toEqual({ filtered: 0, withheld: 0, blanked: 0, clipped: 0 });
  });
});
