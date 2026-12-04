/**
 * Factions F6 R2 — raid parties: a raider band's small fleet flies gate to gate
 * on real galaxy sectors, keeping its ship ids across sectors (holds ride
 * along), crossing all or nothing, holding at its goal, coming home when
 * recalled, and surviving a restart in the flagship director's save row.
 */
import { describe, expect, it } from 'vitest';
import { getSector } from '../../core/galaxy/galaxy.js';
import { sectorSites } from '../../core/galaxy/sectorSites.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import type { BotCarry } from './botTypes.js';
import { FlagshipDirector, parseFlagshipState } from './FlagshipDirector.js';
import type { SpecialsRoom } from './LivingWorldRoom.js';
import { nextHopToward } from './population.js';
import { RAID_PARTY_ID_PREFIX, RaidParties } from './raidParties.js';

class Room {
  readonly ships = new Map<string, { x: number; y: number; kind: ShipKindId; health: number; factionId?: string }>();
  readonly warps: string[] = [];
  readonly moves: Array<{ id: string; x: number; y: number }> = [];
  /** F6 R3b: the hideout's packed raid hulls (qualities) and what came back. */
  stock: number[] = [];
  readonly banked: number[] = [];
  constructor(public slots = 50) {}
  takeRaidHulls(_band: string, _kind: string, n: number): { x: number; y: number; qualities: number[] } | null {
    return this.stock.length < n ? null : { x: 500, y: 600, qualities: this.stock.splice(0, n) };
  }
  bankRaidHull(_band: string, _kind: string, q: number): void { this.banked.push(q); }
  /** F6 R5: holds by ship id, loot pods, and who was marked hostile to whom. */
  readonly holds = new Map<string, number>();
  pods: Array<{ x: number; y: number }> = [];
  readonly marks: Array<[string, string]> = [];
  holdWeight(id: string): number { return this.holds.get(id) ?? 0; }
  nearestLootPod(): { x: number; y: number } | null { return this.pods[0] ?? null; }
  markBotHostileToShip(botId: string, targetId: string): void { this.marks.push([botId, targetId]); }
  /** F6 R6: unloads (null: a cold stand-in, no hook). */
  unloadOk: boolean | null = true;
  readonly unloaded: string[][] = [];
  unloadRaidHolds(_b: string, ids: readonly string[]): boolean { if (this.unloadOk === null) throw new Error('cold'); this.unloaded.push([...ids]); return this.unloadOk; }
  hasFreeSlot(): boolean { return this.ships.size < this.slots; }
  spawnLivingWorldBot(s: { botId: string; kind: ShipKindId; x: number; y: number; health?: number; factionId?: string }): boolean {
    if (!this.hasFreeSlot()) return false;
    this.ships.set(s.botId, { x: s.x, y: s.y, kind: s.kind, health: s.health ?? 100, ...(s.factionId ? { factionId: s.factionId } : {}) });
    return true;
  }
  despawnLivingWorldBot(id: string): BotCarry | null {
    const s = this.ships.get(id);
    if (!s) return null;
    this.ships.delete(id);
    return { kind: s.kind, health: s.health, x: s.x, y: s.y, vx: 0, vy: 0, angle: 0, angvel: 0 } as BotCarry;
  }
  getBotPose(id: string): { x: number; y: number; angle: number } | null {
    const s = this.ships.get(id);
    return s ? { x: s.x, y: s.y, angle: 0 } : null;
  }
  setBotMoveTarget(id: string, x: number, y: number): void { this.moves.push({ id, x, y }); }
  warpBot(id: string): boolean { this.warps.push(id); return true; }
  botWarpPhase(): 0 { return 0; }
  eventBus(): never { throw new Error('no bus'); }
}

const asRooms = (m: Map<string, Room>) => m as unknown as ReadonlyMap<string, SpecialsRoom>;

/** A real two-hop route: home → mid → goal. */
function route(): { home: string; mid: string; goal: string } {
  const home = 'g-7-12';
  const mid = getSector(home)!.neighbours[0]!;
  const goal = getSector(mid)!.neighbours.find((k) => k !== home && nextHopToward(home, k) === mid)!;
  return { home, mid, goal };
}

