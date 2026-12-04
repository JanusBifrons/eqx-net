/**
 * Shots from the dark, slice B (docs/architecture/sensors.md): warnings and
 * effects follow the shot. A shot from a shooter my side cannot see LIVE
 * shows nothing until the shot itself is inside one of my side's eyes: no
 * inbound-missile count, chevron or FOCUS glide (L3), no PDC flak puff (L4),
 * no missile explosion, intercept burst, hit spark or shell burst (L5).
 * Mine, my side's and seen shooters' shots are unchanged; switch off:
 * everything is unchanged.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MissileRenderState, ProjectileRenderState, RenderMirror } from '@core/contracts/IRenderer';
import type { SnapshotMessage } from '@shared-types/messages';
import type { ShellSalvo } from '@shared-types/messages/shellEvents';
import { SensorContactTable, encodeContactCode } from '@shared-types/sensors/sensorWire';
import { SENSOR_FADING } from '@shared-types/sensors/spotting';
import { freezeSensorGhosts } from './sensorFogView';
import { inMySight } from './sensorShotFog';
import { focusInbound, makeInboundScan, scanInbound, summariseInbound } from '../hud/inboundMissiles';
import { syncProjectiles } from '../net/SnapshotSyncHelpers';
import { ShellSalvoStore } from '../net/shellSalvoStore';
import {
  applyMissileSnapshot, clearMissileDetonations, holdMissileDetonation, resetMissileDisplayDelay,
} from '../combat/MissileMirror';
import { clearHitSparks } from '../combat/missileHitSparks';
import { resetSwarmTickClock } from '../net/swarmInterpolation';

const fade = (age: number): number => encodeContactCode(SENSOR_FADING, age);

/** 'me' (own fighter at the origin), swarm 1 (enemy drone far south,
 *  FADING), swarm 4 (enemy drone far north, SEEN), swarm 7 (my built
 *  structure far west). */
