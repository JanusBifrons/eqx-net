/**
 * Structure break-up T1: the server death path (`onDeath` → `breakUpWreck` →
 * `spawnWreck`, hit tracking included) takes any `WreckSource`, not only a
 * ship kind. Plain mocks, no room, no worker.
 */
import { describe, expect, it } from 'vitest';
import { CapitalWreckSubsystem, type WreckPieceSpawn } from './CapitalWreckSubsystem.js';
import type { CapitalWreckDeps } from './capitalWreckTypes.js';
import { ROCK_WRECK_PARENT_KIND, rockWreckSource, shipWreckSource, type WreckSource } from '../../core/destruction/wreckSource.js';
import { getShipKind, type ShipKindId } from '../../shared-types/shipKinds.js';
import { isWreckDescriptor, wreckAimToU16 } from '../../shared-types/messages/wreckDescriptor.js';
import { deathAim } from './wreckBreakUp.js';

function make(sourceOf: (id: string) => ShipKindId | WreckSource | null, mountAnglesOf?: CapitalWreckDeps['mountAnglesOf']) {
  const spawned: WreckPieceSpawn[] = [];
  const live = new Set<string>();
  const deps: CapitalWreckDeps = {
    serverTick: () => 1000,
    wreckKindOf: sourceOf,
    positionOf: (id) => (id === 'attacker' ? { x: 5000, y: 0 } : null),
    spawnPiece: (s) => { spawned.push(s); live.add(s.id); return true; },
    removePiece: (id) => { live.delete(id); },
    isLive: (id) => live.has(id),
    pieceAngle: () => 0,
    kickPiece: () => {},
    impulsePiece: () => {},
    ...(mountAnglesOf !== undefined ? { mountAnglesOf } : {}),
  };
  const sys = new CapitalWreckSubsystem(deps);
  sys.forcedSeed = 11;
  return { sys, spawned };
}

const pose = { x: 100, y: -50, vx: 0, vy: 0, angle: 0.4, angvel: 0 };

describe('breakUpWreck: any wreck source', () => {
  it('breaks a non-ship source (a rock) through onDeath into pieces', () => {
    const src = rockWreckSource({ id: 'rock-7', shape: 7, r: 300 });
    const { sys, spawned } = make((id) => (id === 'thing' ? src : null));
    sys.noteHit('thing', 'attacker', 400, 120, -40);
    let despawns = 0;
    const out = sys.onDeath('thing', src, pose, src.maxHull, () => { despawns++; });
    expect(out.vaporised).toBe(false);
    expect(out.pieces).toBeGreaterThan(1);
    expect(spawned).toHaveLength(out.pieces);
    expect(despawns).toBe(1);
    for (const p of spawned) expect(p.parentShipKind).toBeUndefined();
    const [desc] = sys.descriptors();
    expect(desc?.parentKind).toBe(ROCK_WRECK_PARENT_KIND);
    expect(desc?.rock?.id).toBe('rock-7');
    expect(sys.lastHit('thing')).toBeNull(); // the hit record was consumed
  });

  it('a ship kind and its WreckSource break identically', () => {
    const a = make(() => 'battleship');
    const b = make(() => shipWreckSource('battleship'));
    for (const { sys } of [a, b]) sys.noteHit('cap', 'attacker', 2000, 120, 40);
    const na = a.sys.onDeath('cap', 'battleship', pose, 10_000).pieces;
    const nb = b.sys.onDeath('cap', shipWreckSource('battleship'), pose, 10_000).pieces;
    expect(nb).toBe(na);
    expect(b.spawned).toEqual(a.spawned);
    expect(b.sys.descriptors()).toEqual(a.sys.descriptors());
  });
});

describe('the guns keep their last aim (owner pick: barrels freeze where they pointed)', () => {
  function aimOf(kind: ShipKindId, angles: ArrayLike<number> | undefined) {
    // The ticker's angles are read BEFORE the dying body is despawned (that clears them).
    const { sys } = make(() => kind, (id) => (id === 'cap' ? angles : undefined));
    sys.noteHit('cap', 'attacker', 2000, 120, 40);
    sys.onDeath('cap', kind, pose, 10_000);
    return sys.descriptors()[0];
  }

  it('a capital wreck carries each mount\'s death aim as u16, in catalogue mount order', () => {
    const n = getShipKind('heavy-cruiser').mounts!.length;
    const angles = new Float32Array(n);
    for (let i = 0; i < n; i++) angles[i] = ((i % 5) - 2) * 0.4;
    const d = aimOf('heavy-cruiser', angles);
    expect(d?.aim).toEqual(Array.from(angles, wreckAimToU16));
    expect(isWreckDescriptor(d)).toBe(true);
  });

  it('guns all at rest, no angles known, or a kind whose pieces carry no guns: no aim', () => {
    const n = getShipKind('heavy-cruiser').mounts!.length;
    expect(aimOf('heavy-cruiser', new Float32Array(n))?.aim).toBeUndefined();
    expect(aimOf('heavy-cruiser', undefined)?.aim).toBeUndefined();
    expect(deathAim({ d: { mountAnglesOf: () => [1, 1, 1] } } as never, 'x', 'fighter')).toBeUndefined();
  });
});
