/**
 * Factions F6 R4 — the raid move on the real galaxy: a band sends a party out
 * of its hideout's stock to the nearest border sector a company convoy is
 * bound for, lies in wait there, comes home when nothing came for
 * `RAID_HOLD_MS`, and stands down at home (its ships back in stock).
 */
import { describe, expect, it } from 'vitest';
import { raiderHideouts } from '../../core/bases/companyHomes.js';
import { isChokepoint } from '../../core/bases/transitNetwork.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { sectorSites } from '../../core/galaxy/sectorSites.js';
import { MINOR_FACTIONS } from '../../shared-types/factions.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import type { SpecialsRoom } from '../livingworld/LivingWorldRoom.js';
import { hopDistance, nextHopToward } from '../livingworld/population.js';
import { RaidParties } from '../livingworld/raidParties.js';
import { isCompanyFaction, type FactionLook } from './factionTurn.js';
import { RAID_HOLD_MS, RAID_PARTY_SIZE, RAID_REACH_HOPS, pickRaidSector, raidHunt, raidMoves, type RaidConvoy } from './raidMove.js';

class Room {
  readonly ships = new Map<string, { x: number; y: number; kind: ShipKindId }>();
  stock: number[] = [];
  readonly banked: number[] = [];
  hasFreeSlot(): boolean { return true; }
  spawnLivingWorldBot(s: { botId: string; kind: ShipKindId; x: number; y: number }): boolean { this.ships.set(s.botId, { x: s.x, y: s.y, kind: s.kind }); return true; }
  despawnLivingWorldBot(id: string): unknown { const s = this.ships.get(id); this.ships.delete(id); return s ? { ...s, health: 100, vx: 0, vy: 0, angle: 0, angvel: 0 } : null; }
  getBotPose(id: string): { x: number; y: number; angle: number } | null { const s = this.ships.get(id); return s ? { x: s.x, y: s.y, angle: 0 } : null; }
  setBotMoveTarget(): void {}
  warpBot(): boolean { return true; }
  botWarpPhase(): 0 { return 0; }
  takeRaidHulls(_b: string, _k: string, n: number): { x: number; y: number; qualities: number[] } | null {
    return this.stock.length < n ? null : { x: 0, y: 0, qualities: this.stock.splice(0, n) };
  }
  bankRaidHull(_b: string, _k: string, q: number): void { this.banked.push(q); }
  readonly unloaded: string[][] = [];
  unloadRaidHolds(_b: string, ids: readonly string[]): boolean { this.unloaded.push([...ids]); return true; }
}

/** A band with a border sector in reach of its hideout, and two such sectors (near, far). */
function setting() {
  const keys = GALAXY_SECTORS.map((s) => s.key);
  for (const [band, home] of raiderHideouts()) {
    const necks = keys.filter((k) => k !== home && isChokepoint(k) && hopDistance(home, k) <= RAID_REACH_HOPS)
      .sort((a, b) => hopDistance(home, a) - hopDistance(home, b));
    const near = necks[0];
    const far = necks.find((k) => hopDistance(home, k) > hopDistance(home, near ?? k));
    if (near !== undefined && far !== undefined) return { band, home, near, far, keys };
  }
  throw new Error('no band with two border sectors in reach');
}

const company = MINOR_FACTIONS.find((f) => isCompanyFaction(f.id))!.id;
const look = (faction: string, nowMs: number): FactionLook =>
  ({ faction, treasury: 0, isPower: false, isCompany: false, isRaider: true, nowMs }) as FactionLook;