function world(sensors: boolean): RenderMirror {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me',
    localShipInstanceId: 'inst-me',
    sensors,
    sensorContacts: table,
    frameTimeMs: 1_000,
    ships: new Map<string, unknown>([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm: new Map<number, unknown>([
      [1, { kind: 1, shipKind: 'fighter', x: 0, y: -6000, vx: 0, vy: 0, angle: 0, radius: 10 }],
      [4, { kind: 1, shipKind: 'fighter', x: 0, y: 6000, vx: 0, vy: 0, angle: 0, radius: 10 }],
      [7, { kind: 2, x: -8000, y: 0, vx: 0, vy: 0, angle: 0, radius: 40 }],
    ]),
    structures: new Map<number, unknown>([[7, { owner: 'me', built: true }]]),
    projectiles: new Map<string, ProjectileRenderState>(),
    missiles: new Map<number, MissileRenderState>(),
    localGroups: [],
    localLockedBy: [],
  } as unknown as RenderMirror;
  table.apply([1, fade(2), 4, 0]);
  freezeSensorGhosts(m);
  return m;
}

/** Outside every eye of mine: by the FADING drone's launcher. */
const FAR = { x: 0, y: -5900 };
/** Inside my fighter's eye. */
const NEAR = { x: 0, y: -100 };

/** A missile locked on me, flying north at me. */
function inbound(id: number, x: number, y: number, ownerId: string): MissileRenderState {
  return { id, x, y, vx: 0, vy: 300, angle: 0, ownerId, weaponId: 'heat-seeker', lifePct: 1, atYou: true } as unknown as MissileRenderState;
}

describe('shots from the dark B: the fixture', () => {
  it('FAR is outside my eyes and NEAR inside', () => {
    const m = world(true);
    expect(inMySight(m, FAR.x, FAR.y)).toBe(false);
    expect(inMySight(m, NEAR.x, NEAR.y)).toBe(true);
  });
});

describe('shots from the dark B: inbound missile warning (L3)', () => {
  function glides(m: RenderMirror): number {
    const cam = { glideCameraTo: vi.fn() };
    focusInbound(m, cam);
    return cam.glideCameraTo.mock.calls.length;
  }

  it('a FADING drone\'s missile at me outside my eyes: no count, no chevron source, no FOCUS glide', () => {
    const m = world(true);
    m.missiles!.set(1, inbound(1, FAR.x, FAR.y, 'swarm-1'));
    expect(scanInbound(m, makeInboundScan())).toBe(false);
    expect(summariseInbound(m)).toBeNull();
    expect(glides(m)).toBe(0);
  });

  it('once inside my eyes, all three appear', () => {
    const m = world(true);
    m.missiles!.set(1, inbound(1, NEAR.x, NEAR.y, 'swarm-1'));
    const s = makeInboundScan();
    expect(scanInbound(m, s)).toBe(true);
    expect(s.count).toBe(1);
    expect(summariseInbound(m)).toMatchObject({ count: 1, from: 'S' });
    expect(glides(m)).toBe(1);
  });

  it('a hidden missile is not counted beside a seen one; a seen drone\'s far missile still warns', () => {
    const m = world(true);
    m.missiles!.set(1, inbound(1, FAR.x, FAR.y, 'swarm-1'));
    m.missiles!.set(2, inbound(2, 0, 5900, 'swarm-4'));
    expect(summariseInbound(m)).toMatchObject({ count: 1, from: 'N' });
  });

  it('switch off: the far FADING drone\'s missile warns as before', () => {
    const m = world(false);
    m.missiles!.set(1, inbound(1, FAR.x, FAR.y, 'swarm-1'));
    expect(summariseInbound(m)).toMatchObject({ count: 1, from: 'S' });
    expect(glides(m)).toBe(1);
  });
});

type Proj = NonNullable<SnapshotMessage['projectiles']>[number];
const pdc = (id: string, ownerId: string, x: number, y: number): Proj =>
  ({ id, x, y, vx: 0, vy: 1700, ownerId, weaponId: 'pdc' }) as Proj;

/** The flak puffs queued when these PDC rounds leave the snapshot. */
function puffs(m: RenderMirror, rounds: Proj[]): number[] {
  const seen = new Set<string>();
  syncProjectiles(m, rounds, seen);
  syncProjectiles(m, [], seen);
  return m.pendingPdcFlak ?? [];
}

describe('shots from the dark B: PDC flak puffs (L4)', () => {
  it('a hidden shooter\'s round outside my eyes queues no puff; inside, it does', () => {
    expect(puffs(world(true), [pdc('a', 'swarm-1', FAR.x, FAR.y)])).toEqual([]);
    expect(puffs(world(true), [pdc('a', 'swarm-1', NEAR.x, NEAR.y)])).toEqual([NEAR.x, NEAR.y]);
  });

  it('mine, my structure\'s and a seen drone\'s rounds puff anywhere', () => {
    expect(puffs(world(true), [
      pdc('a', 'me', FAR.x, FAR.y), pdc('b', 'swarm-7', FAR.x, FAR.y), pdc('c', 'swarm-4', FAR.x, FAR.y),
    ])).toEqual([FAR.x, FAR.y, FAR.x, FAR.y, FAR.x, FAR.y]);
  });

  it('switch off: the hidden shooter\'s far round puffs', () => {
    expect(puffs(world(false), [pdc('a', 'swarm-1', FAR.x, FAR.y)])).toEqual([FAR.x, FAR.y]);
  });
});

describe('shots from the dark B: missile explosions and bursts (L5)', () => {
  beforeEach(() => {
    resetSwarmTickClock();
    resetMissileDisplayDelay();
    clearHitSparks();
  });

  /** Detonate missile `id` (owned by `ownerId`, or not in my mirror when
   *  null) at (x, y); returns the explosions queued. */
  function blast(sensors: boolean, ownerId: string | null, x: number, y: number, intercepted = false): number {
    const m = world(sensors);
    if (ownerId !== null) m.missiles!.set(5, inbound(5, x, y, ownerId));
    holdMissileDetonation(m, 5, x, y, 40, 1_000, intercepted);
    const n = m.pendingMissileExplosions?.length ?? 0;
    clearMissileDetonations(m);
    return n;
  }

  it('a hidden missile detonating outside my eyes draws nothing; inside, it does', () => {
    expect(blast(true, 'swarm-1', FAR.x, FAR.y)).toBe(0);
    expect(blast(true, 'swarm-1', FAR.x, FAR.y, true)).toBe(0); // intercept burst
    expect(blast(true, 'swarm-1', NEAR.x, NEAR.y)).toBe(1);
    expect(blast(true, 'swarm-1', NEAR.x, NEAR.y, true)).toBe(1);
  });

  it('a missile I never had fails closed: only inside my eyes', () => {
    expect(blast(true, null, FAR.x, FAR.y)).toBe(0);
    expect(blast(true, null, NEAR.x, NEAR.y)).toBe(1);
  });

  it('mine, my structure\'s and a seen drone\'s explode anywhere; switch off: all do', () => {
    expect(blast(true, 'me', FAR.x, FAR.y)).toBe(1);
    expect(blast(true, 'swarm-7', FAR.x, FAR.y)).toBe(1);
    expect(blast(true, 'swarm-4', FAR.x, FAR.y)).toBe(1);
    expect(blast(false, 'swarm-1', FAR.x, FAR.y)).toBe(1);
    expect(blast(false, null, FAR.x, FAR.y)).toBe(1);
  });

  it('a point-defence hit spark on a hidden missile outside my eyes draws nothing; inside, it does', () => {
    const spark = (sensors: boolean, ownerId: string, x: number, y: number): number => {
      resetMissileDisplayDelay();
      resetSwarmTickClock();
      const m = world(sensors);
      const at = (hp: number): Parameters<typeof applyMissileSnapshot>[0] =>
        [{ id: 5, x, y, vx: 0, vy: 0, angle: 0, angvel: 0, ownerId, weaponId: 'heat-seeker', lifePct: 1, hp }];
      applyMissileSnapshot(at(3), m, 10, 1_000);
      applyMissileSnapshot(at(2), m, 13, 1_050); // one point lost (no tick clock: sparks at once)
      return m.pendingMissileExplosions?.length ?? 0;
    };
    expect(spark(true, 'swarm-1', FAR.x, FAR.y)).toBe(0);
    expect(spark(true, 'swarm-1', NEAR.x, NEAR.y)).toBe(1);
    expect(spark(true, 'me', FAR.x, FAR.y)).toBe(1);
    expect(spark(false, 'swarm-1', FAR.x, FAR.y)).toBe(1);
  });
});

describe('shots from the dark B: naval shell bursts (L5)', () => {
  const salvo = (o: string, x: number, y: number): ShellSalvo => ({
    type: 'shell_salvo', s: 1, o, w: 'naval_xl', t: 1000, n: 120, sh: [['sh-1', x, y, 0, 1800]],
  });

  /** A shell from `o` hits at (x, y); returns the bursts queued once the
   *  display reaches the hit. `pass`: a pass-through kill. */
  function bursts(sensors: boolean, o: string, x: number, y: number, pass = false): number[] {
    const m = world(sensors);
    const st = new ShellSalvoStore();
    st.applySalvo(salvo(o, x, y - 30));
    const out: number[] = [];
    st.applyEnd({ type: 'shell_end', e: [pass ? ['sh-1', 1001, x, y, 0, 1] : ['sh-1', 1001, x, y, 0]] }, out, m);
    st.place(m.projectiles!, 1010, out, m);
    return out;
  }

  it('a hidden shell\'s burst outside my eyes draws nothing; inside, it does', () => {
    expect(bursts(true, 'swarm-1', FAR.x, FAR.y)).toEqual([]);
    expect(bursts(true, 'swarm-1', NEAR.x, NEAR.y).slice(0, 2)).toEqual([NEAR.x, NEAR.y]);
    expect(bursts(true, 'swarm-1', FAR.x, FAR.y, true)).toEqual([]);
    expect(bursts(true, 'swarm-1', NEAR.x, NEAR.y, true).slice(0, 2)).toEqual([NEAR.x, NEAR.y]);
  });

  it('an end for a shell I never had fails closed: only inside my eyes', () => {
    const end = (sensors: boolean, x: number, y: number): number => {
      const out: number[] = [];
      new ShellSalvoStore().applyEnd({ type: 'shell_end', e: [['sh-9', 1001, x, y, 0]] }, out, world(sensors));
      return out.length / 3;
    };
    expect(end(true, FAR.x, FAR.y)).toBe(0);
    expect(end(true, NEAR.x, NEAR.y)).toBe(1);
    expect(end(false, FAR.x, FAR.y)).toBe(1);
  });

  it('mine, my structure\'s and a seen drone\'s shells burst anywhere; switch off: all do', () => {
    for (const o of ['me', 'swarm-7', 'swarm-4']) expect(bursts(true, o, FAR.x, FAR.y)).toHaveLength(3);
    expect(bursts(false, 'swarm-1', FAR.x, FAR.y)).toHaveLength(3);
  });
});
