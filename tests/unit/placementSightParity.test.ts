/**
 * Sensors S11b (#15): "no placing into fog" agrees on both sides. The server
 * lists the placer's eyes from the room (`SensorSubsystem.listOwnerEyes`);
 * the client from its mirror (`placementSightFor`, the S2 shot-fog list).
 * The same world is built on both, and every probe point must get the same
 * `placementRejection` verdict. Fails if either side's eye set, ranges or
 * liveness gates drift (a warping hull, a parked hull, a blueprint, a foe).
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '../../src/core/contracts/IRenderer.js';
import { EyeCircles } from '../../src/core/sensors/placementSight.js';
import { placementRejection } from '../../src/core/structures/placementRules.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../src/shared-types/sabLayout.js';
import { getStructureKind } from '../../src/shared-types/structureKinds.js';
import { SensorSubsystem, type SensorHost, type SensorShipView } from '../../src/server/rooms/SensorSubsystem.js';
import { placementSightFor } from '../../src/client/sensors/sensorShotFog.js';

interface Hull { key: string; owner: string; kind: string; x: number; y: number; active: boolean; warping?: boolean }
interface Building { id: number; owner: string; kind: string; x: number; y: number; built: boolean }

const ME = 'me';
const HULLS: Hull[] = [
  { key: ME, owner: ME, kind: 'scout', x: 0, y: 0, active: true },
  { key: 'hull-parked', owner: ME, kind: 'battleship', x: 12_000, y: 0, active: false },
  { key: 'hull-warping', owner: ME, kind: 'fighter', x: 0, y: 12_000, active: false, warping: true },
  { key: 'foe', owner: 'foe', kind: 'scout', x: -12_000, y: 0, active: true },
];
const BUILDINGS: Building[] = [
  { id: 1, owner: ME, kind: 'solar', x: 0, y: -12_000, built: true },
  { id: 2, owner: ME, kind: 'connector', x: 24_000, y: 24_000, built: false }, // a blueprint is no eye
  { id: 3, owner: 'foe', kind: 'capital', x: -24_000, y: -24_000, built: true },
];

function serverEyes(world: { hulls: Hull[]; buildings: Building[] }, on = true): EyeCircles | null {
  const f = new Float32Array(slotBase(16));
  const pilots = new Map<string, number>(), lingering = new Map<string, number>();
  const ships = new Map<string, SensorShipView>();
  world.hulls.forEach((h, slot) => {
    f[slotBase(slot) + SLOT_X_OFF] = h.x; f[slotBase(slot) + SLOT_Y_OFF] = h.y;
    ships.set(h.key, { alive: true, isActive: h.active, playerId: h.owner, kind: h.kind });
    (h.active ? pilots : lingering).set(h.key, slot);
  });
  const host = {
    playerToSlot: () => pilots,
    getActiveShip: (pid: string) => (pilots.has(pid) ? ships.get(pid) : undefined),
    lingeringSlots: () => lingering,
    ship: (k: string) => ships.get(k),
    swarmRegistry: { all: () => [].values(), get: () => null, getByEntityId: () => null },
    structureRegistry: {
      all: () => world.buildings.map((b) => ({ id: `s${b.id}`, owner: b.owner, kind: b.kind, x: b.x, y: b.y, radius: getStructureKind(b.kind).radius, isConstructed: b.built })).values(),
    },
    patrolFactionOf: () => undefined,
    sabF32: () => f,
    isTravelling: (id: string) => world.hulls.some((h) => h.key === id && h.warping === true),
    now: () => 0,
  } as unknown as SensorHost;
  const eyes = new EyeCircles();
  return new SensorSubsystem(host, on).listOwnerEyes(ME, eyes) ? eyes : null;
}

function clientMirror(world: { hulls: Hull[]; buildings: Building[] }, on = true): RenderMirror {
  const ships = new Map<string, unknown>(), swarm = new Map<number, unknown>(), structures = new Map<number, unknown>();
  for (const h of world.hulls) {
    ships.set(h.key, { x: h.x, y: h.y, kind: h.kind, ownerPlayerId: h.owner, isActive: h.active, ...(h.warping ? { warp: 2 } : {}) });
  }
  for (const b of world.buildings) {
    swarm.set(b.id, { x: b.x, y: b.y, kind: 2, shipKind: b.kind, radius: getStructureKind(b.kind).radius });
    structures.set(b.id, { owner: b.owner, built: b.built });
  }
  return { ships, swarm, structures, localPlayerId: ME, ...(on ? { sensors: true } : {}) } as unknown as RenderMirror;
}

/** Probe points: every eye's centre, just inside and just past its edge on four bearings, and far points. */
function probes(): [number, number][] {
  const out: [number, number][] = [[50_000, 50_000], [-40_000, 3000]];
  const centres: [number, number][] = [...HULLS.map((h): [number, number] => [h.x, h.y]), ...BUILDINGS.map((b): [number, number] => [b.x, b.y])];
  for (const [cx, cy] of centres) {
    out.push([cx, cy]);
    for (let r = 200; r <= 8000; r += 150) out.push([cx + r, cy], [cx, cy + r], [cx - r, cy], [cx, cy - r]);
  }
  return out;
}

describe('placement sight parity (Sensors S11b, #15)', () => {
  const world = { hulls: HULLS, buildings: BUILDINGS };

  it('server and client give every probe point the same verdict', () => {
    const srv = serverEyes(world)!;
    const cli = placementSightFor(clientMirror(world))!;
    expect(srv).not.toBeNull();
    expect(cli).not.toBeNull();
    expect(cli.count).toBe(srv.count);
    expect(srv.count).toBe(3); // my scout, my parked battleship, my built solar
    let inSight = 0, out = 0;
    for (const [x, y] of probes()) {
      const s = placementRejection('connector', x, y, [], null, 0, false, null, srv);
      const c = placementRejection('connector', x, y, [], null, 0, false, null, cli);
      expect(c, `(${x}, ${y})`).toBe(s);
      if (s === null) inSight++; else out++;
    }
    expect(inSight).toBeGreaterThan(20);
    expect(out).toBeGreaterThan(20);
  });

  it('a fresh player with no eyes: both sides allow the first Capital, nothing else', () => {
    const empty = { hulls: HULLS.filter((h) => h.owner !== ME), buildings: BUILDINGS.filter((b) => b.owner !== ME) };
    const srv = serverEyes(empty)!, cli = placementSightFor(clientMirror(empty))!;
    expect([srv.count, cli.count]).toEqual([0, 0]);
    for (const kind of ['capital', 'connector']) {
      expect(placementRejection(kind, 30_000, 0, [], null, 0, false, null, cli)).toBe(placementRejection(kind, 30_000, 0, [], null, 0, false, null, srv));
    }
    expect(placementRejection('capital', 30_000, 0, [], null, 0, false, null, srv)).toBeNull();
    expect(placementRejection('connector', 30_000, 0, [], null, 0, false, null, srv)).toBe('out-of-sight');
  });

  it('switch off: no sight rule on either side', () => {
    expect(serverEyes(world, false)).toBeNull();
    expect(placementSightFor(clientMirror(world, false))).toBeNull();
  });
});
