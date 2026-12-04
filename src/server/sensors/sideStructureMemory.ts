/**
 * Sensors B2.1: the server's per-SIDE memory of other sides' structures.
 * Guide: docs/architecture/sensors.md "Phase B".
 *
 * Each side keeps one `StructureMemory` (shared with the client's S8 memory,
 * `shared-types/sensors/structureMemory.ts`, #15: same record, same rule).
 * Once per sensor beat, after the picture has run and completed locks have
 * held their targets SEEN (`SensorSubsystem.beat`):
 * - a structure the side SEES is remembered (kind, pose, state) or refreshed;
 * - one it does not see keeps its last-seen record, whatever happened since;
 * - one now on the side (captured) or allied is forgotten (live state);
 * - a remembered one that no longer stands is forgotten when it died while
 *   seen, or once one of the side's own eyes covers the remembered hull
 *   (`SensorPicture.eyeCovers`); until then it stays as last seen.
 *
 * Not persisted: a room restart forgets (a later question, see the guide).
 *
 * Memory (#14): the beat's structure records are collected by the existing
 * structure loop into a reused array (`note`); memos are pooled per side;
 * the standing set is a reused id → beat map. A beat allocates nothing once
 * warm (a new side's memory, or growth past the high-water mark, aside).
 */
import { slotBase, SLOT_ANGLE_OFF } from '../../shared-types/sabLayout.js';
import { SENSOR_FADING, SENSOR_SEEN } from '../../shared-types/sensors/spotting.js';
import { StructureMemory, writeMemo, type StructureMemo } from '../../shared-types/sensors/structureMemory.js';
import { NO_ALLIANCES, type AllianceProvider } from '../../shared-types/relations.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { effectiveStructureMaxHealth } from '../../core/leveling/structureLevel.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import type { SensorPicture } from './SensorPicture.js';

/** The structure fields the memory reads (StructureRecord satisfies it). */
export type MemoryStructure = Pick<StructureRecord,
  'id' | 'kind' | 'owner' | 'x' | 'y' | 'radius' | 'isConstructed' | 'constructionProgress' | 'constructionCost' | 'level' | 'packedQuality'>;

/** What the memory reads from the room, beyond the picture. */
export interface SideMemoryHost {
  /** Swarm entityId (the wire id) and SAB slot of a structure; null when gone. */
  swarmOf(id: string): { entityId: number; slot: number } | null;
  sabF32(): Float32Array;
  /** A structure's current hull points; undefined = undamaged. */
  structureHealth?(id: string): number | undefined;
  /** B2.6: an owner's display name, as the structure rows carry it
   *  (`structureOwnerNames`, cached per owner); '' or absent = none. */
  ownerName?(owner: string): string;
  /** B1d: `side` has just learned of the death of remembered structure
   *  `entityId` (forgotten as gone: died while seen, or its spot seen since). */
  learnedDeath?(side: string, entityId: number): void;
}

/** `forEachRemembered` visitor: read the memo at once (it is pooled). */
export type RememberedVisitor = (memo: Readonly<StructureMemo>, entityId: number) => void;

export class SideStructureMemory {
  private readonly bySide = new Map<string, StructureMemory>();
  /** This beat's structures and their sides (filled by `note`, reused). */
  private readonly recs: MemoryStructure[] = [];
  private readonly recSides: string[] = [];
  private n = 0;
  /** Structure entityId → beat it last stood on. */
  private readonly standing = new Map<number, number>();
  private beatNo = 0;
  private side = '';
  private mem: StructureMemory | null = null;
  private visitor: RememberedVisitor | null = null;

  constructor(
    private readonly picture: SensorPicture,
    private readonly h: SideMemoryHost,
    private readonly allies: AllianceProvider = NO_ALLIANCES,
  ) {}

  /** Start a beat's listing. */
  begin(): void {
    this.n = 0;
  }

  /** One standing structure of this beat on side `side` (from the beat's structure loop). */
  note(rec: MemoryStructure, side: string): void {
    const i = this.n++;
    this.recs[i] = rec;
    this.recSides[i] = side;
  }

