import { describe, it, expect } from 'vitest';
import { MapSchema } from '@colyseus/schema';
import { ShieldHullRouter } from './ShieldHullRouter.js';
import { Bus } from '../../core/events/Bus.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { ShipState } from './schema/SectorState.js';
import type { WorkerCmd } from './PhysicsWorkerProxy.js';

/** Empty-sectors S4b: a woken sector's shields catch up on the slept time,
 *  exactly as tick-by-tick regen would have. */
function makeRouter() {
  const posted: WorkerCmd[] = [];
  let tick = 0;
  const router = new ShieldHullRouter({
    serverTick: () => tick,
    shipsMap: new MapSchema<ShipState>(),
    swarmRegistry: { get: () => ({ kind: 1, shipKind: 'fighter' }) },
    bus: new Bus(),
    serverLogEvent: () => {},
    postToWorker: (cmd) => posted.push(cmd),
    broadcast: () => {},
  });
  router.swarmHealth.set('d', 100);
  router.swarmShield.set('d', 0);
  router.swarmShieldLastDmg.set('d', 0);
  return { router, posted, setTick: (t: number) => { tick = t; } };
}

const fighter = getShipKind('fighter');

describe('ShieldHullRouter.catchUpShieldRegen', () => {
  for (const extra of [5, 100_000]) {
    it(`matches tick-by-tick regen (${extra} ticks past the delay)`, () => {
      const ticks = fighter.shieldRegenDelayTicks + extra;
      const live = makeRouter();
      for (let k = 1; k <= ticks; k++) { live.setTick(k); live.router.tickShieldRegen(); }
      const slept = makeRouter();
      slept.router.catchUpShieldRegen((ticks * 1000) / 60 + 1); // +1 ms: whole ticks only
      expect(slept.router.swarmShield.get('d')).toBeCloseTo(live.router.swarmShield.get('d')!, 6);
      expect(slept.posted.filter((c) => c.type === 'SET_HULL_EXPOSED')).toEqual(live.posted.filter((c) => c.type === 'SET_HULL_EXPOSED').map((c) => ({ ...c, tick: 0 })));
    });
  }

  it('a sleep shorter than the regen delay regenerates nothing but still counts toward it', () => {
    const { router, setTick } = makeRouter();
    router.catchUpShieldRegen(((fighter.shieldRegenDelayTicks - 10) * 1000) / 60 + 1);
    expect(router.swarmShield.get('d')).toBe(0);
    setTick(10);
    router.tickShieldRegen();
    expect(router.swarmShield.get('d')!).toBeGreaterThan(0);
  });
});
