/**
 * Cold sectors C4 — a disposed sector's AI ships come back in the rebuilt room
 * with the same ids, where they were, with their hull, elite tag and faction.
 * Patrols (re-spawned by their base) are not parked; convoy haulers are (their
 * convoy runs on the cold sector's stand-in, C10a).
 */
import { describe, it, expect } from 'vitest';
import { LivingWorldBotHooks, type LivingWorldBotHooksDeps } from './LivingWorldBotHooks.js';
import { takeParkedBots } from './coldBotPark.js';
import type { SwarmEntityRecord } from '../net/SwarmEntityRegistry.js';
import { SLOT_X_OFF, SLOT_Y_OFF, SLOT_VX_OFF, slotBase } from '../../shared-types/sabLayout.js';

function room(key: string) {
  const registry = new Map<string, SwarmEntityRecord>();
  const health = new Map<string, number>();
  const factions = new Map<string, string>();
  const sab = new Float32Array(64 * 1024);
  let slot = 0;
  const spawned: string[] = [];
  const deps = {
    serverTick: () => 1,
    sectorKey: () => key,
    sabF32: sab,
    swarmHealth: health,
    swarmRegistry: { get: (id: string) => registry.get(id), all: () => registry.values() },
    swarmSpawner: {
      spawnDrone: (s: { id: string; x: number; y: number; vx: number; kind?: string }): boolean => {
        const rec = { id: s.id, entityId: slot + 1, slot: slot++, kind: 1, shipKind: s.kind } as unknown as SwarmEntityRecord;
        registry.set(s.id, rec);
        const b = slotBase(rec.slot);
        sab[b + SLOT_X_OFF] = s.x; sab[b + SLOT_Y_OFF] = s.y; sab[b + SLOT_VX_OFF] = s.vx;
        spawned.push(s.id);
        return true;
      },
    },
    patrols: { attachShip: (id: string, f: string) => { factions.set(id, f); }, factionOf: (id: string) => factions.get(id) },
    extendBroadcastGrace: () => {},
    joinBroadcastGraceTicks: 1,
    broadcastWarpIn: () => {},
    bus: { emit: () => {} },
    testHaulerRaiders: () => 0,
  } as unknown as LivingWorldBotHooksDeps;
  return { hooks: new LivingWorldBotHooks(deps), registry, health, factions, sab, spawned };
}

describe('cold sectors C4: AI ships leave as data', () => {
  it('a cold/warm round trip brings every ship back where it was', () => {
    const a = room('galaxy-c4');
    a.hooks.spawnLivingWorldBot({ botId: 'lwbot-1', kind: 'patrol-fighter', x: 120, y: -40, vx: 3 });
    a.hooks.spawnLivingWorldBot({ botId: 'flagship-0-lead', kind: 'patrol-fighter', x: 900, y: 50, factionId: 'concord' as never });
    a.hooks.spawnLivingWorldBot({ botId: 'elite-2', kind: 'patrol-fighter', x: -300, y: 10 });
    a.registry.get('elite-2')!.elite = { name: 'Vex', maxHealth: 400, bounty: 900 };
    a.health.set('elite-2', 250);
    a.health.set('lwbot-1', 7);
    a.hooks.spawnLivingWorldBot({ botId: 'patrol-base1-0', kind: 'patrol-fighter', x: 0, y: 0 });
    a.hooks.spawnLivingWorldBot({ botId: 'hauler-convoy-3', kind: 'trader-hauler', x: 0, y: 0 });

    expect(a.hooks.parkBots()).toBe(4);

    const b = room('galaxy-c4');
    expect(b.hooks.unparkBots()).toBe(4);
    expect(b.spawned.sort()).toEqual(['elite-2', 'flagship-0-lead', 'hauler-convoy-3', 'lwbot-1']);
    const lw = b.registry.get('lwbot-1')!;
    const base = slotBase(lw.slot);
    expect([b.sab[base + SLOT_X_OFF], b.sab[base + SLOT_Y_OFF], b.sab[base + SLOT_VX_OFF]]).toEqual([120, -40, 3]);
    expect(b.health.get('lwbot-1')).toBe(7);
    expect(b.registry.get('elite-2')!.elite).toEqual({ name: 'Vex', maxHealth: 400, bounty: 900 });
    expect(b.health.get('elite-2')).toBe(250);
    expect(b.factions.get('flagship-0-lead')).toBe('concord');
  });

  it('the park is taken once; another key never sees it', () => {
    const a = room('galaxy-c4b');
    a.hooks.spawnLivingWorldBot({ botId: 'rbot-nexus', kind: 'patrol-fighter', x: 1, y: 2 });
    a.hooks.parkBots();
    expect(room('galaxy-other').hooks.unparkBots()).toBe(0);
    expect(room('galaxy-c4b').hooks.unparkBots()).toBe(1);
    expect(takeParkedBots('galaxy-c4b')).toEqual([]);
  });
});
