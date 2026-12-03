/**
 * The one apply of a saved `structures[]` row's fields onto a placed record
 * (cold sectors C5a). Shared by the player restore (`SectorSnapshotRestore`)
 * and the NPC base seeder's saved path (`NpcBaseSubsystem.seed`), so a field
 * added to the save comes back for both. Health is the caller's (it lives in
 * `swarmHealth`), as is placement and the grid.
 */
import { GOOD_IDS, type GoodId } from '../../shared-types/goods.js';
import { MAX_FREIGHT_ORDERS } from '../../shared-types/messages/cargoMessages.js';
import { PackedItemSchema } from '../../shared-types/items.js';
import { isRecipeId } from '../../shared-types/recipes.js';
import { isNpcOwner } from '../../shared-types/relations.js';
import { MAX_BUILD_COUNT } from '../../shared-types/production.js';
import { TeleportRulesSchema, TeleportTollSchema, isTeleporterKind } from '../../shared-types/teleport.js';
import { normalizeStructureThrottle } from '../../shared-types/structurePower.js';
import { parseSavedDoor } from '../../core/structures/gateLogic.js';
import { restoreRecipeQueue } from '../structures/productionQueue.js';
import type { StorageService } from '../cargo/StorageService.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import type { SectorSnapshotStructure } from './SectorSnapshot.js';

/** Overlay row `r` onto the placed `rec`, then its holds-table row and slot. */
export function applySavedStructureFields(
  rec: StructureRecord,
  r: SectorSnapshotStructure,
  storage: Pick<StorageService, 'restore' | 'restorePad' | 'restoreSlot'>,
): void {
  rec.isConstructed = r.isConstructed;
  rec.constructionProgress = r.constructionProgress;
  rec.minerals = r.minerals;
  rec.storedPower = r.storedPower;
  // Phase 4 (Leveling & XP, WS-B4) — restore the persisted level (default
  // 1 for a pre-v6 / un-levelled row). The hydrated HP below is the
  // persisted (already-leveled) value, so no re-seed is needed.
  rec.level = r.level ?? 1;
  if (r.gateAccess !== undefined) rec.gateAccess = r.gateAccess;
  // Door-power slice 12: a gate door comes back frozen where it was.
  const door = parseSavedDoor(r.doorPos, r.doorClip);
  if (door) rec.doorRestore = door;
  if (r.switchedOff === true) rec.switchedOff = true;
  if (r.packOutput === true) rec.packOutput = true;
  if (r.unpacking !== undefined) {
    const list = r.unpacking.flatMap((p) => { const c = PackedItemSchema.safeParse(p); return c.success ? [c.data] : []; });
    if (list.length > 0) {
      rec.unpacking = list;
      if (r.unpackProgress !== undefined && r.unpackProgress > 0) rec.unpackProgress = r.unpackProgress;
    }
  }
  const throttle = normalizeStructureThrottle(r.throttle);
  if (throttle !== undefined) rec.throttle = throttle;
  // v4 T1 — a teleporter's partner, rules, charge and pad hold survive a restart.
  if (isTeleporterKind(rec.kind)) {
    const t = r.teleport;
    // A seeded link teleporter (`npcLink`) finds its twin afresh (`findLinkTwin`):
    // a saved partner uid goes stale when the twin base reseeds elsewhere.
    // A rule-breaking saved pair is dropped once all pads are back (roles R3, `dropUnreachableSavedPairs`).
    if (rec.npcLink === undefined && t?.partner && typeof t.partner.uid === 'string' && typeof t.partner.sectorKey === 'string') rec.tpPartner = { ...t.partner };
    const rules = TeleportRulesSchema.safeParse(t?.rules);
    if (rules.success) rec.tpRules = rules.data;
    if (typeof t?.charge === 'number' && Number.isFinite(t.charge) && t.charge > 0) rec.tpCharge = t.charge;
    const toll = TeleportTollSchema.safeParse(t?.toll);
    if (toll.success && toll.data.per1000 > 0) rec.tpToll = toll.data;
    storage.restorePad(rec);
  }
  // P2b — the owner's recipe choice and a cycle in progress survive a restart.
  if (r.recipe !== undefined && isRecipeId(r.recipe)) rec.recipe = r.recipe;
  if (Number.isInteger(r.prodCount) && r.prodCount! >= 0) rec.prodCount = Math.min(r.prodCount!, MAX_BUILD_COUNT); // job 2E
  restoreRecipeQueue(rec, r.prodQueue, r.prodQueueRepeat); // B4
  if (r.prepaid === true) rec.prepaid = true;
  // T4b — a Freight Dock's standing orders survive a restart.
  if (r.freightOrders) {
    const ok = r.freightOrders.filter((o) => (GOOD_IDS as readonly string[]).includes(o.good) && (o.mode === 'import' || o.mode === 'export') && o.level > 0);
    if (ok.length > 0) rec.freightOrders = ok.map((o) => ({ good: o.good as GoodId, mode: o.mode, level: Math.floor(o.level) })).slice(0, MAX_FREIGHT_ORDERS);
  }
  if (r.acceptAutoUnload === false) rec.acceptAutoUnload = false; // cargo pods 14c
  if (typeof r.packedQuality === 'number') rec.packedQuality = r.packedQuality;
  if (typeof r.originBase === 'string' && isNpcOwner(r.originBase)) rec.originBase = r.originBase; // 4E S6
  if (r.prodLoaded === true) {
    rec.prodLoaded = true;
    rec.prodProgress = r.prodProgress ?? 0;
    if (r.prodChunk) { const c = PackedItemSchema.safeParse(r.prodChunk); if (c.success) rec.prodChunk = c.data; }
  }
  // Living World P1a-2 — overlay the fresher holds-table payload (bank +
  // deposited goods) keyed by the structure's stable uid.
  storage.restore(rec);
  // P2b — a processor's loaded blueprint comes back into its slot.
  storage.restoreSlot(rec);
}
