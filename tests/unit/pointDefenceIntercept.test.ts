/**
 * Point defence stops missiles (owner take 10: "PDCs are effective, they should
 * only let a few through"). A pilot-flown battleship's PDC crews (the real
 * WeaponMountTicker) fire at cruise missiles flying straight in; each round is
 * flown at its real velocity and swept against the missile in the missile's
 * frame, like `PdcRoundSweep`, proximity fuse included. `weave` makes the
 * missiles turn as they come in (a cruise missile steers at its turn rate).
 * Counts, not timings.
 */
import { describe, expect, it } from 'vitest';
import { WeaponMountTicker } from '../../src/server/rooms/WeaponMountTicker';
import type { MissileNearVisitor } from '../../src/server/rooms/MissileSimulation';
import { getShipKind } from '../../src/shared-types/shipKinds';
import { getWeapon, type MissileWeaponDef } from '../../src/core/combat/WeaponCatalogue';
import { SAB_TOTAL_BYTES } from '../../src/shared-types/sabLayout';
import { PD_BURST_RADIUS } from '../../src/core/combat/pointDefence';
import type { ShipState } from '../../src/server/rooms/schema/SectorState';

const CRUISE = getWeapon('cruise-missile') as MissileWeaponDef;
const DT = 1 / 60;

interface M { x: number; y: number; vx: number; vy: number; hp: number; alive: boolean }
interface R { x: number; y: number; vx: number; vy: number; ttl: number }

/** `n` missiles from bearings spread over ±`fan` rad about due east, at
 *  `range` u, flying at the hull centre (weaving ±`weave` rad about that line
 *  when set). Returns how many got through. */
function storm(n: number, range: number, fan: number, weave = 0): { through: number; fired: number; hits: number; bursts: number } {
  const kind = getShipKind('battleship');
  const mounts = kind.mounts;
  const ship = { alive: true, isActive: true, kind: 'battleship', energy: 1e9 } as unknown as ShipState;
  const ms: M[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.PI / 2 + (n === 1 ? 0 : -fan + (2 * fan * i) / (n - 1)); // east = +x
    const x = Math.sin(a) * range, y = -Math.cos(a) * range;
    const d = Math.hypot(x, y);
    ms.push({ x, y, vx: (-x / d) * CRUISE.speed, vy: (-y / d) * CRUISE.speed, hp: CRUISE.interceptHp ?? 1, alive: true });
  }
  const rounds: R[] = [];
  let tick = 0, fired = 0, hits = 0, bursts = 0, through = 0;
  const t = new WeaponMountTicker({
    sabF32: new Float32Array(new ArrayBuffer(SAB_TOTAL_BYTES)),
    playerToSlot: new Map([['p1', 0]]),
    swarmRegistry: { all: () => [], size: () => 0 },
    shipPoseCache: new Map([['p1', { x: 0, y: 0, vx: 0, vy: 0, angle: 0 }]]),
    getActiveShip: () => ship,
    aiController: { getBehaviour: () => undefined },
    swarmHealth: () => new Map(),
    resolveSlotMounts: (k) => k.mounts,
    resolveInstanceMounts: () => mounts,
    resolveInstanceFireMounts: () => mounts,
    currentTick: () => tick,
    visitOrdnance: (v: MissileNearVisitor) => {
      ms.forEach((m, i) => { if (m.alive) v(i, m.x, m.y, m.vx, m.vy, CRUISE.radius, 'raider', (id) => id === 'p1', `missile-${i}`); });
    },
    spawnServerProjectile: (_o, x, y, vx, vy, _d, _r, mt) => { fired++; rounds.push({ x, y, vx, vy, ttl: mt }); },
  });
  const pdc = getWeapon('pdc');
  const rr = pdc.mode === 'projectile' ? pdc.radius : 2;
  for (; tick < 60 * 30 && ms.some((m) => m.alive); tick++) {
    t.tickPlayer();
    // Rounds: swept vs each missile in its frame over this step.
    for (let k = rounds.length - 1; k >= 0; k--) {
      const r = rounds[k]!;
      let hitAt = -1, burstAt = -1, bd = (PD_BURST_RADIUS + CRUISE.radius) ** 2;
      for (let i = 0; i < ms.length; i++) {
        const m = ms[i]!;
        if (!m.alive) continue;
        const px = r.x - m.x, py = r.y - m.y, dx = (r.vx - m.vx) * DT, dy = (r.vy - m.vy) * DT;
        const a = dx * dx + dy * dy;
        const s = a > 0 ? Math.max(0, Math.min(1, -(px * dx + py * dy) / a)) : 0;
        const cx = px + dx * s, cy = py + dy * s, d2 = cx * cx + cy * cy;
        if (d2 <= (rr + CRUISE.radius) ** 2) { hitAt = i; break; }
        // Proximity fuse: burst at the closest pass within PD_BURST_RADIUS.
        if (s < 1 && d2 <= bd) { bd = d2; burstAt = i; }
      }
      r.x += r.vx * DT; r.y += r.vy * DT;
      if (hitAt < 0 && burstAt >= 0) { hitAt = burstAt; bursts++; }
      if (hitAt >= 0) { hits++; const m = ms[hitAt]!; if (--m.hp <= 0) m.alive = false; rounds.splice(k, 1); continue; }
      // A round steps once at birth too (`ProjectilePipeline`): maxTicks + 1 steps.
      if (--r.ttl < 0) rounds.splice(k, 1);
    }
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i]!;
      if (!m.alive) continue;
      if (weave > 0) { // steer at the hull, weaving about that line
        const h = Math.atan2(-m.y, -m.x) + weave * Math.sin(tick * DT * 1.2 + i);
        m.vx = Math.cos(h) * CRUISE.speed; m.vy = Math.sin(h) * CRUISE.speed;
      }
      m.x += m.vx * DT; m.y += m.vy * DT;
      if (Math.hypot(m.x, m.y) < 400) { m.alive = false; through++; } // reached the hull
    }
  }
  return { through, fired, hits, bursts };
}

describe('point defence vs a cruise-missile storm', () => {
  it('a battleship stops a lone cruise missile flying straight in', () => {
    const r = storm(1, 8000, 0);
    expect(r.through).toBe(0);
    expect(r.hits).toBe(CRUISE.interceptHp);
  });

  it('a 20-missile salvo of weaving missiles: proximity bursts catch them, few get through', () => {
    const r = storm(20, 8000, 0.6, 0.4);
    expect(r.bursts, 'proximity bursts damage missiles').toBeGreaterThan(0);
    expect(r.through).toBeLessThanOrEqual(3);
  });

  it('a battleship lets only a few of a 12-missile salvo through', () => {
    const r = storm(12, 8000, 0.6);
    expect(r.through).toBeLessThanOrEqual(3);
  });
});
