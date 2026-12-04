import { describe, it, expect } from 'vitest';
import { perfRoomOptions } from './perfRooms.js';
import { perfSceneById } from '../../shared-types/perf/perfScenes.js';
import { resolveSectorConfig } from '../galaxy/GalaxyRegistry.js';
import { wreckField, hullsInChunk, wreckFieldHullFracture } from '../../core/terrain/wreckFieldLayout.js';
import { chunkOf } from '../../core/terrain/fieldLayout.js';
import { wreckPieceGeometry } from '../../core/destruction/wreckPieces.js';
import { FIELD_LIVE_CAP } from './wreckFifos.js';
import { hullPieceCounts, worstRing } from '../../core/terrain/wreckFieldTestKit.js';
import type { WreckFieldRoomOpts } from './WreckFieldSource.js';
import { DECK_BASES_OPTS, DECK_BASES_SPECS } from './testRooms/deckBasesRoom.js';
import { rigTerminalBay } from './scenarioLayouts.js';
import { FREIGHT_TERMINAL_HAULER_BAYS } from '../../shared-types/perf/dockScenes.js';

describe('perfRoomOptions', () => {
  it('galaxy-field gets the live sector cut field; EQX_SCENE_GALAXY_FIELD=0 leaves it off', () => {
    const scene = perfSceneById('galaxy-field')!;
    const on = perfRoomOptions(scene, {});
    expect(on['cutField']).toEqual(resolveSectorConfig('sol-prime').cutField);
    expect(on['cutField']).toBeDefined();
    expect(perfRoomOptions(scene, { EQX_SCENE_GALAXY_FIELD: '0' })['cutField']).toBeUndefined();
  });

  it('EQX_SCENE_SENSORS=1 turns the sensors switch on in a perf room (testMode); default off', () => {
    const scene = perfSceneById('fleet-fight')!;
    expect(perfRoomOptions(scene, {})['sensors']).toBeUndefined();
    expect(perfRoomOptions(scene, { EQX_SCENE_SENSORS: '0' })['sensors']).toBeUndefined();
    const on = perfRoomOptions(scene, { EQX_SCENE_SENSORS: '1' });
    expect(on['sensors']).toBe(true);
    expect(on['testMode']).toBe(true);
  });

  it('a scene without galaxyField keeps its own room options', () => {
    const scene = perfSceneById('cut-field')!;
    const o = perfRoomOptions(scene, {});
    expect(o['cutField']).toEqual({ seed: 'look' });
    expect(o['perfFixedLoad']).toBe(true);
  });

  it('wreck-field scenes: EQX_SCENE_WRECK_FIELD=0 leaves the field off', () => {
    for (const id of ['wreck-field', 'wreck-field-far']) {
      const scene = perfSceneById(id)!;
      expect(perfRoomOptions(scene, {})['wreckField']).toBeDefined();
      expect(perfRoomOptions(scene, { EQX_SCENE_WRECK_FIELD: '0' })['wreckField']).toBeUndefined();
    }
    expect(perfRoomOptions(perfSceneById('cut-field')!, { EQX_SCENE_WRECK_FIELD: '0' })['cutField']).toEqual({ seed: 'look' });
  });

  it('wreck-field scenes: the pilot loads the worst ring of their wreckField, under the field cap', () => {
    for (const id of ['wreck-field', 'wreck-field-far']) {
      const scene = perfSceneById(id)!;
      const wf = perfRoomOptions(scene, {})['wreckField'] as WreckFieldRoomOpts;
      const field = wreckField({ ...wf });
      const { cx, cy } = chunkOf(scene.spawn.x, scene.spawn.y);
      let pieces = 0;
      for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
        for (const h of hullsInChunk(field, cx + dx, cy + dy)) pieces += wreckPieceGeometry(wreckFieldHullFracture(h)).length;
      }
      const worst = worstRing(field, hullPieceCounts(field));
      expect(pieces, `${id}: live pieces in the pilot's 5 x 5 ring`).toBe(worst.pieces);
      expect({ cx, cy }).toEqual({ cx: worst.cx, cy: worst.cy });
      expect(pieces).toBeLessThanOrEqual(FIELD_LIVE_CAP);
      for (const h of field.hulls) expect(Math.hypot(h.x - scene.spawn.x, h.y - scene.spawn.y), `${id}: spawn clear of ${h.kindId}`).toBeGreaterThan(h.footprint);
    }
  });
  it('deck-bases: the deck-bases room pair; the row arm is gone (every room is a deck room)', () => {
    const deck = perfSceneById('deck-bases')!;
    expect(deck).toBeDefined();
    expect(perfSceneById('deck-bases-rows')).toBeUndefined();
    const on = perfRoomOptions(deck, {});
    expect('deck' in on).toBe(false);
    expect(on['testMode']).toBe(true);
    expect(on['npcBases']).toEqual(DECK_BASES_SPECS);
    expect(on['persistSector']).toBe(false);
    expect(deck.spawn).toEqual({ x: DECK_BASES_OPTS.defaultSpawnX, y: DECK_BASES_OPTS.defaultSpawnY });
  });

  it('base-flow: the room gets the working base and its rocks from scenarioLayouts', () => {
    const o = perfRoomOptions(perfSceneById('base-flow')!, {});
    const kinds = (o['prebuiltStructures'] as { kind: string }[]).map((p) => p.kind);
    expect(kinds.filter((k) => k === 'miner')).toHaveLength(4);
    expect(o['scenarioAsteroids']).toHaveLength(4);
    expect(o['testMode']).toBe(true);
  });

  it('freight-terminal: the rig-terminal Capital and terminal, haulers on bays 2 and 4; EQX_SCENE_TERMINAL=0 drops the terminal', () => {
    const scene = perfSceneById('freight-terminal')!;
    const kinds = (o: Record<string, unknown>): string[] => (o['prebuiltStructures'] as { kind: string }[]).map((p) => p.kind);
    expect(kinds(perfRoomOptions(scene, {}))).toEqual(['capital', 'freight_terminal']);
    expect(kinds(perfRoomOptions(scene, { EQX_SCENE_TERMINAL: '0' }))).toEqual(['capital']);
    [2, 4].forEach((bay, i) => {
      const at = rigTerminalBay(bay);
      expect(Math.abs(FREIGHT_TERMINAL_HAULER_BAYS[i]!.x - at.x)).toBeLessThan(1);
      expect(Math.abs(FREIGHT_TERMINAL_HAULER_BAYS[i]!.y - at.y)).toBeLessThan(1);
    });
  });
});