/** Put every ship of the party on the gate toward `toKey`. */
function atGate(room: Room, from: string, toKey: string): void {
  const g = sectorSites(from).find((s) => s.id === `gate:${toKey}`)!;
  for (const s of room.ships.values()) { s.x = g.x; s.y = g.y; }
}

describe('raid parties (F6 R2)', () => {
  it('launches the band\'s ships where they stand, as the band\'s ships, then flies toward the gate on its route', () => {
    const { home, mid, goal } = route();
    const rooms = new Map([[home, new Room()], [mid, new Room()], [goal, new Room()]]);
    const parties = new RaidParties(asRooms(rooms));
    expect(parties.launch('band-a', home, ['gunship', 'gunship'], 0, 0, goal)).toBe(true);
    expect(parties.launch('band-a', home, ['gunship'], 0, 0, goal), 'one party per band').toBe(false);
    const ships = [...rooms.get(home)!.ships.entries()];
    expect(ships.map(([id]) => id.startsWith(RAID_PARTY_ID_PREFIX))).toEqual([true, true]);
    expect(ships.every(([, s]) => s.factionId === 'band-a')).toBe(true);
    parties.tick();
    const gate = sectorSites(home).find((s) => s.id === `gate:${mid}`)!;
    const last = rooms.get(home)!.moves.at(-1)!;
    expect(Math.hypot(last.x - gate.x, last.y - gate.y)).toBeLessThanOrEqual(gate.r + 1);
    expect(rooms.get(home)!.warps.length, 'a far gate is warped to').toBe(2);
  });

  it('crosses gate to gate keeping its ship ids, holds at its goal, and comes home when recalled', () => {
    const { home, mid, goal } = route();
    const rooms = new Map([[home, new Room()], [mid, new Room()], [goal, new Room()]]);
    const parties = new RaidParties(asRooms(rooms));
    parties.launch('band-a', home, ['gunship', 'gunship'], 0, 0, goal);
    const ids = [...rooms.get(home)!.ships.keys()];
    atGate(rooms.get(home)!, home, mid);
    parties.tick();
    expect(rooms.get(home)!.ships.size).toBe(0);
    expect([...rooms.get(mid)!.ships.keys()], 'same ids: holds ride along').toEqual(ids);
    expect(parties.partyOf('band-a')!.sectorKey).toBe(mid);
    atGate(rooms.get(mid)!, mid, goal);
    parties.tick(); // → goal
    parties.tick(); // arrived
    expect(parties.partyOf('band-a')).toMatchObject({ sectorKey: goal, phase: 'hold' });
    expect(parties.recall('band-a')).toBe(true);
    expect(parties.partyOf('band-a')!.phase).toBe('home');
    atGate(rooms.get(goal)!, goal, mid); parties.tick();
    atGate(rooms.get(mid)!, mid, home); parties.tick(); parties.tick();
    expect(parties.partyOf('band-a'), 'through the gate: not docked yet').toMatchObject({ sectorKey: home, phase: 'home' });
    expect(rooms.get(home)!.moves.at(-1), 'it flies to the bay it left from').toMatchObject({ x: 0, y: 0 });
    for (const s of rooms.get(home)!.ships.values()) { s.x = 0; s.y = 0; }
    parties.tick();
    expect(parties.partyOf('band-a')).toMatchObject({ sectorKey: home, phase: 'docked' });
    expect(parties.disband('band-a').map((s) => s.id)).toEqual(ids);
    expect(rooms.get(home)!.ships.size).toBe(0);
    expect(parties.partyOf('band-a')).toBeUndefined();
  });

  it('crosses all or nothing: a destination without room for every ship keeps the party where it was', () => {
    const { home, mid, goal } = route();
    const rooms = new Map([[home, new Room()], [mid, new Room(1)], [goal, new Room()]]);
    const parties = new RaidParties(asRooms(rooms));
    parties.launch('band-a', home, ['gunship', 'gunship'], 0, 0, goal);
    atGate(rooms.get(home)!, home, mid);
    parties.tick();
    expect(rooms.get(home)!.ships.size).toBe(2);
    expect(rooms.get(mid)!.ships.size).toBe(0);
    expect(parties.partyOf('band-a')!.sectorKey).toBe(home);
  });

  it('a lost ship leaves the party; the last one lost ends it', () => {
    const { home, goal } = route();
    const rooms = new Map([[home, new Room()]]);
    const parties = new RaidParties(asRooms(rooms));
    parties.launch('band-a', home, ['gunship', 'gunship'], 0, 0, goal);
    const [a, b] = [...rooms.get(home)!.ships.keys()];
    expect(parties.lost('flagship-0-lead')).toBe(false);
    expect(parties.lost(a!)).toBe(true);
    expect(parties.partyOf('band-a')!.ships.map((s) => s.id)).toEqual([b]);
    parties.lost(b!);
    expect(parties.partyOf('band-a')).toBeUndefined();
  });

  it('rides in the flagship director\'s save row and is put back after a restart', () => {
    const { home, mid, goal } = route();
    const rooms = new Map([[home, new Room()], [mid, new Room()], [goal, new Room()]]);
    const dir = new FlagshipDirector(asRooms(rooms), { powers: [], nowMs: () => 0 });
    dir.parties.launch('band-a', home, ['gunship'], 10, 20, goal);
    const saved = parseFlagshipState(JSON.parse(JSON.stringify(dir.state())));
    expect(saved?.parties?.[0]).toMatchObject({ band: 'band-a', sectorKey: home, goal, phase: 'out' });
    const fresh = new Map([[home, new Room()], [mid, new Room()], [goal, new Room()]]);
    const again = new FlagshipDirector(asRooms(fresh), { powers: [], nowMs: () => 0, restore: saved });
    again.tick(0);
    expect([...fresh.get(home)!.ships.keys()]).toEqual(saved!.parties![0]!.ships.map((s) => s.id));
    expect(parseFlagshipState({ version: 1, fleets: [] }), 'an older save without parties still loads').not.toBeNull();
  });

  it('F6 R3b: launches from the hideout\'s stock (all or none) and packs its ships back when stood down at home', () => {
    const { home, goal } = route();
    const room = new Room();
    const parties = new RaidParties(asRooms(new Map([[home, room]])));
    room.stock = [70];
    expect(parties.launchFromStock('band-a', home, 'gunship', 2, goal), 'too few crates').toBe(false);
    expect(room.ships.size).toBe(0);
    room.stock = [70, 80, 90];
    expect(parties.launchFromStock('band-a', home, 'gunship', 2, goal)).toBe(true);
    expect(room.stock).toEqual([90]);
    expect([...room.ships.values()].every((s) => Math.hypot(s.x - 500, s.y - 600) < 500), 'leaves from the yard').toBe(true);
    expect(parties.partyOf('band-a')!.ships.map((s) => s.quality)).toEqual([70, 80]);
    parties.recall('band-a');
    parties.disband('band-a');
    expect(room.banked, 'both ships back in stock at their quality').toEqual([70, 80]);
  });

  it('F6 R3b: a ship from stock that finds no slot goes straight back into stock', () => {
    const { home, goal } = route();
    const room = new Room(1);
    room.stock = [70, 80];
    const parties = new RaidParties(asRooms(new Map([[home, room]])));
    expect(parties.launchFromStock('band-a', home, 'gunship', 2, goal)).toBe(true);
    expect(room.ships.size).toBe(1);
    expect(room.banked).toEqual([80]);
  });

  it('F6 R5: lying in wait, it hunts the nearest prey, scoops a pod first, and goes home with its load', () => {
    const { home } = route();
    const room = new Room();
    const parties = new RaidParties(asRooms(new Map([[home, room]])));
    parties.launch('band-a', home, ['gunship', 'gunship'], 0, 0, home); // home === goal: holds at once
    const [a, b] = [...room.ships.keys()];
    room.ships.set('hauler-near', { x: 1000, y: 0, kind: 'trader-hauler', health: 100 });
    room.ships.set('hauler-far', { x: 50_000, y: 0, kind: 'trader-hauler', health: 100 });
    parties.tick(0);
    expect(room.marks, 'no prey source: it just waits').toEqual([]);
    parties.hunt = { preyIn: (k, band) => (k === home && band === 'band-a' ? ['hauler-far', 'hauler-near', 'gone'] : []) };
    parties.tick(0);
    expect(room.marks).toEqual([[a, 'hauler-near'], [b, 'hauler-near']]);
    expect(room.moves.at(-1)).toMatchObject({ id: b, x: 1000, y: 0 });
    expect(room.warps, 'near prey: flown to, no warp').toEqual([]);
    room.ships.delete('hauler-near');
    parties.tick(0);
    expect(room.marks.at(-1)).toEqual([b, 'hauler-far']);
    expect(room.warps, 'prey across the sector: warped to (F6 R6b)').toEqual([a, b]);
    room.ships.set('hauler-near', { x: 1000, y: 0, kind: 'trader-hauler', health: 100 });
    room.warps.length = 0;

    room.marks.length = 0;
    room.pods = [{ x: 700, y: 70 }];
    parties.tick(0);
    expect(room.marks, 'a pod is scooped before more hunting').toEqual([]);
    expect(room.moves.at(-1)).toMatchObject({ id: b, x: 700, y: 70 });
    expect(parties.partyOf('band-a')!.phase).toBe('hold');

    room.pods = [];
    room.holds.set(a!, 10_000); // a full hold (over the gunship's cargo)
    parties.tick(0);
    expect(parties.partyOf('band-a')!.phase, 'a ship with its load takes the party home').toBe('home');
  });

  it('F6 R5: a laden party with nothing left to scoop or hunt goes home', () => {
    const { home, mid } = route();
    const rooms = new Map([[home, new Room()], [mid, new Room()]]);
    const parties = new RaidParties(asRooms(rooms));
    parties.launch('band-a', mid, ['gunship'], 0, 0, mid);
    parties.hunt = { preyIn: () => [] };
    parties.tick(0);
    expect(parties.partyOf('band-a')!.phase, 'empty: keeps waiting').toBe('hold');
    rooms.get(mid)!.holds.set([...rooms.get(mid)!.ships.keys()][0]!, 5);
    parties.tick(0);
    expect(parties.partyOf('band-a')!.phase).toBe('home');
  });

  it('F6 R3b: away from home, a disbanded party is not packed into stock', () => {
    const { home, mid, goal } = route();
    const rooms = new Map([[home, new Room()], [mid, new Room()]]);
    rooms.get(home)!.stock = [70];
    const parties = new RaidParties(asRooms(rooms));
    parties.launchFromStock('band-a', home, 'gunship', 1, goal);
    atGate(rooms.get(home)!, home, mid);
    parties.tick();
    parties.disband('band-a');
    expect(rooms.get(mid)!.banked).toEqual([]);
  });
  it('F6 R6: stands down only docked at a loaded hideout: unloads every hold in one go, then packs its ships back', () => {
    const { home, mid } = route();
    const rooms = new Map([[home, new Room()], [mid, new Room()]]);
    const parties = new RaidParties(asRooms(rooms));
    rooms.get(home)!.stock = [70, 80];
    parties.launchFromStock('band-a', home, 'gunship', 2, mid);
    const ids = parties.partyOf('band-a')!.ships.map((s) => s.id);
    expect(parties.standDown('band-a'), 'not docked').toBe(false);
    parties.recall('band-a'); // still at its bay: docks on the next step
    parties.tick();
    rooms.get(home)!.unloadOk = false;
    expect(parties.standDown('band-a'), 'no storage: waits').toBe(false);
    expect(parties.partyOf('band-a')).toBeDefined();
    rooms.get(home)!.unloadOk = true;
    rooms.get(home)!.unloaded.length = 0;
    expect(parties.standDown('band-a')).toBe(true);
    expect(rooms.get(home)!.unloaded).toEqual([ids]);
    expect(rooms.get(home)!.banked).toEqual([70, 80]);
    expect(parties.partyOf('band-a')).toBeUndefined();
  });

  it('F6 R6: a cold hideout (no unload hook) keeps the docked party, holds and all', () => {
    const { home } = route();
    const cold = new Room() as unknown as Record<string, unknown>;
    cold.unloadRaidHolds = undefined;
    const parties = new RaidParties(asRooms(new Map([[home, cold as unknown as Room]])));
    parties.launch('band-a', home, ['gunship'], 0, 0, home);
    parties.recall('band-a');
    parties.tick();
    expect(parties.standDown('band-a')).toBe(false);
    expect(parties.partyOf('band-a')!.phase).toBe('docked');
  });
});
