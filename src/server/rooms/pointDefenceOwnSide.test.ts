/**
 * Point defence never shoots its own side's missiles (plan ordnance pd-fix).
 *
 * Smoke test (battle-missile-storm-swarm): one player's wing of AI-flown
 * missile frigates shot down every missile it launched ~3 km out, with its
 * OWN point defence. A missile's launch rule (`isMissileTargetHostile`) was
 * `id !== ownerId`; a fleet hull's missile is owned by its shipInstanceId, so
 * every OTHER hull of the same player (the wingmates, the owner's piloted
 * hull) read the missile as hostile, and point defence asks that rule
 * (`CapitalTargetList.hostileTo`). The side of a hull is its owning player.
 */
import { describe, expect, it } from 'vitest';
import { TurretTargeting, type TurretTargetingHost } from './features/turretTargeting.js';
import { CapitalTargetList } from './capitalTargetList.js';
import { createRelationContext, npcOwner } from '../../shared-types/relations.js';
import { HostileActLedger } from '../../core/relations/HostileActLedger.js';
import { NPC_ALLEGIANCE_IDS, type NpcAllegianceId } from '../../shared-types/allegiances.js';
import { DEFAULT_FACTION_POLICY } from '../../shared-types/factions.js';

const NPC_SIDE_PARTY = Object.fromEntries(NPC_ALLEGIANCE_IDS.map((a) => [a, npcOwner(a)])) as Record<NpcAllegianceId, string>;

/** alice pilots `alice` and owns AI-flown hulls ship-a1, ship-a2; bob pilots `bob` and owns ship-b1. */
const OWNERS = new Map([['ship-a1', 'alice'], ['ship-a2', 'alice'], ['ship-b1', 'bob']]);

function targeting(): TurretTargeting {
  const hostileActs = new HostileActLedger();
  const host: TurretTargetingHost = {
    swarmRegistry: { all: () => [][Symbol.iterator](), get: () => undefined } as unknown as TurretTargetingHost['swarmRegistry'],
    structureRegistry: { get: () => undefined } as unknown as TurretTargetingHost['structureRegistry'],
    sabF32: () => new Float32Array(0),
    playerToSlot: () => new Map(),
    getActiveShip: () => undefined,
    shipPoseCache: new Map(),
    spectateParkedHull: new Map(),
    engageablePilotHull: () => null,
    visitParkedPilotHulls: () => {},
    relationCtx: createRelationContext({ hostileActs }),
    hostileActs,
    isTurretTargetable: () => true,
    npcHostileTo: () => false,
    writeSwarmRangeShape: () => {},
    npcSideParty: NPC_SIDE_PARTY,
    policyOf: () => DEFAULT_FACTION_POLICY,
    gridBounds: 20_000,
    hullOwnerOf: (id) => OWNERS.get(id) ?? null,
  };
  return new TurretTargeting(host);
}

/** A point-defence candidate list holding one missile launched by `ownerId`. */
function pdListWithMissileFrom(ownerId: string): CapitalTargetList {
  const rule = targeting().isMissileTargetHostile(ownerId);
  const list = new CapitalTargetList();
  list.build(1, [], [], undefined, (visit) => { visit(7, 0, 0, 0, 0, 4, ownerId, rule, 'missile-7'); });
  return list;
}

const NEVER = (): boolean => false;

describe('point defence and its own side\'s missiles (plan ordnance pd-fix)', () => {
  it('a wingmate hull of the same player does not treat a fleet hull\'s missile as hostile', () => {
    expect(pdListWithMissileFrom('ship-a1').hostileTo(0, 'ship-a2', NEVER)).toBe(false);
  });

  it('the owner\'s piloted hull does not treat its fleet hull\'s missile as hostile, nor the reverse', () => {
    expect(pdListWithMissileFrom('ship-a1').hostileTo(0, 'alice', NEVER)).toBe(false);
    expect(pdListWithMissileFrom('alice').hostileTo(0, 'ship-a1', NEVER)).toBe(false);
  });

  it('the launching hull itself never shoots its own missile', () => {
    expect(pdListWithMissileFrom('ship-a1').hostileTo(0, 'ship-a1', NEVER)).toBe(false);
  });

  it('another player\'s hulls, piloted or AI-flown, still defend against it', () => {
    expect(pdListWithMissileFrom('ship-a1').hostileTo(0, 'bob', NEVER)).toBe(true);
    expect(pdListWithMissileFrom('ship-a1').hostileTo(0, 'ship-b1', NEVER)).toBe(true);
    expect(pdListWithMissileFrom('alice').hostileTo(0, 'ship-b1', NEVER)).toBe(true);
  });

  it('homing: a fleet hull\'s missile never homes on its owner\'s other hulls, still on another player', () => {
    const rule = targeting().isMissileTargetHostile('ship-a1');
    expect(rule('alice')).toBe(false);
    expect(rule('ship-a2')).toBe(false);
    expect(rule('bob')).toBe(true);
  });
});