  /** Update every side's memory from the picture just run (game time `nowMs`). */
  update(nowMs: number): void {
    const p = this.picture;
    const beat = ++this.beatNo;
    for (let i = 0; i < this.n; i++) {
      const sw = this.h.swarmOf(this.recs[i]!.id);
      if (sw !== null) this.standing.set(sw.entityId, beat);
    }
    for (let s = 0; s < p.sideCount; s++) {
      const side = p.sideName(s);
      let mem = this.bySide.get(side);
      if (mem === undefined) { mem = new StructureMemory(); this.bySide.set(side, mem); } // once per new side
      mem.beginBeat();
      for (let i = 0; i < this.n; i++) this.noteOne(mem, side, i, nowMs);
      if (mem.structures.size > 0) {
        this.side = side; this.mem = mem;
        mem.structures.forEach(this.visitMemo);
        this.mem = null;
      }
    }
    if (this.standing.size > 2 * this.n + 64) this.standing.forEach(this.pruneStanding);
  }

  /** Visit `side`'s remembered structures. No allocation. */
  forEachRemembered(side: string, visitor: RememberedVisitor): void {
    const mem = this.bySide.get(side);
    if (mem === undefined || mem.structures.size === 0) return;
    this.visitor = visitor;
    mem.structures.forEach(this.visitOne);
    this.visitor = null;
  }

  /** B2.6: does `side` remember structure `entityId`? O(1). */
  remembers(side: string, entityId: number): boolean {
    return this.bySide.get(side)?.structures.has(entityId) === true;
  }

  rememberedCount(side: string): number {
    return this.bySide.get(side)?.structures.size ?? 0;
  }

  /** Sensors B2.3: `side`'s memory beat stamp (memos' `seenStamp` scale); 0 before its first beat. */
  stampOf(side: string): number {
    return this.bySide.get(side)?.stamp ?? 0;
  }

  private noteOne(mem: StructureMemory, side: string, i: number, nowMs: number): void {
    const rec = this.recs[i]!, own = this.recSides[i]!;
    const sw = this.h.swarmOf(rec.id);
    if (sw === null) return;
    const mine = own === side || this.allies.areAllied(side, own);
    const state = mine ? SENSOR_SEEN : this.picture.stateOf(side, rec.id, nowMs).state;
    const memo = mem.noteStanding(sw.entityId, mine, state === SENSOR_SEEN, state === SENSOR_FADING);
    if (memo === null) return;
    const angle = this.h.sabF32()[slotBase(sw.slot) + SLOT_ANGLE_OFF]!;
    const building = !rec.isConstructed && rec.constructionCost > 0;
    // The same numbers the structure rows carry (`structuresSlice`): a
    // float32 build fraction and a whole hull percent.
    const buildPct = Math.fround(building ? rec.constructionProgress / rec.constructionCost : 0);
    const hp = this.h.structureHealth?.(rec.id);
    let hpPct = 1;
    if (hp !== undefined) {
      const hpMax = effectiveStructureMaxHealth(getStructureKind(rec.kind).maxHealth, rec.level, rec.packedQuality);
      hpPct = Math.round((Math.max(0, hp) / hpMax) * 100) / 100;
    }
    writeMemo(memo, rec.kind, rec.x, rec.y, angle, rec.radius, rec.isConstructed, buildPct, hpPct,
      rec.owner, this.h.ownerName?.(rec.owner) ?? '');
  }

  private readonly spotSeen = (memo: StructureMemo): boolean =>
    this.picture.eyeCovers(this.side, memo.x, memo.y, memo.radius);

  private readonly visitMemo = (memo: StructureMemo, id: number): void => {
    if (this.standing.get(id) === this.beatNo) return;
    this.mem!.noteGone(id, memo, this.spotSeen);
    if (!this.mem!.structures.has(id)) this.h.learnedDeath?.(this.side, id); // B1d: the side learns of it now
  };

  private readonly visitOne = (memo: StructureMemo, id: number): void => { this.visitor!(memo, id); };

  private readonly pruneStanding = (beat: number, id: number): void => {
    if (beat !== this.beatNo) this.standing.delete(id);
  };
}
