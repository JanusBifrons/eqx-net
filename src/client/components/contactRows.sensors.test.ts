/**
 * Sensors B2.6: Contacts names the owner of a remembered (stale) structure
 * from the side's memory when its room-state row is hidden (B2.2), and keeps
 * listing a remembered structure with no swarm entry until the server's list
 * drops it. Non-capital kind (a Turret). Guide: docs/architecture/sensors.md
 * "B2.6 owner on remembered buildings".
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { SensorContactTable } from '@shared-types/sensors/sensorWire';
import { buildContactRows } from './contactRows';

const REACHES = [{ id: 'guns', reach: 5000 }];
/** One remembered entry: [id, kind, x, y, angle, radius, built, buildPct, hpPct, seenStamp]. */
const entry = (id: number, x: number): Array<number | string> => [id, 'turret', x, 0, 0, 30, 1, 1, 1, 2];

function mirror(table: SensorContactTable, swarm: Map<number, unknown>, structures: Map<number, unknown>): RenderMirror {
  return {
    localPlayerId: 'me', sensors: true, sensorContacts: table,
    ships: new Map<string, unknown>([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter', ownerPlayerId: 'me', isActive: true }]]),
    swarm, structures, localGroups: [], localLockedBy: [],
  } as unknown as RenderMirror;
}

describe('sensors B2.6: Contacts and the remembered owner', () => {
  it('a stale structure with no row shows the remembered faction, not "Unknown"', () => {
    const table = new SensorContactTable(() => 0);
    table.adoptMemory([3, ...entry(10, 2000), ...entry(11, 2100), [0, 1, 'npc:traders:hub-1', 'Traders base', 'rival', 'Rival']]);
    const swarm = new Map<number, unknown>([
      [10, { kind: 2, shipKind: 'turret', x: 2000, y: 0, vx: 0, vy: 0, angle: 0, radius: 30 }], // frozen entry, row hidden
      [11, { kind: 2, shipKind: 'turret', x: 2100, y: 0, vx: 0, vy: 0, angle: 0, radius: 30 }],
    ]);
    const rows = new Map(buildContactRows(mirror(table, swarm, new Map()), 'guns', REACHES).map((r) => [r.key, r]));
    expect(rows.get('s:10')!.faction).toBe('Traders');
    expect(rows.get('s:11')!.faction).toBe('Rival'); // another player's: their display name
    // A row present wins (live owner).
    const withRow = buildContactRows(mirror(table, swarm, new Map<number, unknown>([[10, { owner: 'rival', ownerName: 'Rival', built: true }]])), 'guns', REACHES);
    expect(withRow.find((r) => r.key === 's:10')!.faction).toBe('Rival');
  });

  it('a remembered structure with no swarm entry is listed stale at its remembered spot until the list drops it', () => {
    const table = new SensorContactTable(() => 0);
    table.adoptMemory([3, ...entry(10, 2000), [0, 'npc:traders:hub-1', 'Traders base']]);
    const m = mirror(table, new Map(), new Map()); // its destroy arrived: entry gone; its side has not learned yet
    const rows = buildContactRows(m, 'guns', REACHES);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 's:10', type: 'structure', name: 'Turret', faction: 'Traders', dist: 2000, hostile: false });
    table.adoptMemory([4]); // the side learned of the death
    expect(buildContactRows(m, 'guns', REACHES)).toHaveLength(0);
  });

  it('an old-format list (no owner table) still lists the stale structure, owner "Unknown"; switch off lists nothing from memory', () => {
    const table = new SensorContactTable(() => 0);
    table.adoptMemory([3, ...entry(10, 2000)]);
    const m = mirror(table, new Map(), new Map());
    expect(buildContactRows(m, 'guns', REACHES).map((r) => r.faction)).toEqual(['Unknown']);
    (m as { sensors: boolean }).sensors = false;
    expect(buildContactRows(m, 'guns', REACHES)).toHaveLength(0);
  });
});
