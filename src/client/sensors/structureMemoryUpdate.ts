/**
 * Sensors S8: write the client's memory of other sides' structures
 * (`SensorContactTable.memory`) once per received sensor list (1 Hz; called
 * from `freezeSensorGhosts`). Guide: docs/architecture/sensors.md
 * "S8 structure memory".
 *
 * - SEEN now (code 0): remember kind, pose and state (overwrite).
 * - Not seen, but no memo yet and the structure is in the picture (FADING:
 *   a late joiner who missed the SEEN beat): remember it as it is now.
 * - On my side now (captured): forget it, it draws live.
 * - Row gone (destroyed): forget it once the side sees the spot (an own eye
 *   covers the remembered hull) or when it died while seen; until then the
 *   stale image stays, so a death out of sight is not revealed.
 *
 * Sensors B2.3: once the server sends its per-side memory (`snsMem`,
 * `SensorContactTable.adoptMemory`) this derivation stops; the server's list
 * is the memory (rows the side cannot see may never reach the client).
 *
 * The rule itself is shared with the server's per-side memory (#15,
 * `StructureMemory.noteStanding` / `noteGone`); this file only reads the
 * mirror. Bound visitors and module scratch: nothing allocates per beat once the
 * memo pool has grown (#14).
 */
import type { RenderMirror } from '@core/contracts/IRenderer';
import type { StructureRenderState } from '@core/contracts/render/StructureRenderState';
import { writeMemo, type StructureMemo, type StructureMemory } from '@shared-types/sensors/structureMemory';
import type { SensorContactTable } from '@shared-types/sensors/sensorWire';
import { FOG_EYE_STRIDE, SensorFogCoverage } from '../render/sensorFog';
import { structureOnMySide } from './sensorFogView';

/** Built on first use: `render/sensorFog` reaches back into `sensorFogView`
 *  (an import cycle), so a module-load `new` can run before the class exists. */
let _cov: SensorFogCoverage | null = null;
let _m: RenderMirror | null = null;
let _t: SensorContactTable | null = null;
let _mem: StructureMemory | null = null;

const visitRow = (row: StructureRenderState, id: number): void => {
  const m = _m!, t = _t!, mem = _mem!;
  const e = m.swarm?.get(id);
  if (e === undefined || e.kind !== 2 || e.shipKind === undefined) return;
  const code = t.swarm.get(id);
  const memo = mem.noteStanding(id, structureOnMySide(m, id), code === 0, code !== undefined);
  if (memo !== null) writeMemo(memo, e.shipKind, e.x, e.y, e.angle, e.radius, row.built, row.buildPct, row.hpPct ?? 1,
    row.owner ?? '', row.ownerName ?? '');
};

/** Does one of my eyes cover the remembered hull now? */
const spotSeen = (memo: StructureMemo): boolean => {
  const cov = _cov!;
  const eyes = cov.eyes;
  for (let i = 0; i < cov.count; i++) {
    const o = i * FOG_EYE_STRIDE;
    const ex = eyes[o] ?? 0, ey = eyes[o + 1] ?? 0, eye = eyes[o + 2] ?? 0;
    if (Math.hypot(ex - memo.x, ey - memo.y) - memo.radius <= eye) return true;
  }
  return false;
};

const visitMemo = (memo: StructureMemo, id: number): void => {
  if (_m!.structures?.has(id) === true) return;
  _mem!.noteGone(id, memo, spotSeen); // gone; deleting the current key mid-forEach is safe
};

/** One beat of structure memory; a no-op with the sensors switch off, or
 *  once the server sends the side's memory (B2.3, `memoryFromServer`). */
export function rememberStructures(mirror: RenderMirror): void {
  const t = mirror.sensorContacts;
  if (mirror.sensors !== true || t === undefined || t.memoryFromServer) return;
  const mem = t.memory;
  mem.beginBeat();
  _m = mirror; _t = t; _mem = mem;
  mirror.structures?.forEach(visitRow);
  if (mem.structures.size > 0) {
    (_cov ??= new SensorFogCoverage()).build(mirror);
    mem.structures.forEach(visitMemo);
  }
  _m = null; _t = null; _mem = null;
}