describe('the raid move (F6 R4)', () => {
  it('picks the nearest border sector a company convoy is bound for, else the nearest other stop; never its own cargo, its own sector, one out of reach, or a convoy not in transit', () => {
    const { band, home, near, far, keys } = setting();
    const inner = keys.find((k) => !isChokepoint(k) && hopDistance(home, k) <= 2)!;
    const away = keys.find((k) => isChokepoint(k) && hopDistance(home, k) > RAID_REACH_HOPS);
    const c = (over: Partial<RaidConvoy>): RaidConvoy => ({ id: 'c', phase: 'transit', owner: company, carrier: company, toSector: far, arriveAtMs: 100, ...over });
    expect(pickRaidSector(band, home, [c({})])).toBe(far);
    expect(pickRaidSector(band, home, [c({}), c({ toSector: near, arriveAtMs: 999 })]), 'nearest first').toBe(near);
    expect(pickRaidSector(band, home, [c({ toSector: inner })]), 'no border stop: lie in wait at the convoy stop').toBe(inner);
    expect(pickRaidSector(band, home, [c({ toSector: inner }), c({})]), 'a border stop first, even farther').toBe(far);
    expect(pickRaidSector(band, home, [c({ toSector: home })]), 'not its own sector').toBeNull();
    if (away !== undefined) expect(pickRaidSector(band, home, [c({ toSector: away })]), 'out of reach').toBeNull();
    expect(pickRaidSector(band, home, [c({ owner: band })]), 'its own loot').toBeNull();
    expect(pickRaidSector(band, home, [c({ carrier: band })])).toBeNull();
    expect(pickRaidSector(band, home, [c({ phase: 'delivery' })]), 'not in transit').toBeNull();
    expect(pickRaidSector(band, home, [c({ owner: band === 'x' ? 'y' : MINOR_FACTIONS.find((f) => f.specialty === 'raider' && f.id !== band)!.id })]), 'another band\'s cargo').toBeNull();
  });

  it('sends a party out of stock, lies in wait, comes home when nothing came, and stands down into stock', () => {
    const { band, home, near } = setting();
    const rooms = new Map<string, Room>();
    const roomOf = (k: string): Room => { let r = rooms.get(k); if (!r) { r = new Room(); rooms.set(k, r); } return r; };
    roomOf(home).stock = [60, 70, 80];
    // Every sector on the way, there and back.
    for (let k: string | null = home; k !== null && k !== near; k = nextHopToward(k, near)) roomOf(k);
    roomOf(near);
    const parties = new RaidParties(rooms as unknown as ReadonlyMap<string, SpecialsRoom>);
    let convoys: RaidConvoy[] = [{ id: 'c', phase: 'transit', owner: company, carrier: company, toSector: near, arriveAtMs: 0 }];
    const { raid, home: back } = raidMoves({ parties: () => parties, convoys: () => convoys, hideoutOf: (b) => (b === band ? home : undefined) });

    expect(raid.canDo(look(company, 0)), 'raiders only').toBe(false);
    expect(raid.canDo(look(band, 0))).toBe(true);
    expect(raid.act(look(band, 0))).toBe(true);
    expect(parties.partyOf(band)).toMatchObject({ home, goal: near, phase: 'out' });
    expect(parties.partyOf(band)!.ships).toHaveLength(RAID_PARTY_SIZE);
    expect(roomOf(home).stock).toEqual([80]);
    expect(raid.canDo(look(band, 0)), 'one party out at a time').toBe(false);
    convoys = [];

    // Fly there: put the party on each gate in turn.
    const step = (dest: string, t: number): void => {
      for (let i = 0; i < 40 && parties.partyOf(band)!.sectorKey !== dest; i++) {
        const p = parties.partyOf(band)!;
        const next = nextHopToward(p.sectorKey, dest)!;
        const g = sectorSites(p.sectorKey).find((s) => s.id === `gate:${next}`)!;
        for (const s of roomOf(p.sectorKey).ships.values()) { s.x = g.x; s.y = g.y; }
        parties.tick(t);
      }
      parties.tick(t);
    };
    step(near, 1000);
    expect(parties.partyOf(band)).toMatchObject({ sectorKey: near, phase: 'hold', heldAtMs: 1000 });
    expect(back.canDo(look(band, 1000 + RAID_HOLD_MS - 1)), 'still lying in wait').toBe(false);
    expect(back.act(look(band, 1000 + RAID_HOLD_MS))).toBe(true);
    expect(parties.partyOf(band)!.phase).toBe('home');
    step(home, 2000);
    expect(parties.partyOf(band)!.phase, 'through the gate: flying to its yard bay (F6 R6b)').toBe('home');
    expect(back.canDo(look(band, 2500)), 'no stand-down away from the bay').toBe(false);
    for (const s of roomOf(home).ships.values()) { s.x = 0; s.y = 0; }
    parties.tick(2500);
    expect(parties.partyOf(band)!.phase).toBe('docked');
    expect(back.act(look(band, 3000))).toBe(true);
    expect(parties.partyOf(band)).toBeUndefined();
    expect(roomOf(home).unloaded, 'unloaded into the hideout first, in one go').toHaveLength(1);
    expect(roomOf(home).unloaded[0]).toHaveLength(RAID_PARTY_SIZE);
    expect(roomOf(home).banked, 'both gunships back in stock').toEqual([60, 70]);
  });

  it('a hideout nobody has loaded (no stock hook) sends nobody', () => {
    const { band, home, near } = setting();
    const bare = { hasFreeSlot: () => true } as unknown as SpecialsRoom;
    const parties = new RaidParties(new Map([[home, bare]]));
    const { raid } = raidMoves({ parties: () => parties, convoys: () => [{ id: 'c', phase: 'transit', owner: company, carrier: company, toSector: near, arriveAtMs: 0 }], hideoutOf: () => home });
    expect(raid.act(look(band, 0))).toBe(false);
    expect(parties.partyOf(band)).toBeUndefined();
  });
});

describe('the raid hunt (F6 R5)', () => {
  it('a band\'s prey in a sector is the haulers of company convoys there, never its own cargo or carriage', () => {
    const { band } = setting();
    const c = (over: Partial<{ haulerId: string; inSector: string | null; owner: string; carrier: string }>) =>
      ({ haulerId: 'h', inSector: 'g-1-1', owner: company, carrier: company, ...over });
    const hunt = raidHunt(() => [
      c({ haulerId: 'yes' }),
      c({ haulerId: 'elsewhere', inSector: 'g-2-2' }),
      c({ haulerId: 'in-transit', inSector: null }),
      c({ haulerId: 'own-cargo', owner: band }),
      c({ haulerId: 'own-carriage', carrier: band }),
      c({ haulerId: 'guild', owner: 'traders' }),
    ]);
    expect(hunt.preyIn('g-1-1', band)).toEqual(['yes']);
    expect(raidHunt(() => null).preyIn('g-1-1', band)).toEqual([]);
  });
});
