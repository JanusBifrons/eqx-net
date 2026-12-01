/**
 * Storage reach rules (moved out of StorageService.ts): how close a ship must
 * be to storage to hover-deposit, and to install, repair or open cargo.
 */
import { DOCK_DEPOSIT_RANGE, hasCraneBay, onStructureCraneBay } from '../../core/articulation/rigCatalogue.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { CAPITAL_KEEP_RADIUS } from '../../shared-types/structureKinds/capitalFortress.js';
import { STRUCTURE_B_SHAPES_LIVE } from '../../shared-types/structureKinds/outline.js';
import { isFreightDockKind } from '../../shared-types/structureKinds/production.js';

/** Hold within this distance of your own hover drop-off to deposit. */
export const DEPOSIT_RANGE = 400;
/** The Capital's drop zone (structure shapes SCAP): its keep is solid out to
 *  ~575 u, so a ship hovers in the yard inside the ring wall, within
 *  `DEPOSIT_RANGE` of the keep's corners (~975 u from the centre; the wall
 *  starts at ~1151 u). Ships fly in through the three gates. */
export const CAPITAL_DEPOSIT_RANGE = Math.ceil(CAPITAL_KEEP_RADIUS + DEPOSIT_RANGE);
/** Reach around storage of `kindId` (hover deposit; with the crane bay,
 *  `nearStorage` for module install, cargo access, repair): a freight dock's
 *  covers its whole landing pad
 *  (`DOCK_DEPOSIT_RANGE`, rigCatalogue.ts); the Capital's covers its yard
 *  (`CAPITAL_DEPOSIT_RANGE`); other storage uses `DEPOSIT_RANGE`. */
export function depositRangeOf(kindId: string): number {
  if (kindId === 'capital' && STRUCTURE_B_SHAPES_LIVE.has('capital')) return CAPITAL_DEPOSIT_RANGE;
  return isFreightDockKind(kindId) ? Math.max(DEPOSIT_RANGE, DOCK_DEPOSIT_RANGE) : DEPOSIT_RANGE;
}
/** Is world point (x, y) "at" structure `rec` for install, repair and
 *  cargo reach? Within its `depositRangeOf` circle, or on its own crane bay
 *  (`onStructureCraneBay`: a freight dock's pad). Not the deposit
 *  rule: hover deposit stays `takesHoverDeposit` + `depositRangeOf`. Alloc-free. */
export function nearStorage(rec: Pick<StructureRecord, 'kind' | 'x' | 'y' | 'rot' | 'mirror'>, x: number, y: number): boolean {
  const r = depositRangeOf(rec.kind);
  if ((rec.x - x) ** 2 + (rec.y - y) ** 2 <= r * r) return true;
  return onStructureCraneBay(rec.kind, rec.x, rec.y, rec.rot ?? 0, x, y, rec.mirror);
}
/** Does storage of `kindId` take the hover deposit (hold within
 *  `depositRangeOf` for `DEPOSIT_DWELL_TICKS`)? A kind with a crane bay
 *  (`hasCraneBay`: the freight docks) unloads only a ship parked
 *  on one of its bays; other storage (the Capital, Cargo Bay, Storage Vault) takes the
 *  hover deposit (structure-shapes S9: the Capital lost its crane bay). */
export function takesHoverDeposit(kindId: string): boolean {
  return !hasCraneBay(kindId);
}
/** Hold position this long (60 Hz ticks) to deposit — 2 s. */
export const DEPOSIT_DWELL_TICKS = 120;
