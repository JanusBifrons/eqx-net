/**
 * v4 T2 / redesign T3 — a teleporter's closing push for the prediction world,
 * from its room-state phase: the same `PadForceField` the server's
 * `teleportMessages` sets in its worker (#15). A chamber pad
 * (`isPadChamberKind`) carries its rotation as `doorAngle`, so the push runs
 * only along its doorway axis (`padPushDir`), never into a wall; the
 * Ancients' gate (redesign A3) pushes along the radius at its round seal
 * (`round`, `padPushHalf`). Writes `out` in place (#14).
 */
import type { PadForceField } from '@core/physics/forceFields';
import { PAD_SPECS, TP_PHASE, isPadChamberKind, isRoundPadKind, padPushHalf, type TeleporterKind } from '../../shared-types/teleport.js';

export function writePadForceField(
  out: PadForceField, kind: TeleporterKind, x: number, y: number, angle: number, phase: number,
): PadForceField {
  out.cx = x;
  out.cy = y;
  out.half = padPushHalf(kind);
  out.active = phase === TP_PHASE.CLOSING;
  out.doorAngle = isPadChamberKind(kind) ? angle : undefined;
  out.round = isRoundPadKind(kind);
  out.floor = PAD_SPECS[kind].floor; // S7/P10: the same field the server sets (#15)
  return out;
}
