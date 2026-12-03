/**
 * Sensors S8 in the world: an unseen enemy structure's live sprite is hidden
 * (its key joins the fog set, so hits and death blasts stay hidden) and its
 * remembered snapshot is drawn stale; a never-seen one draws nothing; own and
 * seen structures are untouched. Guide: docs/architecture/sensors.md
 * "S8 structure memory".
 */
import { describe, expect, it } from 'vitest';
import { Container } from 'pixi.js';
import type { RenderMirror } from '../../../core/contracts/IRenderer.js';
import { STRUCTURE_KINDS_LIST } from '../../../shared-types/structureKinds.js';
import { STALE_GHOST_ALPHA } from './staleStructureLook.js';
import { SensorContactTable, encodeContactCode } from '../../../shared-types/sensors/sensorWire.js';
import { SENSOR_FADING } from '../../../shared-types/sensors/spotting.js';
import { freezeSensorGhosts } from '../../sensors/sensorFogView.js';
import { FarZoomIcons } from './FarZoomIcons.js';

// Not the main building: a broadcasting one is never fogged (S9).
const KIND = STRUCTURE_KINDS_LIST.find((k) => k.id !== 'capital')!.id;

function world(sensors: boolean): { m: RenderMirror; table: SensorContactTable; sprites: Map<string, Container> } {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me', sensors, sensorContacts: table,
    ships: new Map(),
    swarm: new Map<number, unknown>([
      [10, { kind: 2, shipKind: KIND, x: 90000, y: 0, angle: 0.5, radius: 40 }],
      [20, { kind: 2, shipKind: KIND, x: 100, y: 0, angle: 0, radius: 40 }],
      [30, { kind: 2, shipKind: KIND, x: -90000, y: 0, angle: 0, radius: 40 }],
    ]),
    structures: new Map<number, unknown>([
      [10, { owner: 'enemy', built: true, buildPct: 1, powered: true }],
      [20, { owner: 'me', built: true, buildPct: 1, powered: true }],
      [30, { owner: 'enemy', built: false, buildPct: 0.3, powered: false }],
    ]),
    localGroups: [], localLockedBy: [],
  } as unknown as RenderMirror;
  const sprites = new Map<string, Container>();
  for (const id of [10, 20, 30]) { const c = new Container(); c.visible = true; sprites.set(`swarm-${id}`, c); }
  return { m, table, sprites };
}

describe('sensors S8: structure fog in FarZoomIcons + the stale layer', () => {
  it('seen then lost: live sprite hidden, stale image drawn; never seen: nothing; own: live', () => {
    const { m, table, sprites } = world(true);
    table.apply([10, 0]);
    freezeSensorGhosts(m);
    const icons = new FarZoomIcons();
    icons.update(m, sprites, 1);
    expect(icons.hidByFog('swarm-10')).toBe(false);
    expect(icons.hidByFog('swarm-30')).toBe(true);
    expect(sprites.get('swarm-30')!.visible).toBe(false);
    expect(icons.structureGhosts.count).toBe(0);

    table.apply([10, encodeContactCode(SENSOR_FADING, 1)]);
    freezeSensorGhosts(m);
    icons.update(m, sprites, 1);
    expect(icons.hidByFog('swarm-10')).toBe(true);
    expect(sprites.get('swarm-10')!.visible).toBe(false);
    expect(icons.hidByFog('swarm-20')).toBe(false);
    expect(sprites.get('swarm-20')!.visible).toBe(true);
    expect(icons.structureGhosts.count).toBe(1);
    const g = icons.structureGhosts.container.children[0];
    expect(g.alpha).toBe(STALE_GHOST_ALPHA);
    expect(g.tint).toBe(0xffffff); // repainted grey, not a multiply tint (near-black on dark steel)
    expect(g.x).toBe(90000);
    expect(g.rotation).toBe(-0.5);
    // Seen again: the stale image goes.
    table.apply([10, 0]);
    freezeSensorGhosts(m);
    icons.update(m, sprites, 1);
    expect(icons.structureGhosts.count).toBe(0);
    expect(icons.structureGhosts.container.children.length).toBe(0);
    icons.destroy();
  });

  it('switch off: no structure fogged, nothing stale drawn', () => {
    const { m, table, sprites } = world(false);
    table.apply([10, encodeContactCode(SENSOR_FADING, 1)]);
    freezeSensorGhosts(m);
    const icons = new FarZoomIcons();
    icons.update(m, sprites, 1);
    for (const id of [10, 20, 30]) {
      expect(icons.hidByFog(`swarm-${id}`)).toBe(false);
      expect(sprites.get(`swarm-${id}`)!.visible).toBe(true);
    }
    expect(icons.structureGhosts.count).toBe(0);
    icons.destroy();
  });
});
