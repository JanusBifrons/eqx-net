/**
 * Flagship fleets (wrap-up W2a): the director against fake rooms. Spawns a
 * named capital with escorts at a gate pocket, moves the whole fleet by warp,
 * breaks the fleet when the flagship dies, and resumes from persisted state.
 */
import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { escortRing, FlagshipDirector, FLEET_ESCORT_KINDS, powerCapitalKind, classOf, styledKind } from './FlagshipDirector.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import type { LivingWorldRoom } from './LivingWorldRoom.js';
import { sectorSites } from '../../core/galaxy/sectorSites.js';
import { regionHeart } from '../../core/galaxy/control.js';
import { getNeighbours, isNeighbour } from '../../core/galaxy/galaxy.js';
import { REGION_POWER_IDS } from '../../shared-types/factions.js';
import { fleetPrice } from './fleetFunds.js';
import { clearEvents, getRecentEventsByTag } from '../debug/ServerEventLog.js';

interface Bot { kind: string; x: number; y: number; elite?: string; factionId?: string }

function fakeRoom() {
  const bus = new EventEmitter();
  const bots = new Map<string, Bot>();
  const warps: Array<{ id: string; x: number; y: number }> = [];
  const stations = new Map<string, { x: number; y: number }>();
  const guards = new Map<string, { x: number; y: number; r: number; anchor?: string }>();
  const room = {
    bots, warps, stations, guards, bus,
    eventBus: () => bus,
    hasFreeSlot: () => true,
    spawnLivingWorldBot: (s: { botId: string; kind: string; x: number; y: number; factionId?: string }) => { bots.set(s.botId, { kind: s.kind, x: s.x, y: s.y, factionId: s.factionId }); return true; },
    despawnLivingWorldBot: (id: string) => { const b = bots.get(id); bots.delete(id); return b ? { kind: b.kind, health: 1 } : null; },
    markElite: (id: string, name: string) => { const b = bots.get(id); if (!b) return false; b.elite = name; return true; },
    setBotFlockFollow: () => {},
    setBotFlockLeaderCourse: () => {},
    setBotMoveTarget: (id: string, x: number, y: number) => { stations.set(id, { x, y }); },
    setBotGuardPost: (id: string, x: number, y: number, r: number, anchor?: string) => { guards.set(id, anchor === undefined ? { x, y, r } : { x, y, r, anchor }); },
    getBotPose: (id: string) => { const b = bots.get(id); return b ? { x: b.x, y: b.y, angle: 0 } : null; },
    warpBot: (id: string, x: number, y: number) => { warps.push({ id, x, y }); const b = bots.get(id); if (b) { b.x = x; b.y = y; } return true; },
    botWarpPhase: () => 0 as const,
    broadcastWorldNotice: () => {},
  };
  return room;
}
type FakeRoom = ReturnType<typeof fakeRoom>;

const A = 'sol-prime';
function director(rooms: Map<string, FakeRoom>, extra: Partial<ConstructorParameters<typeof FlagshipDirector>[1]> = {}) {
  let t = 1_000_000;
  const clock = { advance: (ms: number) => { t += ms; } };
  const d = new FlagshipDirector(rooms as unknown as Map<string, LivingWorldRoom>, { rng: () => 0.3, nowMs: () => t, powers: ['core'], holderOf: () => 'core', dwellMs: 1000, respawnMs: 5000, ...extra });
  return { d, clock, now: () => t };
}

