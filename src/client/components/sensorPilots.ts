/**
 * Deals D3b: the pilots on your sensors right now, for the "Chosen pilots"
 * picker. Read once when the picker opens (a low-cadence `getGameClient()`
 * mirror read, never per frame). A ship counts when it has a pilot name; its
 * owner is the id (never shown). Me and NPC owners are left out.
 */
import type { RenderMirror } from '@core/contracts/render/RenderMirror';
import { isNpcOwner } from '@shared-types/relations';
import { shipOwner } from '../render/shipOwnership';

export interface KnownPilot { id: string; name: string }

export function sensorPilots(mirror: Pick<RenderMirror, 'ships'> | undefined, me: string): KnownPilot[] {
  const out: KnownPilot[] = [];
  if (mirror === undefined) return out;
  const seen = new Set<string>();
  for (const [key, entry] of mirror.ships) {
    const name = entry.displayName;
    if (name === undefined || name === '') continue;
    const id = shipOwner(key, entry);
    if (id === me || isNpcOwner(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

/** The Factions-page pilots first, then any sensor pilot not already listed. */
export function mergePilots(page: readonly KnownPilot[], sensors: readonly KnownPilot[]): KnownPilot[] {
  const ids = new Set(page.map((p) => p.id));
  return [...page, ...sensors.filter((s) => !ids.has(s.id))];
}
