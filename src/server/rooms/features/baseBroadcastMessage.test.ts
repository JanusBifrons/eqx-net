/**
 * Sensors S9: the Broadcast switch on a base's main building. Changed by the
 * owner only, on the main building only (`set_base_broadcast`, zod-strict);
 * saved with the structure and restored (a late joiner reads it from the
 * room-state row, `broadcastOff`). Guide: docs/architecture/sensors.md
 * "S9 capital broadcast".
 */
import { describe, expect, it } from 'vitest';
import type { Client } from 'colyseus';
import type { Logger } from 'pino';
import { ClientMessageSchema, SetBaseBroadcastSchema } from '../../../shared-types/messages.js';
import type { StructureRecord } from '../../structures/StructureRegistry.js';
import { registerStructureSettingMessages, type StructureSettingMessageHost } from './structureSettingMessages.js';
import { SectorPersistence, type PersistableStructure } from '../SectorPersistence.js';
import type { SectorSnapshotPayload, SectorSnapshotStructure } from '../SectorSnapshot.js';
import { applySavedStructureFields } from '../savedStructureFields.js';

const OWNER = 'player-1';
const rec = (id: string, kind: string): StructureRecord =>
  ({ id, owner: OWNER, kind, x: 0, y: 0, radius: 100, isConstructed: true, constructionProgress: 1, minerals: 0, storedPower: 0, level: 1 }) as unknown as StructureRecord;

function setup(): { cap: StructureRecord; bay: StructureRecord; send: (s: string, raw: unknown) => void; rebuilds: () => number } {
  const cap = rec('cap', 'capital');
  const bay = rec('bay', 'cargo_bay');
  const registry = new Map([[cap.id, cap], [bay.id, bay]]);
  const ids = new Map<number, string>([[42, cap.id], [43, bay.id]]);
  const handlers = new Map<string, (client: Client, raw: unknown) => void>();
  let rebuilds = 0;
  const host: StructureSettingMessageHost = {
    onMessage: (type, fn) => { handlers.set(type, fn); },
    malformed: { record: () => {} },
    sessionToPlayer: () => new Map([['sess-owner', OWNER], ['sess-other', 'player-2']]),
    swarmRegistry: { getByEntityId: (eid: number) => (ids.has(eid) ? { id: ids.get(eid)! } : undefined) } as never,
    structureRegistry: { get: (id: string) => registry.get(id) },
    sectorKey: () => null,
    production: () => ({ setRecipe: () => false }) as never,
    storage: () => ({ flushDirty: () => {}, refine: () => 0 }) as never,
    rebuildStructuresSlice: () => { rebuilds++; },
    ownShipKey: () => undefined,
    structureGrid: () => ({ setSwitchedOn: () => false, setThrottle: () => false }),
  };
  registerStructureSettingMessages(host);
  const fn = handlers.get('set_base_broadcast')!;
  return { cap, bay, send: (sessionId, raw) => fn({ sessionId } as Client, raw), rebuilds: () => rebuilds };
}

describe('sensors S9: set_base_broadcast', () => {
  it('the schema is strict and in the client message union', () => {
    const ok = { type: 'set_base_broadcast', entityId: 42, on: false };
    expect(SetBaseBroadcastSchema.safeParse(ok).success).toBe(true);
    expect(ClientMessageSchema.safeParse(ok).success).toBe(true);
    expect(SetBaseBroadcastSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(SetBaseBroadcastSchema.safeParse({ ...ok, on: 'no' }).success).toBe(false);
  });

  it('on by default; the owner turns it off and on; others and other buildings are no-ops', () => {
    const t = setup();
    expect(t.cap.broadcastOff).toBeUndefined();
    t.send('sess-other', { type: 'set_base_broadcast', entityId: 42, on: false });
    expect(t.cap.broadcastOff).toBeUndefined();
    t.send('sess-owner', { type: 'set_base_broadcast', entityId: 43, on: false });
    expect(t.bay.broadcastOff).toBeUndefined();
    expect(t.rebuilds()).toBe(0);
    t.send('sess-owner', { type: 'set_base_broadcast', entityId: 42, on: false });
    expect(t.cap.broadcastOff).toBe(true);
    t.send('sess-owner', { type: 'set_base_broadcast', entityId: 42, on: false }); // no change
    expect(t.rebuilds()).toBe(1);
    t.send('sess-owner', { type: 'set_base_broadcast', entityId: 42, on: true });
    expect(t.cap.broadcastOff).toBeUndefined();
    expect(t.rebuilds()).toBe(2);
    t.send('sess-owner', { type: 'set_base_broadcast', entityId: 42 }); // malformed: dropped
    expect(t.rebuilds()).toBe(2);
  });

  it('survives save and restore', () => {
    const t = setup();
    t.send('sess-owner', { type: 'set_base_broadcast', entityId: 42, on: false });
    let stored: { snapshot: string; created_at: number } | undefined;
    let restored: readonly SectorSnapshotStructure[] = [];
    const persistence = new SectorPersistence({
      sectorKey: () => 'galaxy-sol',
      sabF32: new Float32Array(64),
      swarmRegistry: { all: () => [], has: () => false },
      swarmHealth: new Map([[t.cap.id, 100], [t.bay.id, 100]]),
      structures: () => [t.cap as PersistableStructure, t.bay as PersistableStructure],
      restoreStructures: (rows) => { restored = rows; },
      scrapEntities: () => [],
      restoreScrap: () => undefined,
      lingeringHulls: () => [],
      restoreLingeringHulls: () => undefined,
      saveRow: (_key: string, payload: SectorSnapshotPayload) => { stored = { snapshot: JSON.stringify(payload), created_at: 0 }; },
      loadRow: () => stored,
      logger: { info: () => undefined, warn: () => undefined } as unknown as Logger,
    } as never);
    persistence.persist();
    persistence.hydrate();
    expect(restored.filter((r) => r.broadcastOff === true).length).toBe(1);
    const fresh = rec('cap2', 'capital');
    const noop = { restore: () => {}, restorePad: () => {}, restoreSlot: () => {} };
    applySavedStructureFields(fresh, restored.find((r) => r.kind === 'capital')!, noop as never);
    expect(fresh.broadcastOff).toBe(true);
    const bayFresh = rec('bay2', 'cargo_bay');
    applySavedStructureFields(bayFresh, restored.find((r) => r.kind === 'cargo_bay')!, noop as never);
    expect(bayFresh.broadcastOff).toBeUndefined();
  });
});