describe('FlagshipDirector', () => {
  it('spawns a named capital at a gate pocket, its escorts on stations clear of its hull', () => {
    const room = fakeRoom();
    const { d } = director(new Map([[A, room]]));
    d.start();
    const [f] = d.fleetsView();
    expect(f?.sectorKey).toBe(A);
    expect(f?.escorts).toBe(FLEET_ESCORT_KINDS.length);
    const lead = [...room.bots.entries()].find(([id]) => id.endsWith('-lead'))!;
    expect(lead[1].elite).toBe(f!.name);
    expect(lead[0].startsWith('flagship-')).toBe(true);
    // On a gate pocket's rim.
    const gate = sectorSites(A).filter((s) => s.kind === 'gate').find((s) => Math.abs(Math.hypot(lead[1].x - s.x, lead[1].y - s.y) - s.r) < 1);
    expect(gate).toBeDefined();
    for (const [id, b] of room.bots) {
      if (id.endsWith('-lead')) continue;
      const st = room.stations.get(id)!;
      const ring = escortRing(lead[1].kind as ShipKindId, b.kind as ShipKindId);
      expect(Math.hypot(st.x - lead[1].x, st.y - lead[1].y)).toBeCloseTo(ring, 0);
      expect(ring).toBeGreaterThan(1000); // clear of a capital, not a fighter's flock distance
    }
    expect(d.sectorCapital(A)?.name).toBe(f!.name);
    expect(d.sectorCapital('vega-reach')).toBeNull();
  });

  it('posts the flagship on the pocket it holds (moved when it warps); escorts guard round the flagship', () => {
    // Owner 2026-11-11: a defender "should stay close to the thing it's
    // defending" — the flagship fights from its pocket. Owner 2026-11-15:
    // the escorts' zone follows the flagship (a post anchored to it).
    const room = fakeRoom();
    const { d, clock, now } = director(new Map([[A, room]]));
    d.start();
    clock.advance(100);
    d.tick(now());
    const pocket = (): string => d.state().fleets[0]!.pocketId;
    const expectPosted = (siteId: string): void => {
      const site = sectorSites(A).find((s) => s.id === siteId)!;
      expect(room.guards.size).toBe(1 + FLEET_ESCORT_KINDS.length);
      const leadId = [...room.bots.keys()].find((id) => id.endsWith('-lead'))!;
      const lead = room.bots.get(leadId)!;
      expect(room.guards.get(leadId)).toEqual({ x: site.x, y: site.y, r: site.r });
      for (const [id, b] of room.bots) {
        if (id === leadId) continue;
        const ring = escortRing(lead.kind as ShipKindId, b.kind as ShipKindId);
        expect(room.guards.get(id), id).toEqual({ x: lead.x, y: lead.y, r: ring + site.r, anchor: leadId });
      }
    };
    const first = pocket();
    expectPosted(first);
    clock.advance(2000);
    d.tick(now());
    clock.advance(1500);
    d.tick(now());
    expect(pocket()).not.toBe(first);
    expectPosted(pocket());
  });

  it('moves the whole fleet by warp to another pocket after its dwell', () => {
    const room = fakeRoom();
    const { d, clock, now } = director(new Map([[A, room]]));
    d.start();
    clock.advance(2000);
    d.tick(now());
    // The flagship goes first (it must turn to face the jump; capitals turn slowly).
    expect(new Set(room.warps.map((w) => w.id))).toEqual(new Set(['flagship-0-lead']));
    // Once it faces the jump (this fake has no spool), the escorts follow.
    clock.advance(1500);
    d.tick(now());
    const ids = new Set(room.warps.map((w) => w.id));
    expect(ids.size).toBe(1 + FLEET_ESCORT_KINDS.length); // flagship + every escort
    const lead = room.warps.find((w) => w.id.endsWith('-lead'))!;
    // Dropped on some non-gate pocket's rim.
    const site = sectorSites(A).find((s) => s.kind !== 'gate' && Math.abs(Math.hypot(lead.x - s.x, lead.y - s.y) - s.r) < 2);
    expect(site).toBeDefined();
  });

  it('every third move it crosses into a neighbouring system, arriving at the gate facing back', () => {
    const B = getNeighbours(A)[0]!.key;
    const ra = fakeRoom(), rb = fakeRoom();
    const { d, clock, now } = director(new Map([[A, ra], [B, rb]]), { rng: () => 0 });
    d.start();
    for (let i = 0; i < 12 && d.fleetsView()[0]?.sectorKey === A; i++) { clock.advance(30_000); d.tick(now()); }
    const [f] = d.fleetsView();
    expect(f?.sectorKey).toBe(B);
    expect(ra.bots.size).toBe(0); // left A entirely
    const lead = [...rb.bots.entries()].find(([id]) => id.endsWith('-lead'))![1];
    const gate = sectorSites(B).find((x) => x.id === `gate:${A}`)!;
    expect(Math.abs(Math.hypot(lead.x - gate.x, lead.y - gate.y) - gate.r)).toBeLessThan(1);
    expect(rb.bots.size).toBe(1 + FLEET_ESCORT_KINDS.length);
  });

  it('breaks the fleet when the flagship dies, then a new one arrives later', () => {
    const room = fakeRoom();
    const { d, clock, now } = director(new Map([[A, room]]));
    d.start();
    const leadId = [...room.bots.keys()].find((id) => id.endsWith('-lead'))!;
    room.bots.delete(leadId);
    room.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: leadId });
    expect(d.fleetsView()).toHaveLength(0);
    expect(room.bots.size).toBe(0); // escorts jumped out
    clock.advance(6000);
    d.tick(now());
    expect(d.fleetsView()).toHaveLength(1);
    expect([...room.bots.keys()].some((id) => id.endsWith('-lead') && id !== leadId)).toBe(true);
  });

  it('an escort that flees and warps out (morale) leaves the fleet', () => {
    const room = fakeRoom();
    const { d } = director(new Map([[A, room]]));
    d.start();
    const escortId = [...room.bots.keys()].find((id) => !id.endsWith('-lead'))!;
    room.bots.delete(escortId);
    room.bus.emit('BOT_DESPAWNED', { type: 'BOT_DESPAWNED', botId: escortId, sectorKey: A, reason: 'fled' });
    expect(d.fleetsView()[0]?.escorts).toBe(FLEET_ESCORT_KINDS.length - 1);
  });

  it('a flagship that flees breaks the fleet like a loss, then a new one arrives later', () => {
    const room = fakeRoom();
    const { d, clock, now } = director(new Map([[A, room]]));
    d.start();
    const leadId = [...room.bots.keys()].find((id) => id.endsWith('-lead'))!;
    room.bots.delete(leadId);
    room.bus.emit('BOT_DESPAWNED', { type: 'BOT_DESPAWNED', botId: leadId, sectorKey: A, reason: 'fled' });
    expect(d.fleetsView()).toHaveLength(0);
    expect(room.bots.size).toBe(0);
    clock.advance(6000);
    d.tick(now());
    expect(d.fleetsView()).toHaveLength(1);
  });

  it('a transit despawn is not a loss', () => {
    const room = fakeRoom();
    const { d } = director(new Map([[A, room]]));
    d.start();
    const escortId = [...room.bots.keys()].find((id) => !id.endsWith('-lead'))!;
    room.bus.emit('BOT_DESPAWNED', { type: 'BOT_DESPAWNED', botId: escortId, sectorKey: A, reason: 'transit' });
    expect(d.fleetsView()[0]?.escorts).toBe(FLEET_ESCORT_KINDS.length);
  });

  it('resumes a persisted fleet where it was (same name, class and pocket)', () => {
    const room = fakeRoom();
    const first = director(new Map([[A, room]]));
    first.d.start();
    first.clock.advance(2000);
    first.d.tick(first.now()); // moved to another pocket
    const saved = first.d.state();
    expect(saved.fleets).toHaveLength(1);
    const room2 = fakeRoom();
    const second = director(new Map([[A, room2]]), { restore: saved });
    second.d.start();
    const [f] = second.d.fleetsView();
    expect(f?.name).toBe(saved.fleets[0]!.name);
    expect(f?.kind).toBe(saved.fleets[0]!.kind);
    const pocket = sectorSites(A).find((s) => s.id === saved.fleets[0]!.pocketId)!;
    const lead = [...room2.bots.entries()].find(([id]) => id.endsWith('-lead'))![1];
    expect(Math.hypot(lead.x - pocket.x, lead.y - pocket.y)).toBeLessThan(pocket.r + 1);
  });

  it('the Sol Dominion fields a battleship, each frontier power a battlecruiser', () => {
    expect(powerCapitalKind('core')).toBe('battleship');
    for (const p of ['verdant-reach', 'crimson-expanse', 'azure-deep']) expect(powerCapitalKind(p)).toBe('battlecruiser');
  });
});

