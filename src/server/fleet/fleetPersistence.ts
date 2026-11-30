/**
 * RTS slice 9 — what an AI-flown ship keeps across a server restart, and the
 * hydrate-side validators for it.
 *
 * Persisted (in the sector snapshot, beside each lingering hull): the standing
 * MODE with its data (guard post / patrol route / escort id / retreat point),
 * the STANCE, and SQUAD membership (`squads[]`: id, owner, leader, members,
 * squad mode, formation `shape`: formations F2b; absent or unknown = the
 * default, so an older save loads as a wedge). The Course (move / stop / salvage) and the Target
 * (attack) are NOT persisted: each is a one-off the owner gave at a moment that has passed, and an
 * entity id does not survive a restart (a saved Target could name an unrelated new entity).
 *
 * Every field is OPTIONAL in the snapshot (additive, no schema-version bump):
 * a snapshot written before slice 9 hydrates with default orders. Hydrate
 * re-validates every entry here (zod) and drops what fails; the subsystem
 * then re-checks ownership and escort targets like a live `set_mode`.
 */
import { z } from 'zod';
import { FleetFormationShapeSchema, FleetModeSchema, FleetStanceSchema } from '../../shared-types/messages/clientMessages.js';
import {
  FLEET_ROUTE_MAX, type FleetFormationShape, type FleetMode, type FleetStance,
} from '../../shared-types/messages/fleetStatusMessages.js';
import type { FleetModeData } from './fleetShipOrders.js';

/** Saved mode parameters (the `set_mode` fields that describe a standing job). */
export interface FleetSavedModeData {
  x?: number;
  y?: number;
  route?: Array<[number, number]>;
  escortId?: string;
}

/** One AI-flown ship's standing job. */
export interface FleetSavedShip {
  mode?: FleetMode;
  modeData?: FleetSavedModeData;
  stance?: FleetStance;
  /** The squad it belonged to (informational: `squads[]` is the authority). */
  squadId?: string;
}

/** One squad. */
export interface FleetSavedSquad {
  id: string;
  ownerId: string;
  leaderId: string;
  memberIds: string[];
  /** The squad-wide standing mode, when one was given. */
  mode?: FleetMode;
  modeData?: FleetSavedModeData;
  /** The formation its followers hold (formations F2b); absent = the default. */
  shape?: FleetFormationShape;
}

const Finite = z.number().refine(Number.isFinite);
const Id = z.string().min(1).max(64);

const ModeDataSchema = z.object({
  x: Finite.optional(),
  y: Finite.optional(),
  route: z.array(z.tuple([Finite, Finite])).max(FLEET_ROUTE_MAX).optional(),
  escortId: Id.optional(),
});

const SquadSchema = z.object({
  id: Id,
  ownerId: Id,
  leaderId: Id,
  memberIds: z.array(Id).max(64),
  // An unknown shape (a value older saves used, e.g. 'line') loads as the default.
  shape: FleetFormationShapeSchema.optional().catch(undefined),
  mode: FleetModeSchema.optional(),
  modeData: ModeDataSchema.optional(),
});

/** The mode part of a saved ship, or null when absent / invalid. */
export function parseSavedMode(raw: { mode?: unknown; modeData?: unknown }): { mode: FleetMode; modeData?: FleetSavedModeData } | null {
  const m = FleetModeSchema.safeParse(raw.mode);
  if (!m.success) return null;
  if (raw.modeData === undefined) return { mode: m.data };
  const d = ModeDataSchema.safeParse(raw.modeData);
  if (!d.success) return null;
  return { mode: m.data, modeData: d.data as FleetSavedModeData };
}

/** The saved stance, or null when absent / invalid. */
export function parseSavedStance(raw: unknown): FleetStance | null {
  const s = FleetStanceSchema.safeParse(raw);
  return s.success ? s.data : null;
}

/** A saved squad, or null when invalid. */
export function parseSavedSquad(raw: unknown): FleetSavedSquad | null {
  const s = SquadSchema.safeParse(raw);
  return s.success ? (s.data as FleetSavedSquad) : null;
}

/** A JSON-safe copy of squad mode data, or null when empty. */
export function copyModeData(md: FleetModeData): FleetSavedModeData | null {
  const out: FleetSavedModeData = {};
  if (md.x !== undefined && md.y !== undefined) { out.x = md.x; out.y = md.y; }
  if (md.route !== undefined) out.route = md.route.map((p) => [p[0], p[1]] as [number, number]);
  if (md.escortId !== undefined) out.escortId = md.escortId;
  return Object.keys(out).length > 0 ? out : null;
}
