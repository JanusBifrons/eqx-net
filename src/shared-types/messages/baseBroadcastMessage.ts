/**
 * Structure switch messages: Sensors S9 Broadcast + the On/Off power switch (own file: clientMessages.ts
 * is at the 600-line ceiling; re-exported there and listed in its
 * `ClientMessageSchema` union). Guide: docs/architecture/sensors.md "S9".
 */
import { z } from 'zod';

/** Sensors S9 — client → server: the owner turns a base's main building's
 *  Broadcast on or off (on: KNOWN to every side, `isBroadcastingBase`).
 *  Owner-gated server-side; a foreign / non-main-building request is a silent
 *  no-op. Strict. */
export const SetBaseBroadcastSchema = z
  .object({
    type: z.literal('set_base_broadcast'),
    entityId: z.number().int().nonnegative(),
    on: z.boolean(),
  })
  .strict();

export type SetBaseBroadcastMessage = z.infer<typeof SetBaseBroadcastSchema>;

/** Base loop — client → server: the owner switches a structure On or Off
 *  (Off: no draw, no work), optionally setting its power throttle. Owner-gated server-side; a foreign / no-Off kind
 *  request is a silent no-op. Strict. */
export const SetStructurePowerSchema = z
  .object({
    type: z.literal('set_structure_power'),
    entityId: z.number().int().nonnegative(),
    on: z.boolean(),
    /** Optional power throttle in tenths (0..10 = 0..100%; draw scales). */
    throttle: z.number().int().min(0).max(10).optional(),
  })
  .strict();

export type SetStructurePowerMessage = z.infer<typeof SetStructurePowerSchema>;
