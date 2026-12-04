/**
 * `createRoomShellHub` (shell-events.md "Who receives a shell"): the room
 * side picks each viewer's centre the way the swarm broadcast does — a
 * spectator's camera view or a warp run's interest point first, else the
 * hull's pose. A spectator with no hull (Command view, a free camera, the
 * trailer's cinematic camera) still sees shells crossing what they look at.
 */
import { describe, it, expect } from 'vitest';
import type { Client } from 'colyseus';
import { createRoomShellHub, type RoomShellHubHost, type ShellViewer } from './ShellEventHub.js';
import type { ProjectileRecord } from './ProjectilePipeline.js';

const TICK = 1_000;

function rec(x: number, y: number): ProjectileRecord {
  return { x, y, vx: 600, vy: 0, ownerId: 'drone-7', birthTick: TICK, damage: 100, radius: 4, maxTicks: 600, weaponId: 'naval_xl', ox: x, oy: y };
}

function room(views: Map<string, { x: number; y: number; half?: number }>, poses: Map<string, { x: number; y: number }>) {
  const sent: { to: string; type: string }[] = [];
  const client = (sessionId: string): Client =>
    ({ sessionId, send: (type: string) => { sent.push({ to: sessionId, type }); } }) as unknown as Client;
  const host: RoomShellHubHost = {
    serverTick: () => TICK,
    snapshotBroadcaster: () => ({ wireOwnerId: (o) => o, ownerWideInInterest: () => false }),
    clients: () => [client('spec'), client('pilot')],
    sessionToPlayer: () => new Map([['spec', 'p-spec'], ['pilot', 'p-pilot']]),
    shipPoseCache: poses,
    getActiveShip: (pid) => (poses.has(pid) ? { kind: 'fighter' } : undefined),
    interestPointOf: (pid) => views.get(pid) ?? null,
    shellViewer: { sessionId: '', playerId: '', x: 0, y: 0, half: 0 } satisfies ShellViewer,
  };
  return { hub: createRoomShellHub(host), salvosTo: (s: string) => sent.filter((m) => m.to === s && m.type === 'shell_salvo').length };
}

describe('createRoomShellHub viewer centre', () => {
  it('a spectator with no hull receives a shell crossing their camera view', () => {
    const { hub, salvosTo } = room(new Map([['p-spec', { x: 500_000, y: 0, half: 4_000 }]]), new Map());
    hub.onSpawn('proj-1', rec(499_000, 0));
    hub.flush();
    expect(salvosTo('spec')).toBe(1);
  });

  it('the view wins over a parked hull far away', () => {
    const { hub, salvosTo } = room(
      new Map([['p-spec', { x: 500_000, y: 0, half: 4_000 }]]),
      new Map([['p-spec', { x: 0, y: 0 }]]),
    );
    hub.onSpawn('proj-1', rec(499_000, 0));
    hub.flush();
    expect(salvosTo('spec')).toBe(1);
  });

  it('a pilot with no view is still centred on their hull', () => {
    const { hub, salvosTo } = room(new Map(), new Map([['p-pilot', { x: 3_000, y: 0 }]]));
    hub.onSpawn('proj-1', rec(0, 0));
    hub.onSpawn('proj-2', rec(500_000, 0));
    hub.flush();
    expect(salvosTo('pilot')).toBe(1);
    expect(salvosTo('spec')).toBe(0);
  });
});
