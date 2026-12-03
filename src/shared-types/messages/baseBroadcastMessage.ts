/**
 * Sensors S9 — the Broadcast switch message (its own file: clientMessages.ts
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