describe('FlagshipDirector — one fleet per power (owner 2026-11-17)', () => {
  /** A neighbour M of `from` with a neighbour X that is neither `from` nor adjacent to it. */
  function twoHops(from: string): { m: string; x: string } {
    for (const m of getNeighbours(from)) {
      for (const x of getNeighbours(m.key)) {
        if (x.key !== from && !isNeighbour(from, x.key)) return { m: m.key, x: x.key };
      }
    }
    throw new Error('no two-hop path');
  }
  const run = (d: FlagshipDirector, clock: { advance: (ms: number) => void }, now: () => number, steps: number, until?: () => boolean): void => {
    for (let i = 0; i < steps && !(until?.() ?? false); i++) { clock.advance(30_000); d.tick(now()); }
  };

  it('fields exactly one fleet per power, each at its heart, its ships flying for it', () => {
    const rooms = new Map(REGION_POWER_IDS.map((p) => [regionHeart(p), fakeRoom()] as const));
    // Default holders: no control meter runs here, so the static seed (each
    // power holds its heart).
    const { d } = director(rooms, { powers: undefined, holderOf: undefined });
    d.start();
    const fleets = d.fleetsView();
    expect(fleets.map((f) => f.factionId).sort()).toEqual([...REGION_POWER_IDS].sort());
    for (const f of fleets) {
      expect(f.sectorKey).toBe(regionHeart(f.factionId));
      const room = rooms.get(f.sectorKey)!;
      expect(room.bots.size).toBe(1 + FLEET_ESCORT_KINDS.length);
      for (const b of room.bots.values()) expect(b.factionId).toBe(f.factionId);
    }
    expect(d.state().fleets.every((s) => REGION_POWER_IDS.includes(s.factionId!))).toBe(true);
  });

  it('spawns at the nearest sector its power holds when the heart is lost', () => {
    const heart = regionHeart('verdant-reach');
    const { m, x } = twoHops(heart);
    const rooms = new Map([[heart, fakeRoom()], [m, fakeRoom()], [x, fakeRoom()]]);
    const { d } = director(rooms, { powers: ['verdant-reach'], holderOf: (k) => (k === x ? 'verdant-reach' : 'robots') });
    d.start();
    expect(d.fleetsView()[0]?.sectorKey).toBe(x);
  });

  it('roams only into neighbours its power holds', () => {
    const [n1, n2] = getNeighbours(A).map((s) => s.key);
    const rooms = new Map([[A, fakeRoom()], [n1!, fakeRoom()], [n2!, fakeRoom()]]);
    // rng 0 would pick the first neighbour if any were allowed.
    const { d, clock, now } = director(rooms, { rng: () => 0, holderOf: (k) => (k === n1 ? 'robots' : 'core') });
    d.start();
    run(d, clock, now, 12, () => d.fleetsView()[0]?.sectorKey !== A);
    expect(d.fleetsView()[0]?.sectorKey).toBe(n2);
    expect(rooms.get(n1!)!.bots.size).toBe(0);
  });

  it('heads home hop by hop toward the nearest held sector once its sector flips', () => {
    const { m, x } = twoHops(A);
    const rooms = new Map([[A, fakeRoom()], [m, fakeRoom()], [x, fakeRoom()]]);
    const holders = new Map<string, string>([[A, 'core'], [m, 'robots'], [x, 'robots']]);
    const { d, clock, now } = director(rooms, { dwellMs: 600_000, holderOf: (k) => holders.get(k) ?? null });
    d.start();
    run(d, clock, now, 3);
    expect(d.fleetsView()[0]?.sectorKey).toBe(A); // held: dwells
    // A falls; only X (two hops away) is still the power's.
    holders.set(A, 'robots');
    holders.set(x, 'core');
    const seen: string[] = [A];
    for (let i = 0; i < 12 && d.fleetsView()[0]?.sectorKey !== x; i++) {
      clock.advance(10_000);
      d.tick(now());
      const k = d.fleetsView()[0]?.sectorKey;
      if (k !== undefined && seen[seen.length - 1] !== k) seen.push(k);
    }
    expect(seen).toEqual([A, m, x]); // through M, without a full dwell anywhere
    expect(rooms.get(x)!.bots.size).toBe(1 + FLEET_ESCORT_KINDS.length);
  });

  it('holding nothing, it stays where it is and fights (no wandering off)', () => {
    // The core power's heart (derived: on the cluster map it is not sol-prime).
    const heart = regionHeart('core');
    const [n1] = getNeighbours(heart).map((s) => s.key);
    const rooms = new Map([[heart, fakeRoom()], [n1!, fakeRoom()]]);
    const { d, clock, now } = director(rooms, { holderOf: () => 'robots' });
    d.start();
    // Spawned at its heart all the same, to fight for it.
    expect(d.fleetsView()[0]?.sectorKey).toBe(heart);
    run(d, clock, now, 20);
    expect(d.fleetsView()[0]?.sectorKey).toBe(heart);
    expect(rooms.get(n1!)!.bots.size).toBe(0);
  });

  it('respawns a destroyed fleet at its heart', () => {
    const [n1] = getNeighbours(A).map((s) => s.key);
    const rooms = new Map([[A, fakeRoom()], [n1!, fakeRoom()]]);
    const { d, clock, now } = director(rooms, { rng: () => 0 });
    d.start();
    run(d, clock, now, 12, () => d.fleetsView()[0]?.sectorKey === n1);
    expect(d.fleetsView()[0]?.sectorKey).toBe(n1);
    const room = rooms.get(n1!)!;
    const leadId = [...room.bots.keys()].find((id) => id.endsWith('-lead'))!;
    room.bots.delete(leadId);
    room.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: leadId });
    expect(d.fleetsView()).toHaveLength(0);
    clock.advance(6000);
    d.tick(now());
    expect(d.fleetsView()[0]?.sectorKey).toBe(A);
  });

  it('a lost fleet comes back only when its power can pay for it (factions F2e)', () => {
    const room = fakeRoom();
    let funds = 0;
    const spent: number[] = [];
    const purse = { spend: (_f: string, n: number) => { if (funds < n) return false; funds -= n; spent.push(n); return true; }, refund: (_f: string, n: number) => { funds += n; } };
    const { d, clock, now } = director(new Map([[A, room]]), { purse });
    clearEvents();
    d.start();
    expect(d.fleetsView(), 'the first fleet is not a replacement: no charge').toHaveLength(1);
    expect(spent).toEqual([]);
    const leadId = [...room.bots.keys()].find((id) => id.endsWith('-lead'))!;
    room.bots.delete(leadId);
    room.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: leadId });
    const price = fleetPrice(powerCapitalKind('core'), FLEET_ESCORT_KINDS);
    expect(price).toBeGreaterThan(60_000); // a battleship plus two destroyers and four priced gunships
    for (let i = 0; i < 5; i++) { clock.advance(6000); d.tick(now()); }
    expect(d.fleetsView(), 'broke: the power stays without its fleet').toHaveLength(0);
    expect(getRecentEventsByTag('fleet_waiting_funds'), 'logged once per wait').toHaveLength(1);
    funds = price + 10;
    clock.advance(1500);
    d.tick(now());
    expect(d.fleetsView()).toHaveLength(1);
    expect(spent).toEqual([price]);
    expect(funds).toBe(10);
  });

  it('drops a fleet from an old save without a power; each power spawns fresh at home', () => {
    const room = fakeRoom();
    const old = { version: 1, fleets: [{ sectorKey: A, pocketId: 'nope', kind: 'heavy-cruiser', name: 'Cruiser Old', moves: 2, escorts: ['gunship'] }] };
    const { d } = director(new Map([[A, room]]), { restore: old as never });
    d.start();
    const [f] = d.fleetsView();
    expect(f?.name).not.toBe('Cruiser Old');
    expect(f?.kind.startsWith('battleship')).toBe(true);
    expect(f?.escorts).toBe(FLEET_ESCORT_KINDS.length);
  });
});

