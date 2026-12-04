/**
 * Lazy sectors S2 — a sector's "unloaded note": everything the galaxy keeps
 * about a sector with no room (cold sectors C7/C10a), in one serializable
 * shape. Built from a room in ONE place (`coldNoteOf`) and read by both
 * consumers: `ColdSectorSummary` (structure counts per owner, the trade
 * stand-in) and `TeleportBroker` (the sector's teleporters).
 *
 * Every sector save carries the note (`SectorPersistence`), so a server that
 * boots with no rooms can still know each sector as if it had just unloaded
 * (`readColdNote`). A note from a save of another schema or structure
 * catalogue is never used: that sector needs a full hydrate first.
 */
import type { StructureRecord } from '../structures/StructureRegistry.js';
import type { ColdTradeRecord } from '../cargo/tradeNetwork.js';
import { isTeleporterKind } from '../../shared-types/teleport.js';
import { parseOwner } from '../../shared-types/relations.js';
import { stationTaxPerSec } from '../economy/stationTaxes.js';
import { isBroadcastingBase } from '../../shared-types/sensors/baseBroadcast.js';
import { STRUCTURE_KIND_CATALOGUE_VERSION } from '../../shared-types/structureKinds.js';
import { CURRENT_SCHEMA_VERSION, type ColdTeleporter, type SectorColdNote } from './SectorSnapshot.js';

export type { ColdTeleporter, SectorColdNote } from './SectorSnapshot.js';

/** The note of a sector, from its structures and trade record. Allocates
 *  (save cadence and unload only). Holds are left out: the HoldStore rows are
 *  the authority and the stand-in re-reads them at every use. */
export function coldNoteOf(
  structures: Iterable<{ uid?: string; kind: string; owner: string; isConstructed: boolean; broadcastOff?: boolean }>,
  trade: ColdTradeRecord | undefined,
): SectorColdNote {
  const owners = new Map<string, number>();
  const teleporters: ColdTeleporter[] = [];
  const taxes = new Map<string, number>();
  let broadcast: string[] | undefined;
  for (const r of structures) {
    owners.set(r.owner, (owners.get(r.owner) ?? 0) + 1);
    // F2c: an NPC base's built habitats keep paying while the sector is
    // unloaded (a player's need goods the stand-in can't see: none).
    const tax = r.isConstructed ? stationTaxPerSec(r.kind) : 0;
    if (tax > 0 && parseOwner(r.owner).kind === 'npc') taxes.set(r.owner, (taxes.get(r.owner) ?? 0) + tax);
    if (isBroadcastingBase(r.kind, r.broadcastOff)) (broadcast ??= []).push(r.owner); // S9b
    const kind = r.kind as StructureRecord['kind'];
    if (r.uid !== undefined && isTeleporterKind(kind)) {
      teleporters.push({ uid: r.uid, kind, owner: r.owner, isConstructed: r.isConstructed });
    }
  }
  const note: SectorColdNote = { owners: [...owners], teleporters };
  if (taxes.size > 0) note.taxes = [...taxes];
  if (broadcast !== undefined) note.broadcast = broadcast;
  if (trade !== undefined) {
    note.trade = {
      structures: trade.structures.map((r) => {
        const { hold: _h, padHold: _p, ...rest } = r;
        return rest;
      }),
      nets: [...trade.nets].map(([k, v]) => [k, [...v]]),
    };
  }
  return note;
}

/** The note's structure total. */
export function coldNoteStructureCount(note: SectorColdNote): number {
  let n = 0;
  for (const [, c] of note.owners) n += c;
  return n;
}

/** The note's trade record as the stand-in reads it (copies: a stand-in may
 *  write into its records). */
export function coldTradeOfNote(note: SectorColdNote): ColdTradeRecord | undefined {
  if (note.trade === undefined) return undefined;
  return {
    structures: note.trade.structures.map((r) => ({ ...(r as StructureRecord) })),
    nets: new Map(note.trade.nets.map(([k, v]) => [k, [...v]])),
  };
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === 'string');
}

/** A saved note checked for shape (rows are JSON from disk); null when bad. */
export function parseColdNote(raw: unknown): SectorColdNote | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const owners = o['owners'];
  const tps = o['teleporters'];
  if (!Array.isArray(owners) || !Array.isArray(tps)) return null;
  for (const e of owners) {
    if (!Array.isArray(e) || typeof e[0] !== 'string' || typeof e[1] !== 'number' || !(e[1] >= 0)) return null;
  }
  for (const t of tps) {
    if (typeof t !== 'object' || t === null) return null;
    const tp = t as Record<string, unknown>;
    if (typeof tp['uid'] !== 'string' || typeof tp['owner'] !== 'string' || typeof tp['isConstructed'] !== 'boolean') return null;
    if (typeof tp['kind'] !== 'string' || !isTeleporterKind(tp['kind'] as StructureRecord['kind'])) return null;
  }
  const taxes = o['taxes'];
  if (taxes !== undefined) {
    if (!Array.isArray(taxes)) return null;
    for (const e of taxes) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || typeof e[1] !== 'number' || !Number.isFinite(e[1]) || !(e[1] >= 0)) return null;
    }
  }
  const broadcast = o['broadcast'];
  if (broadcast !== undefined && !isStringArray(broadcast)) return null;
  const trade = o['trade'];
  if (trade !== undefined) {
    if (typeof trade !== 'object' || trade === null) return null;
    const tr = trade as Record<string, unknown>;
    const recs = tr['structures'];
    const nets = tr['nets'];
    if (!Array.isArray(recs) || !Array.isArray(nets)) return null;
    for (const r of recs) {
      if (typeof r !== 'object' || r === null) return null;
      const rec = r as Record<string, unknown>;
      if (typeof rec['owner'] !== 'string' || typeof rec['kind'] !== 'string'
        || typeof rec['x'] !== 'number' || typeof rec['y'] !== 'number') return null;
    }
    for (const e of nets) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || !isStringArray(e[1])) return null;
    }
  }
  return raw as SectorColdNote;
}

/**
 * The note in a saved snapshot row, only when the row was written by this
 * schema and this structure catalogue (else the sector must be built and
 * hydrated once: a migration may wipe, refund or reseed). Null when there is
 * no usable note.
 */
export function readColdNote(row: { snapshot: string } | undefined): SectorColdNote | null {
  if (row === undefined) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(row.snapshot);
  } catch {
    return null;
  }
  if (typeof obj !== 'object' || obj === null) return null;
  const o = obj as Record<string, unknown>;
  if (o['schemaVersion'] !== CURRENT_SCHEMA_VERSION) return null;
  if (o['structureCatalogueVersion'] !== STRUCTURE_KIND_CATALOGUE_VERSION) return null;
  return parseColdNote(o['coldNote']);
}
