/**
 * Sensors S10 draw: a remembered base cluster whose buildings you have not
 * spotted one by one is ONE blip (world, edge radar, one Contacts row); a
 * building spotted (S8) breaks it out. A remembered blip is forgotten once an
 * eye of yours covers its spot and the base is gone or changed owner.
 * Guide: docs/architecture/sensors.md "S10 base blips".
 */
import { describe, expect, it } from 'vitest';
import { Container } from 'pixi.js';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { STRUCTURE_KINDS_LIST } from '@shared-types/structureKinds';
import { SensorContactTable, encodeContactCode, type SensorWire } from '@shared-types/sensors/sensorWire';
import { SENSOR_FADING } from '@shared-types/sensors/spotting';
import { BASE_SIZE_LARGE, BASE_SIZE_SMALL } from '@shared-types/sensors/baseCluster';
import { BASE_MAIN_BUILDING_KIND } from '@shared-types/sensors/baseBroadcast';
import { shipSenses } from '@core/sensors/kindSenses';
import { freezeSensorGhosts } from './sensorFogView';
import { buildContactRows } from '../components/contactRows';
import { FarZoomIcons } from '../render/pixi/FarZoomIcons';
import { BASE_BLIP_COLOUR } from '../render/pixi/baseBlips';
import { TacticalFogLayer } from '../render/tacticalFog';
import { BASE_BLIP_PX, baseBlipChip } from './baseBlipView';

// Not the main building: that one broadcasts (S9) and is known to every side.
const KIND = STRUCTURE_KINDS_LIST.find((k) => k.id !== BASE_MAIN_BUILDING_KIND)!.id;
const OWNER = 'npc:robots:b7';
const EYE = shipSenses('fighter').eye;
const FAR = EYE * 50;

