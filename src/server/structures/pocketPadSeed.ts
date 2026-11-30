/**
 * Wrap-up W1b — boot seeding of the system's transit pads, moved verbatim
 * out of `TeleporterSubsystem.ts` (size cap; re-exported there).
 */
import { DEFAULT_TELEPORT_RULES } from '../../shared-types/teleport.js';
import { pocketPadPair, POCKET_PAD_OWNER } from '../../core/galaxy/sectorSites.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import type { StructureRecord } from './StructureRegistry.js';
import type { NpcGateSeedHost } from './TeleporterSubsystem.js';

/**
 * Wrap-up W1b — the system's transit pads: home and one other pocket, if
 * this system has a pair at all (`pocketPadPair`, rare by design). Neutral
 * (Traders-owned), free (no charge, no grid), fire when a ship boards, no
 * toll. Each takes the nearest free spot to its ideal centre. Not persisted
 * (NPC-owned): every boot regenerates them.
 */
export function seedPocketPads(h: NpcGateSeedHost, sectorKey: string): void {
  const pair = pocketPadPair(sectorKey);
  if (pair === null) return;
  const half = getStructureKind('pocket_pad').footprint.w / 2;
  const placeNear = (x: number, y: number): StructureRecord | null => {
    for (let ring = 0; ring < 8; ring++) {
      const steps = ring === 0 ? 1 : ring * 8;
      for (let k = 0; k < steps; k++) {
        const t = (k / steps) * Math.PI * 2;
        const cx = Math.round(x + Math.cos(t) * ring * half * 2.5), cy = Math.round(y + Math.sin(t) * ring * half * 2.5);
        let blocked = false;
        for (const r of h.structureRegistry.all()) {
          if (Math.abs(r.x - cx) < half + (r.halfW ?? r.radius) && Math.abs(r.y - cy) < half + (r.halfH ?? r.radius)) { blocked = true; break; }
        }
        if (blocked) continue;
        const id = h.structurePlacement().place(POCKET_PAD_OWNER, 'pocket_pad', cx, cy, { skipAutoConnect: true });
        if (id !== null) return h.structureRegistry.get(id) ?? null;
      }
    }
    return null;
  };
  const a = placeNear(pair.ax, pair.ay);
  const b = a === null ? null : placeNear(pair.bx, pair.by);
  if (a === null || b === null) {
    h.logger.warn({ sectorKey, to: pair.b.id }, 'pocket pads: no free spot; pads skipped');
    if (a !== null) h.structurePlacement().remove(POCKET_PAD_OWNER, a.id);
    h.rebuildStructuresSlice();
    return;
  }
  for (const rec of [a, b]) {
    rec.isConstructed = true;
    rec.constructionProgress = rec.constructionCost;
    rec.tpRules = { ...DEFAULT_TELEPORT_RULES, shipBoards: true };
    h.swarmHealth().delete(rec.id);
  }
  h.teleporters().pair(a, b);
  h.rebuildStructuresSlice();
}

