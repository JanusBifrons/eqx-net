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
 * Bound visitors and module scratch: nothing allocates per beat once the
 * memo pool has grown (#14).
 */
import type { RenderMirror } from '@core/contracts/IRenderer';
import type { StructureRenderState } from '@core/contracts/render/StructureRenderState';
import type { StructureMemo, StructureMemory } from '@shared-types/sensors/structureMemory';
import type { SensorContactTable } from '@shared-types/sensors/sensorWire';
import { FOG_EYE_STRIDE, SensorFogCoverage } from '../render/sensorFog';
import { structureOnMySide } from './sensorFogView';

/** Built on first use: `render/sensorFog` reaches back into `sensorFogView`
 *  (an import cycle), so a module-load `new` can run before the class exists. */
let _cov: SensorFogCoverage | null = null;
let _m: RenderMirror | null = null;
let _t: SensorContactTable | null = null;
let _mem: StructureMemory | null = null;

function write(memo: StructureMemo, row: StructureRenderState, kind: string, x: number, y: number, angle: number, radius: number): void {
  memo.kind = kind; memo.x = x; memo.y = y; memo.angle = angle; memo.radius = radius;
  memo.built = row.built; memo.buildPct = row.built ? 1 : row.buildPct;
  memo.hpPct = row.hpPct ?? 1;
}

const visitRow = (row: StructureRenderState, id: number): void => {
  const m = _m!, t = _t!, mem = _mem!;
  const e = m.swarm?.get(id);
  if (e === undefined || e.kind !== 2 || e.shipKind === undefined) return;
  if (structureOnMySide(m, id)) { mem.drop(id); return; }
  const code = t.swarm.get(id);
  if (code === 0) {
    const memo = mem.take(id);
    write(memo, row, e.shipKind, e.x, e.y, e.angle, e.radius);
    memo.seenStamp = mem.stamp;
  } else if (code !== undefined && !mem.structures.has(id)) {
    const memo = mem.take(id);
    write(memo, row, e.shipKind, e.x, e.y, e.angle, e.radius);
    memo.seenStamp = 0;
  }
};

/** Does one of my eyes cover the remembered hull now? */
function spotSeen(memo: StructureMemo): boolean {
  const cov = _cov!;
  const eyes = cov.eyes;
  for (let i = 0; i < cov.count; i++) {
    const o = i * FOG_EYE_STRIDE;
    const ex = eyes[o] ?? 0, ey = eyes[o + 1] ?? 0, eye = eyes[o + 2] ?? 0;
    if (Math.hypot(ex - memo.x, ey - memo.y) - memo.radius <= eye) return true;
  }
  return false;
}

const visitMemo = (memo: StructureMemo, id: number): void => {
  const m = _m!, mem = _mem!;
  if (m.structures?.has(id) === true) return;
  // Gone. Deleting the current key while iterating a Map is safe.
  if (memo.seenStamp === mem.stamp - 1 || spotSeen(memo)) mem.drop(id);
};

/** One beat of structure memory; a no-op with the sensors switch off. */
export function rememberStructures(mirror: RenderMirror): void {
  const t = mirror.sensorContacts;
  if (mirror.sensors !== true || t === undefined) return;
  const mem = t.memory;
  mem.stamp++;
  _m = mirror; _t = t; _mem = mem;
  mirror.structures?.forEach(visitRow);
  if (mem.structures.size > 0) {
    (_cov ??= new SensorFogCoverage()).build(mirror);
    mem.structures.forEach(visitMemo);
  }
  _m = null; _t = null; _mem = null;
}
