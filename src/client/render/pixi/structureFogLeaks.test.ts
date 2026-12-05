/**
 * Sensors S8: a remembered enemy base must read as remembered, not live.
 * Everything a structure carries besides its body is gated by the same fog
 * (`structureFog` / `LiveStructureView`): never seen = nothing drawn;
 * remembered = greyed and dimmed (deck paint, plates) or not drawn at all
 * (cables, fence beams, walls, range rings, aim lines, gate lights: live
 * state); seen = live. Before the fix the connector web, the deck plates and
 * the deck paint drew every enemy structure live whatever the fog said, so
 * a base out of sight still showed its full, current outline.
 * Guide: docs/architecture/sensors.md "S8 structure memory".
 */
import { describe, expect, it } from 'vitest';
import { Container, Graphics } from 'pixi.js';
import type { DeckPlatesMirror, RenderMirror, StructureRenderState, SwarmRenderState } from '../../../core/contracts/IRenderer.js';
import { plateCentreWorldInto } from '../../../core/hex/plates.js';
import { buildStructureLattice } from '../../../core/structures/structureLattice.js';
import { getStructureKind } from '../../../shared-types/structureKinds.js';
import { FOG_GHOST, FOG_HIDDEN, FOG_LIVE, STALE_STRUCTURE_ALPHA, STALE_STRUCTURE_TINT } from '../../../shared-types/sensors/sensorFog.js';
import { SensorContactTable, encodeContactCode } from '../../../shared-types/sensors/sensorWire.js';
import { SENSOR_FADING } from '../../../shared-types/sensors/spotting.js';
import { freezeSensorGhosts } from '../../sensors/sensorFogView.js';
import { LiveStructureView } from '../../sensors/liveStructures.js';
import { ConnectorRenderer } from './ConnectorRenderer.js';
import { StructureDeckPlates, deckPlateContext, deckPlateGhostContext } from './structureDeckPlates.js';
import { STALE_PLATE_ALPHA } from './staleStructureLook.js';

