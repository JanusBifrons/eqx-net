/**
 * The flagship director's save row (`allegiance_director_state`, abstract:
 * no poses for fleets), moved out of `FlagshipDirector.ts` (at its cap).
 */
import { z } from 'zod';
import { isShipKindId, type ShipKindId } from '../../shared-types/shipKinds.js';
import type { FleetPush } from './fleetPush.js';
import type { RaidPartyState } from './raidParties.js';

/** One fleet as persisted (abstract: no poses, no ids). `factionId` was
 *  appended with per-power fleets: an older save has none, and its fleet is
 *  dropped (each power spawns fresh at home). */
export interface FleetState {
  sectorKey: string;
  pocketId: string;
  kind: ShipKindId;
  name: string;
  moves: number;
  escorts: ShipKindId[];
  factionId?: string;
  /** F3 S4: the fleet was lost in play and stays lost (no capital
   *  shipyard). Its other fields are kept for the record only. */
  lost?: true;
  /** F4 M6: a running push order (`fleetPush.ts`). */
  push?: FleetPush;
}
/** F6 R2: raid parties ride in the same row (optional: older saves have none). */
export interface FlagshipStatePayload { version: number; fleets: FleetState[]; parties?: RaidPartyState[] }
export const FLAGSHIP_STATE_VERSION = 1;

const ShipKindSchema = z.string().refine(isShipKindId).transform((k) => k as ShipKindId);
/** The persisted row (tolerant: unknown keys pass, `factionId` optional). */
const FlagshipStateSchema = z.object({
  version: z.number(),
  fleets: z.array(z.object({
    sectorKey: z.string(),
    pocketId: z.string(),
    kind: ShipKindSchema,
    name: z.string(),
    moves: z.number(),
    escorts: z.array(ShipKindSchema),
    factionId: z.string().optional(),
    lost: z.literal(true).optional(),
    push: z.object({ target: z.string(), untilMs: z.number(), arrived: z.boolean() }).optional(),
  })),
  parties: z.array(z.object({
    band: z.string(),
    ships: z.array(z.object({ id: z.string(), kind: ShipKindSchema, quality: z.number().optional() })),
    sectorKey: z.string(),
    home: z.string(),
    goal: z.string(),
    phase: z.enum(['out', 'hold', 'home', 'docked']),
    heldAtMs: z.number().optional(),
    x: z.number(),
    y: z.number(),
  })).optional(),
});

/** Validate a persisted payload; null when malformed or another version. */
export function parseFlagshipState(raw: unknown): FlagshipStatePayload | null {
  const r = FlagshipStateSchema.safeParse(raw);
  return r.success && r.data.version === FLAGSHIP_STATE_VERSION ? r.data : null;
}
