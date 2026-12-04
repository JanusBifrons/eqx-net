/**
 * Sensors S10 draw: once per received sensor list (called from
 * `freezeSensorGhosts`, after the S8 `rememberStructures`), decide which
 * remembered base blips draw and which are forgotten. Guide:
 * docs/architecture/sensors.md "S10 base blips".
 *
 *  - SHOWN: none of the cluster's buildings is known one by one (SEEN now,
 *    or remembered by S8). One spotted building and the buildings stand for
 *    the base (the S8 rule draws each). S10c (owner pick 2026-12-04): a
 *    broadcasting main building (KNOWN, S9 `isBroadcastingBase`, read as
 *    `structureBroadcasting` does: swarm kind + the row's flag) counts as
 *    spotted, so it replaces the ring. Turned off, it stands for the base
 *    only while S8 remembers it; destroyed, the rest is a ring again.
 *  - FORGOTTEN: a cluster on my side; or a base that is gone or changed
 *    owner (no structure row has its owner string any more) and is off the
 *    current list, once one of my eyes covers its spot (the S8 rule: a death
 *    out of sight is not revealed).
 *
 * Bound visitors and module scratch: nothing allocated per list (#14).
 */
import type { RenderMirror } from '@core/contracts/IRenderer';
import type { StructureRenderState } from '@core/contracts/render/StructureRenderState';
import type { BaseBlipMemo, BaseBlipMemory } from '@shared-types/sensors/baseBlipMemory';
import type { SensorContactTable } from '@shared-types/sensors/sensorWire';
import { parseOwner } from '@shared-types/relations';
import { isBroadcastingBase } from '@shared-types/sensors/baseBroadcast';
import { FOG_EYE_STRIDE, SensorFogCoverage } from '../render/sensorFog';

/** Built on first use (an import cycle through `render/sensorFog`). */
let _cov: SensorFogCoverage | null = null;
let _m: RenderMirror | null = null;
let _t: SensorContactTable | null = null;
let _mem: BaseBlipMemory | null = null;
let _myFaction = '';
/** Owners that still have a structure row this list (reused Set). */
const _exists = new Set<string>();
let _needCover = false;
/** Second pass: coverage is built, drop covered gone blips. */
let _dropping = false;

const visitRow = (row: StructureRenderState, id: number): void => {
  const owner = row.owner;
  if (owner === undefined) return;
  _exists.add(owner);
  const memo = _mem!.blips.get(owner);
  if (memo === undefined || !memo.shown) return;
  const t = _t!;
  if (t.swarm.get(id) === 0 || t.memory.structures.has(id) || isBroadcastingBase(_m!.swarm?.get(id)?.shipKind, row.broadcastOff)) {
    memo.shown = false;
  }
};

const resetMemo = (memo: BaseBlipMemo, owner: string): void => {
  if (parseOwner(owner).faction === _myFaction) { _mem!.drop(owner); return; }
  memo.shown = true;
};

const checkGone = (memo: BaseBlipMemo, owner: string): void => {
  if (_exists.has(owner) || _t!.bases.has(owner)) return;
  if (!_dropping) { _needCover = true; return; }
  if (spotSeen(memo)) _mem!.drop(owner);
};

function spotSeen(memo: BaseBlipMemo): boolean {
  const cov = _cov!;
  const eyes = cov.eyes;
  for (let i = 0; i < cov.count; i++) {
    const o = i * FOG_EYE_STRIDE;
    const dx = (eyes[o] ?? 0) - memo.x, dy = (eyes[o + 1] ?? 0) - memo.y, eye = eyes[o + 2] ?? 0;
    if (dx * dx + dy * dy <= eye * eye) return true;
  }
  return false;
}

/** One list's base-blip pass; a no-op with the sensors switch off. */
export function rememberBaseBlips(mirror: RenderMirror): void {
  const t = mirror.sensorContacts;
  if (mirror.sensors !== true || t === undefined) return;
  const mem = t.baseMemory;
  if (mem.blips.size === 0) return;
  const local = mirror.localPlayerId;
  _m = mirror; _t = t; _mem = mem; _myFaction = local !== null ? parseOwner(local).faction : '';
  mem.blips.forEach(resetMemo);
  _exists.clear();
  mirror.structures?.forEach(visitRow);
  // First pass: is any blip gone? Only then build my eye coverage.
  _needCover = false;
  _dropping = false;
  mem.blips.forEach(checkGone);
  if (_needCover) {
    (_cov ??= new SensorFogCoverage()).build(mirror);
    _dropping = true;
    mem.blips.forEach(checkGone);
    _dropping = false;
  }
  _exists.clear();
  _m = null; _t = null; _mem = null;
}
