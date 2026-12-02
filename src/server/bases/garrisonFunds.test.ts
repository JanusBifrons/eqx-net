import { describe, expect, it } from 'vitest';
import { npcOwner } from '../../shared-types/relations.js';
import { SANDBOX_SECTOR_KEY } from '../rooms/sealedSectors.js';
import { GARRISON_SHIP_PRICE, bankGarrisonShips, buyGarrisonShip } from './garrisonFunds.js';
import { PatrolSubsystem } from './PatrolSubsystem.js';

const OWNER = npcOwner('core', 'b0');
const BOX = { x0: -500, x1: 500, y0: -400, y1: 400 };

/** A treasury for `core` with `funds` credits, all-or-nothing. */
function treasury(funds: number) {
  const t = { funds };
  const spend = (f: string, n: number): boolean => {
    if (f !== 'core' || t.funds < n) return false;
    t.funds -= n;
    return true;
  };
  const credit = (f: string, n: number): void => { if (f === 'core') t.funds += n; };
  return { t, spend, credit };
}

function rig(funds: number, placeOk = true) {
  const { t, spend, credit } = treasury(funds);
  const poses = new Map<string, { x: number; y: number }>();
  const sub = new PatrolSubsystem({
    spawn: (id, x, y) => { if (!placeOk) return false; poses.set(id, { x, y }); return true; },
    poseOf: (id, out) => {
      const p = poses.get(id);
      if (!p) return false;
      out.x = p.x; out.y = p.y;
      return true;
    },
    moveTo: () => undefined,
    markHostile: () => undefined,
    forEachPilot: () => undefined,
    isHostileToOwner: () => false,
    buy: (owner) => buyGarrisonShip(owner, 'g-1-1', spend),
    bank: (owner, n) => bankGarrisonShips(owner, n, 'g-1-1', credit),
  });
  sub.addBase('s-mil', OWNER, 'core', BOX, 0, 0, 3);
  return { sub, poses, t };
}

describe('garrison pay (factions F2f)', () => {
  it('a garrison ship has a real price', () => {
    expect(GARRISON_SHIP_PRICE).toBeGreaterThan(0);
  });

  it('players, wild sides and the sandbox fly their garrison free', () => {
    const never = (): boolean => false;
    expect(buyGarrisonShip('player-1', 'g-1-1', never)).toBe(true);
    expect(buyGarrisonShip(npcOwner('robots', 'b0'), 'g-1-1', never)).toBe(true);
    expect(buyGarrisonShip(OWNER, SANDBOX_SECTOR_KEY, never)).toBe(true);
    expect(buyGarrisonShip(OWNER, null, never)).toBe(true);
    expect(buyGarrisonShip(OWNER, 'g-1-1', never)).toBe(false);
  });

  it('a poor company flies fewer guards, and the rest wait for money', () => {
    const { sub, poses, t } = rig(GARRISON_SHIP_PRICE * 2 + 1);
    sub.tick(0);
    expect(poses.size).toBe(2);
    expect(t.funds).toBe(1);
    t.funds += GARRISON_SHIP_PRICE;
    sub.tick(1000);
    expect(poses.size).toBe(3);
    expect(t.funds).toBe(1);
  });

  it('unloading banks the living ships back; dead ones are lost', () => {
    const { sub, poses, t } = rig(GARRISON_SHIP_PRICE * 3);
    sub.tick(0);
    expect(t.funds).toBe(0);
    poses.delete([...poses.keys()][0]!);
    sub.bankLive();
    expect(t.funds).toBe(GARRISON_SHIP_PRICE * 2);
    sub.bankLive();
    expect(t.funds, 'banks once only').toBe(GARRISON_SHIP_PRICE * 2);
    sub.tick(1000);
    expect(t.funds, 'no buying after the bank').toBe(GARRISON_SHIP_PRICE * 2);
  });

  it('a ship that cannot be placed is refunded', () => {
    const { sub, poses, t } = rig(GARRISON_SHIP_PRICE * 3, false);
    sub.tick(0);
    expect(poses.size).toBe(0);
    expect(t.funds).toBe(GARRISON_SHIP_PRICE * 3);
  });
});