describe('styledKind (W2b: a hull style per ship)', () => {
  it('keeps a ship its style, varies it across ships, and leaves non-capitals alone', () => {
    expect(styledKind('battleship', 'flagship-3-lead')).toBe(styledKind('battleship', 'flagship-3-lead'));
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) seen.add(styledKind('battleship', `flagship-${i}-lead`));
    expect([...seen].sort()).toEqual(['battleship', 'battleship-b', 'battleship-c', 'battleship-rail']);
    expect(styledKind('gunship', 'flagship-1-e3')).toBe('gunship');
  });

  it('plan section 9: fields the beam cruiser and the lance battlecruiser at one ship in four, deterministically', () => {
    for (const [cls, fitted] of [['heavy-cruiser', 'heavy-cruiser-beam'], ['battlecruiser', 'battlecruiser-lance']] as const) {
      let n = 0;
      for (let i = 0; i < 400; i++) {
        const k = styledKind(cls, `flagship-${i}-lead`);
        expect(k).toBe(styledKind(cls, `flagship-${i}-lead`));
        if (k === fitted) n++;
      }
      // One of four even picks: a modest share, never zero, never most.
      expect(n).toBeGreaterThan(60);
      expect(n).toBeLessThan(140);
    }
  });
});

describe('classOf (a capital variant keeps its class)', () => {
  it('strips style and fit suffixes, and only those', () => {
    expect(classOf('battleship')).toBe('battleship');
    expect(classOf('battleship-c')).toBe('battleship');
    expect(classOf('light-cruiser-b')).toBe('light-cruiser');
    // Plan section 9: a fit variant's class is its base class.
    expect(classOf('battleship-rail')).toBe('battleship');
    expect(classOf('heavy-cruiser-beam')).toBe('heavy-cruiser');
    expect(classOf('battlecruiser-lance')).toBe('battlecruiser');
    expect(classOf('heavy-cruiser')).toBe('heavy-cruiser');
  });
});

describe('classOf (a capital variant keeps its class)', () => {
  it('strips style and fit suffixes, and only those', () => {
    expect(classOf('battleship')).toBe('battleship');
    expect(classOf('battleship-c')).toBe('battleship');
    expect(classOf('light-cruiser-b')).toBe('light-cruiser');
    // Plan section 9: a fit variant's class is its base class.
    expect(classOf('battleship-rail')).toBe('battleship');
    expect(classOf('heavy-cruiser')).toBe('heavy-cruiser');
  });
});