/** Me in a fighter at the origin; two buildings of base b7 far out. */
function world(sensors = true): { m: RenderMirror; table: SensorContactTable; clock: { t: number } } {
  const clock = { t: 0 };
  const table = new SensorContactTable(() => clock.t);
  const m = {
    localPlayerId: 'me',
    sensors,
    sensorContacts: table,
    ships: new Map<string, unknown>([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm: new Map<number, unknown>([
      [10, { kind: 2, shipKind: KIND, x: FAR, y: 0, vx: 0, vy: 0, angle: 0, radius: 40 }],
      [11, { kind: 2, shipKind: KIND, x: FAR + 500, y: 0, vx: 0, vy: 0, angle: 0, radius: 40 }],
    ]),
    structures: new Map<number, unknown>([
      [10, { owner: OWNER, built: true, buildPct: 1, powered: true }],
      [11, { owner: OWNER, built: true, buildPct: 1, powered: true }],
    ]),
    localGroups: [],
    localLockedBy: [],
  } as unknown as RenderMirror;
  return { m, table, clock };
}
const blip = (code = 0, x = FAR + 250, size = BASE_SIZE_LARGE): SensorWire => [[OWNER, code, x, 0, size]];
function beat(m: RenderMirror, table: SensorContactTable, wire: SensorWire): void {
  table.apply(wire);
  freezeSensorGhosts(m);
}
const shown = (t: SensorContactTable): number => {
  let n = 0;
  for (const b of t.baseMemory.blips.values()) if (b.shown) n++;
  return n;
};
function sprites(): Map<string, Container> {
  const s = new Map<string, Container>();
  for (const id of [10, 11]) s.set(`swarm-${id}`, new Container());
  return s;
}

describe('sensors S10: which blips draw', () => {
  it('a known cluster with no building spotted is one blip; a building spotted breaks it out', () => {
    const { m, table } = world();
    beat(m, table, blip());
    expect(shown(table)).toBe(1);
    beat(m, table, [10, 0, ...blip()]);
    expect(shown(table)).toBe(0); // building 10 is seen: the buildings stand for the base
    beat(m, table, blip(encodeContactCode(SENSOR_FADING, 1)));
    expect(shown(table)).toBe(0); // building 10 is remembered (S8)
  });

  it('kept after it leaves the list; forgotten once an eye covers the spot and the base is gone', () => {
    const { m, table } = world();
    beat(m, table, blip());
    beat(m, table, []);
    expect(table.baseMemory.blips.size).toBe(1); // remembered, unseen
    m.structures!.clear(); m.swarm!.clear(); // destroyed out of sight
    beat(m, table, []);
    expect(table.baseMemory.blips.size).toBe(1); // no eye on the spot: still drawn
    m.ships.get('me')!.x = FAR + 250; // fly there
    beat(m, table, []);
    expect(table.baseMemory.blips.size).toBe(0);
    expect(table.baseMemory.list).toHaveLength(0); // the dense list follows
  });

  it('changed owner counts as gone; a base that still stands is kept under an eye', () => {
    const { m, table } = world();
    beat(m, table, blip());
    beat(m, table, []);
    m.ships.get('me')!.x = FAR + 250;
    beat(m, table, []);
    expect(table.baseMemory.blips.size).toBe(1); // still there (its buildings exist)
    for (const r of m.structures!.values()) (r as { owner: string }).owner = 'npc:traders:b2';
    beat(m, table, []);
    expect(table.baseMemory.blips.size).toBe(0);
  });

  it('a cluster on my side is forgotten', () => {
    const { m, table } = world();
    beat(m, table, [['me', 0, 5, 5, BASE_SIZE_SMALL]]);
    expect(table.baseMemory.blips.size).toBe(0);
  });
});

describe('sensors S10: the Contacts row', () => {
  it('one "Base · large" row with "seen Ns ago" instead of its never-seen buildings', () => {
    const { m, table, clock } = world();
    beat(m, table, blip());
    let rows = buildContactRows(m, null, []);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe('Base · large');
    expect(rows[0]!.type).toBe('structure');
    expect(rows[0]!.sensor).toBe('SEEN');
    expect(rows[0]!.dist).toBe(FAR + 250);
    clock.t = 5000;
    beat(m, table, []);
    clock.t = 17_000;
    rows = buildContactRows(m, null, []);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sensor).toBe('seen 17s ago');
    beat(m, table, [10, 0, ...blip()]);
    rows = buildContactRows(m, null, []);
    expect(rows.map((r) => r.name).filter((n) => n.startsWith('Base'))).toHaveLength(0);
  });

  it('Command view: my hull is parked (keyed by its instance id), and the row still lists, ranged from that hull', () => {
    const { m, table } = world();
    // Command view: the flown hull leaves my playerId key and is parked under its instance id.
    const hull = m.ships.get('me')!;
    m.ships.delete('me');
    m.ships.set('inst-1', { ...hull, x: 100, ownerPlayerId: 'me', isActive: false } as typeof hull);
    beat(m, table, blip());
    const rows = buildContactRows(m, null, []);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe('Base · large');
    expect(rows[0]!.dist).toBe(FAR + 150);
  });

  it('chip wording', () => {
    expect(baseBlipChip(true, 0, 0)).toBe('SEEN');
    expect(baseBlipChip(false, 1000, 4500)).toBe('seen 3s ago');
    expect(baseBlipChip(false, 0, 125_000)).toBe('seen 2m ago');
  });
});

describe('sensors S10: the world blip (FarZoomIcons.baseBlips)', () => {
  it('draws one blip at the cluster, sized by class, constant on screen; gone once broken out', () => {
    const { m, table } = world();
    beat(m, table, blip());
    const icons = new FarZoomIcons();
    const s = sprites();
    icons.update(m, s, 0.01);
    expect(icons.baseBlips.count).toBe(1);
    const g = icons.baseBlips.debugBlip(OWNER)!;
    expect(g.x).toBe(FAR + 250);
    expect(g.scale.x).toBeCloseTo(BASE_BLIP_PX[BASE_SIZE_LARGE]! / 0.01 / 100);
    // 60 still frames build nothing new.
    for (let i = 0; i < 60; i++) icons.update(m, s, 0.01);
    expect(icons.baseBlips.built).toBe(1);
    beat(m, table, [10, 0, ...blip()]);
    icons.update(m, s, 0.01);
    expect(icons.baseBlips.count).toBe(0);
  });

  it('the ring is 2–3 px on screen at any zoom and every size, brighter than the radar structure grey; remembered is dimmer', () => {
    const { m, table } = world();
    const icons = new FarZoomIcons();
    const s = sprites();
    for (const size of [BASE_SIZE_SMALL, BASE_SIZE_LARGE]) {
      beat(m, table, blip(0, FAR + 250, size));
      for (const zoom of [0.004, 0.04, 0.3]) {
        icons.update(m, s, zoom);
        const px = icons.baseBlips.ringScreenPx(OWNER, zoom);
        expect(px).toBeGreaterThanOrEqual(2);
        expect(px).toBeLessThanOrEqual(3);
      }
    }
    expect(icons.baseBlips.built).toBe(2); // rebuilt once, for the new size class only
    const lum = (c: number): number => 0.2126 * ((c >> 16) & 255) + 0.7152 * ((c >> 8) & 255) + 0.0722 * (c & 255);
    const radarGrey = 0x9ab4dd, radarAlpha = 0.9;
    const g = icons.baseBlips.debugBlip(OWNER)!;
    expect(lum(BASE_BLIP_COLOUR) * g.alpha).toBeGreaterThan(lum(radarGrey) * radarAlpha);
    const live = g.alpha;
    beat(m, table, []); // off the list: remembered
    icons.update(m, s, 0.04);
    expect(icons.baseBlips.debugBlip(OWNER)!.alpha).toBeLessThan(live * 0.7);
  });

  it('draws over the Command-view fog: a far base is always in fog, so under the wash it read at ~40 % (real game, 2026-12-03)', () => {
    const scene = new Container();
    const icons = new FarZoomIcons();
    scene.addChild(icons.baseBlips.container); // where the scene layers first put it
    const fog = new TacticalFogLayer(scene); // the overlays come after
    icons.baseBlips.attachAbove(scene);
    const at = scene.children.indexOf(icons.baseBlips.container);
    const washes = scene.children.filter((c) => c.blendMode === 'multiply');
    expect(fog.visible).toBe(false);
    expect(washes.length).toBe(2);
    for (const w of washes) expect(at).toBeGreaterThan(scene.children.indexOf(w));
    expect(scene.children.filter((c) => c === icons.baseBlips.container).length).toBe(1);
  });

  it('switch off: nothing', () => {
    const { m, table } = world(false);
    table.apply(blip());
    const icons = new FarZoomIcons();
    icons.update(m, sprites(), 0.01);
    expect(icons.baseBlips.count).toBe(0);
  });
});

describe('sensors S10c: a known main building replaces the ring', () => {
  // Owner pick 2026-12-04 ("Main building replaces ring"): a broadcasting main
  // building (KNOWN, S9) counts as a spotted building of its base. Base b7 is
  // far out (radar range only); building 12 is its main building.
  function withMain(): ReturnType<typeof world> {
    const w = world();
    w.m.swarm!.set(12, { kind: 2, shipKind: BASE_MAIN_BUILDING_KIND, x: FAR + 250, y: 0, vx: 0, vy: 0, angle: 0, radius: 60 } as never);
    w.m.structures!.set(12, { owner: OWNER, built: true, buildPct: 1, powered: true } as never);
    return w;
  }
  const names = (m: RenderMirror): string[] => buildContactRows(m, null, []).map((r) => r.name);

  it('broadcasting: no ring and no "Base" row, even on a list that does not carry it yet', () => {
    const { m, table } = withMain();
    beat(m, table, blip()); // only the cluster blip: the main building is known from the room state
    expect(shown(table)).toBe(0);
    expect(names(m).filter((n) => n.startsWith('Base'))).toHaveLength(0);
    const icons = new FarZoomIcons();
    icons.update(m, sprites(), 0.01);
    expect(icons.baseBlips.count).toBe(0);
    beat(m, table, [12, 0, ...blip()]); // as the server sends it: SEEN for every side
    expect(shown(table)).toBe(0);
    expect(names(m)).toHaveLength(1); // the main building alone
  });

  it('a main building with its broadcast off keeps today\'s ring', () => {
    const { m, table } = withMain();
    (m.structures!.get(12) as { broadcastOff?: boolean }).broadcastOff = true;
    beat(m, table, blip());
    expect(shown(table)).toBe(1);
  });

  it('turned off later: remembered (S8) it still stands for the base; never on my list, the ring comes back', () => {
    const a = withMain();
    beat(a.m, a.table, [12, 0, ...blip()]);
    (a.m.structures!.get(12) as { broadcastOff?: boolean }).broadcastOff = true;
    beat(a.m, a.table, [12, encodeContactCode(SENSOR_FADING, 1), ...blip()]);
    expect(shown(a.table)).toBe(0); // remembered like any spotted building
    const b = withMain();
    beat(b.m, b.table, blip());
    (b.m.structures!.get(12) as { broadcastOff?: boolean }).broadcastOff = true;
    beat(b.m, b.table, blip());
    expect(shown(b.table)).toBe(1);
  });

  it('main building destroyed: the rest of the base is a ring again', () => {
    const { m, table } = withMain();
    beat(m, table, [12, 0, ...blip()]);
    m.structures!.delete(12); m.swarm!.delete(12); // died while known (seen): S8 forgets it
    beat(m, table, blip());
    expect(shown(table)).toBe(1);
  });
});
