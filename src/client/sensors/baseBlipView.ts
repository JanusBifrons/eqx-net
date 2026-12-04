/**
 * Sensors S10 draw: the shared look of a base blip, read by the world layer
 * (`render/pixi/baseBlips.ts`), the edge radar (`HaloRadar`) and the Contacts
 * list (`contactRows.ts`), so the three agree. Guide:
 * docs/architecture/sensors.md "S10 base blips".
 *
 * A blip draws when the side remembers the cluster (`SensorContactTable.
 * baseMemory`) and none of its buildings is known one by one (`shown`, set by
 * `rememberBaseBlips`). One on the current list is drawn bright, one only
 * remembered dimmer, like a stale building. Pure, allocation-free.
 */
import { BASE_SIZE_LABELS } from '@shared-types/sensors/baseCluster';
import type { SensorContactTable } from '@shared-types/sensors/sensorWire';

/** On-screen blip radius (CSS px), by size class: small, medium, large, huge. */
export const BASE_BLIP_PX: readonly number[] = Object.freeze([7, 10, 14, 19]);
/** Edge-radar icon size factor, by size class. */
export const BASE_BLIP_RADAR_MUL: readonly number[] = Object.freeze([0.85, 1, 1.25, 1.5]);
/** Opacity of a blip on the current list. */
export const BASE_BLIP_LIVE_ALPHA = 0.9;
/** Opacity of a blip only remembered (the S8 stale level). */
export const BASE_BLIP_STALE_ALPHA = 0.45;

/** World ring (owner, 2026-12-03 "thicker and brighter"): its stroke on
 *  screen (CSS px) at any zoom and size class, and its opacity live / only
 *  remembered. The edge radar keeps `baseBlipAlpha`. */
export const BASE_BLIP_RING_PX = 2.5;
export const BASE_BLIP_WORLD_LIVE_ALPHA = 1;
export const BASE_BLIP_WORLD_STALE_ALPHA = 0.5;

/** Is `owner`'s blip on the list the side has now (else only remembered)? */
export function baseBlipLive(t: SensorContactTable, owner: string): boolean {
  return t.bases.has(owner);
}

/** Its opacity. */
export function baseBlipAlpha(t: SensorContactTable, owner: string): number {
  return baseBlipLive(t, owner) ? BASE_BLIP_LIVE_ALPHA : BASE_BLIP_STALE_ALPHA;
}

/** Size class in words ("large"); unknown classes read "large" at worst. */
export function baseSizeLabel(size: number): string {
  return BASE_SIZE_LABELS[size] ?? BASE_SIZE_LABELS[BASE_SIZE_LABELS.length - 1]!;
}

/** The Contacts chip: "SEEN" while on the list, else "seen 12s ago" /
 *  "seen 3m ago" (game time). Called at the panel's 4 Hz, not per frame. */
export function baseBlipChip(live: boolean, seenAtMs: number, nowMs: number): string {
  if (live) return 'SEEN';
  const s = Math.max(0, Math.floor((nowMs - seenAtMs) / 1000));
  return s < 60 ? `seen ${s}s ago` : `seen ${Math.floor(s / 60)}m ago`;
}
