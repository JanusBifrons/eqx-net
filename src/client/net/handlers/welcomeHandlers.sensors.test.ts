/**
 * Sensors S8 (smoke bug, invariant #13): a SAME-ROOM pilot swap (picking a
 * ship in the pilot menu, Command → Fly) re-sends `welcome` on the live room.
 * Structure memory belongs to the player's SIDE, so that welcome must keep it;
 * only a new room (the first welcome on a room, or another sector) wipes it.
 */
import { describe, expect, it } from 'vitest';
import type { Room } from 'colyseus.js';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { SensorContactTable } from '@shared-types/sensors/sensorWire';
import { registerWelcomeHandlers, type WelcomeTarget } from './welcomeHandlers';

function target(): WelcomeTarget {
  return {
    mirror: { sensorContacts: new SensorContactTable(() => 0) } as unknown as RenderMirror,
    clock: { now: () => 0 },
    gameClock: { at: (n: number) => n },
    cutField: { setSeed: () => {}, fieldOpts: null },
    wrecks: { setField: () => {}, apply: () => {}, descriptors: [] },
    shellTiming: { onWelcome: () => {} },
    room: null, webrtcEnabled: false, dataChannelTransport: null, storedPlayerId: null,
    shellEvents: false, serverTickAtWelcome: 0, welcomePerfNow: 0, clockAnchorServerTick: 0, clockAnchorPerfNow: 0,
    anchorInitialised: false, anchorFreshAtMs: 0, inputTick: 0, lastSentInputState: null, lastSentInputAtMs: 0,
    pendingPilotSwapShipId: null, pilotSwapGlidePending: false,
    onPlayerId: () => {}, rekeyOwnShipFromHull: () => {}, tryInitPredWorld: () => {},
  } as unknown as WelcomeTarget;
}

/** A room; returns its welcome handler. */
function join(t: WelcomeTarget): (msg: Record<string, unknown>) => void {
  let handler: ((raw: unknown) => void) | undefined;
  const room = { onMessage: (type: string, cb: (raw: unknown) => void) => { if (type === 'welcome') handler = cb; } } as unknown as Room;
  registerWelcomeHandlers(room, { welcome: t });
  return (msg) => handler!({ type: 'welcome', playerId: 'p1', serverTick: 10, sectorKey: 'a', shipInstanceId: 's1', sensors: true, ...msg });
}

function remember(t: WelcomeTarget): void {
  const memo = t.mirror.sensorContacts!.memory.take(7);
  memo.kind = 'solar';
}

describe('welcome keeps the side\'s structure memory on a pilot swap (S8)', () => {
  it('a second welcome on the same room (pilot swap) keeps the memory', () => {
    const t = target();
    const welcome = join(t);
    welcome({});
    remember(t);
    welcome({ shipInstanceId: 's2', serverTick: 900 }); // picked another ship
    expect(t.mirror.sensorContacts!.memory.structures.size).toBe(1);
  });

  it('the first welcome on a new room wipes it', () => {
    const t = target();
    join(t)({});
    remember(t);
    join(t)({ sectorKey: 'b' }); // a new room
    expect(t.mirror.sensorContacts!.memory.structures.size).toBe(0);
  });

  it('a welcome naming another sector on the same room wipes it', () => {
    const t = target();
    const welcome = join(t);
    welcome({});
    remember(t);
    welcome({ sectorKey: 'b' });
    expect(t.mirror.sensorContacts!.memory.structures.size).toBe(0);
  });
});

describe("welcome carries the side's remembered list (B2.3)", () => {
  const entry = [7, 'solar', 100, 200, 0.5, 40, 1, 1, 0.8, 3];
  it('a welcome with snsMem fills the memory (server list adopted)', () => {
    const t = target();
    join(t)({ snsMem: [3, ...entry] });
    const c = t.mirror.sensorContacts!;
    expect(c.memoryFromServer).toBe(true);
    expect(c.memory.structures.get(7)).toMatchObject({ kind: 'solar', x: 100, y: 200, hpPct: 0.8, seenStamp: 3 });
  });

  it('a welcome without it (older server, switch off) changes nothing', () => {
    const t = target();
    join(t)({});
    expect(t.mirror.sensorContacts!.memoryFromServer).toBe(false);
    join(t)({ sensors: undefined, snsMem: [3, ...entry], sectorKey: 'c' }); // switch off: ignored
    expect(t.mirror.sensorContacts!.memory.structures.size).toBe(0);
  });
});
