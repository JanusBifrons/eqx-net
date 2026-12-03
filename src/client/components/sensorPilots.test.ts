import { describe, expect, it } from 'vitest';
import type { ShipRenderState } from '@core/contracts/render/ShipRenderState';
import { mergePilots, sensorPilots } from './sensorPilots';

const ship = (o: Partial<ShipRenderState>): ShipRenderState => ({ x: 0, y: 0, angle: 0, vx: 0, vy: 0, ...o });

describe('pilots on your sensors (deals D3b)', () => {
  it('lists named pilots by owner, once each, never me or an NPC', () => {
    const ships = new Map<string, ShipRenderState>([
      ['me', ship({ displayName: 'Me' })],
      ['p-ann', ship({ displayName: 'Ann' })],
      ['hull-9', ship({ displayName: 'Ann', ownerPlayerId: 'p-ann' })],
      ['hull-7', ship({ displayName: 'Bo', ownerPlayerId: 'p-bo' })],
      ['npc:traders:b1', ship({ displayName: 'Trader' })],
      ['p-anon', ship({ displayName: '' })],
      ['p-raw', ship({})],
    ]);
    expect(sensorPilots({ ships }, 'me')).toEqual([{ id: 'p-ann', name: 'Ann' }, { id: 'p-bo', name: 'Bo' }]);
    expect(sensorPilots(undefined, 'me')).toEqual([]);
  });

  it('keeps the Factions page names first and adds only new sensor pilots', () => {
    expect(mergePilots([{ id: 'a', name: 'A' }], [{ id: 'a', name: 'A2' }, { id: 'b', name: 'B' }]))
      .toEqual([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  });
});