/** An enemy citadel (fenced, turrets, cables) far from my lone fighter. */
function enemyBase(n = 120): { m: RenderMirror; table: SensorContactTable; ids: number[] } {
  const lat = buildStructureLattice({ n, seed: 7, fence: true });
  const swarm = new Map<number, SwarmRenderState>();
  const structures = new Map<number, StructureRenderState>();
  const ids: number[] = [];
  lat.placements.forEach((p, i) => {
    swarm.set(i + 1, {
      x: p.x, y: p.y, vx: 0, vy: 0, angle: ((p.rot ?? 0) * Math.PI) / 180, angvel: 0,
      prevX: p.x, prevY: p.y, prevAngle: 0, prevArrivalMs: 0, latestArrivalMs: 0, poseRing: [], ringHead: 0,
      radius: getStructureKind(p.kind).radius, kind: 2, shipKind: p.kind, sleeping: true, lastUpdateTick: 0,
    } as SwarmRenderState);
    // Broadcast off: a broadcasting main building is never fogged (S9); this base hides whole.
    structures.set(i + 1, { owner: 'npc:pirates:zz', powered: true, netPower: 50, connTo: [], built: true, buildPct: 1, deconstructPct: 0, wallActive: true, broadcastOff: true } as StructureRenderState);
    ids.push(i + 1);
  });
  for (const [a, b] of lat.edges) {
    structures.get(a + 1)!.connTo.push(b + 1);
    structures.get(b + 1)!.connTo.push(a + 1);
  }
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me', sensors: true, sensorContacts: table,
    ships: new Map([['me', { x: 900_000, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm, structures, localGroups: [], localLockedBy: [],
  } as unknown as RenderMirror;
  return { m, table, ids };
}

/** One received sensor list naming every id with `code` (0 = SEEN). */
function beat(m: RenderMirror, table: SensorContactTable, ids: number[], code: number | null): void {
  const wire: number[] = [];
  if (code !== null) for (const id of ids) wire.push(id, code);
  table.apply(wire);
  freezeSensorGhosts(m);
}

describe('sensors S8: the connector web draws only live structures', () => {
  it('never seen: no cables, beams, walls or range rings', () => {
    const { m } = enemyBase();
    const r = new ConnectorRenderer();
    r.update(m, 0.2, 0);
    expect(r.staticStructuresDrawn).toBe(0);
    expect(r.builtTurretRangeCount).toBe(0);
  });

  it('remembered (seen, then lost): still none of its live lines', () => {
    const { m, table, ids } = enemyBase();
    beat(m, table, ids, 0);
    beat(m, table, ids, encodeContactCode(SENSOR_FADING, 1));
    beat(m, table, ids, null); // GONE: drawn only from memory now
    expect(table.memory.structures.size).toBe(ids.length);
    const r = new ConnectorRenderer();
    r.update(m, 0.2, 0);
    expect(r.staticStructuresDrawn).toBe(0);
    expect(r.builtTurretRangeCount).toBe(0);
  });

  it('seen: the web draws live; sensors off: as before', () => {
    const { m, table, ids } = enemyBase();
    beat(m, table, ids, 0);
    const r = new ConnectorRenderer();
    r.update(m, 0.2, 0);
    expect(r.staticStructuresDrawn).toBeGreaterThan(0);
    expect(r.builtTurretRangeCount).toBeGreaterThan(0);
    const off = enemyBase().m;
    (off as { sensors: boolean }).sensors = false;
    const r2 = new ConnectorRenderer();
    r2.update(off, 0.2, 0);
    expect(r2.staticStructuresDrawn).toBe(r.staticStructuresDrawn);
  });

  it('a half-seen base: no edge to a structure that is not drawn live', () => {
    const { m, table, ids } = enemyBase();
    const seen = ids.filter((id) => id % 2 === 0);
    beat(m, table, seen, 0);
    const view = new LiveStructureView().of(m)!;
    expect(view.size).toBe(seen.length);
    for (const id of ids) expect(view.has(id)).toBe(id % 2 === 0);
  });
});

describe('sensors S8: deck paint and plates follow the fog', () => {
  const plates = (version: number): DeckPlatesMirror => ({ version, count: 1, ij: new Int32Array([0, 0]) });
  const plateOf = (c: Container): Graphics => c.children.find((ch): ch is Graphics => ch instanceof Graphics && ch.label === 'deckPlate')!;
  const pt = { x: 0, y: 0 };
  plateCentreWorldInto(0, 0, pt);

  function frame(deck: StructureDeckPlates, anchorFog: number, turretFog: number): void {
    deck.sync(plates(1));
    deck.note(1, 'connector', pt.x, pt.y, 0, false, anchorFog as typeof FOG_LIVE);
    deck.note(2, 'missile_turret', pt.x + 300, pt.y, 0, false, turretFog as typeof FOG_LIVE);
    deck.sync(plates(1)); // next frame applies what was noted
  }

  it('never seen: no plate, no paint', () => {
    const ship = new Container();
    const deck = new StructureDeckPlates(ship, 'plain');
    frame(deck, FOG_HIDDEN, FOG_HIDDEN);
    expect(plateOf(ship).visible).toBe(false);
    expect(deck.zones!.graphicsOf(2)).toBeUndefined();
  });

  it('remembered: plate on the light-grey ghost art, paint greyed and dimmed', () => {
    const ship = new Container();
    const deck = new StructureDeckPlates(ship, 'plain');
    frame(deck, FOG_GHOST, FOG_GHOST);
    const p = plateOf(ship);
    expect(p.visible).toBe(true);
    expect(p.alpha).toBe(STALE_PLATE_ALPHA);
    expect(p.context).toBe(deckPlateGhostContext());
    expect(p.tint).toBe(0xffffff); // a tint of the dark steel went near-black
    const z = deck.zones!.graphicsOf(2)!;
    expect(z.alpha).toBe(STALE_STRUCTURE_ALPHA);
    expect(z.tint).toBe(STALE_STRUCTURE_TINT);
  });

  it('seen: live; and back to live after a remembered spell', () => {
    const ship = new Container();
    const deck = new StructureDeckPlates(ship, 'plain');
    frame(deck, FOG_GHOST, FOG_GHOST);
    frame(deck, FOG_LIVE, FOG_LIVE);
    const p = plateOf(ship);
    expect(p.visible).toBe(true);
    expect(p.alpha).toBe(1);
    expect(p.context).toBe(deckPlateContext());
    expect(deck.zones!.graphicsOf(2)!.alpha).toBe(1);
  });
});
