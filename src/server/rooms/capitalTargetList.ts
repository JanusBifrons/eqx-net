/**
 * A capital's turret candidates this tick (`WeaponMountTicker.tickCapitalMounts`):
 * the pilots (the drone pass's own views), then the hostile structures, then
 * every missile in flight (plan ordnance 1b: point-defence mounts' only
 * targets, class `ORDNANCE_TARGET_CLASS`). Built at most once per tick, on the
 * first capital, and shared by every capital that tick. Alloc-free after warm
 * up (#14): views are pooled; a missile's id string is its record's
 * `targetKey`, made once at launch.
 *
 * Hostility: a pilot or structure answers through the capital's own rule; a
 * missile is hostile to a capital when the missile's OWN launch rule would
 * home on that capital (`hostileTo`), so point defence needs no new
 * hostility source.
 */
import type { MountTargetView } from '../../core/ai/WeaponMountController.js';
import {
  targetClass, ORDNANCE_TARGET_CLASS, STRUCTURE_TARGET_CLASS, type TargetClass,
} from '../../core/combat/mountTargeting.js';
import { DEFAULT_SHIP_KIND, getShipKind } from '../../shared-types/shipKinds.js';
import type { MissileNearVisitor } from './MissileSimulation.js';

type MutView = { -readonly [K in keyof MountTargetView]: MountTargetView[K] };

/** A hostile structure as the room lists it. */
export interface CapitalStructureTarget { readonly id: string; readonly x: number; readonly y: number; readonly radius: number }

/** Pooled view slot `i` of `arr`, written in place (circle hit shape). */
function writeCircle(arr: MutView[], i: number, id: string, x: number, y: number, vx: number, vy: number, radius: number): MutView {
  let v = arr[i];
  if (v === undefined) { v = { id, x, y, vx, vy }; arr[i] = v; }
  v.id = id; v.x = x; v.y = y; v.vx = vx; v.vy = vy;
  v.health = undefined; v.maxHealth = undefined;
  v.kindId = null; v.angle = 0; v.shieldUp = false; v.radius = radius;
  return v;
}

export class CapitalTargetList {
  /** The candidates (index j). */
  readonly views: MountTargetView[] = [];
  /** Candidate j's target class. */
  readonly cls: TargetClass[] = [];
  /** Candidate j's turret-lock signature (u): a structure's or missile's
   *  radius; -1 for a pilot (gated by the capital's NPC lock instead). */
  readonly sig: number[] = [];
  /** Candidate j's missile launch rule (ordnance only; null otherwise). */
  private readonly ordHostile: Array<((id: string) => boolean) | null> = [];
  private readonly structViews: MutView[] = [];
  private readonly ordViews: MutView[] = [];
  private builtTick = -1;
  private n = 0;
  private nOrd = 0;

  private readonly addMissile: MissileNearVisitor = (_id, x, y, vx, vy, radius, _owner, isHostile, key) => {
    const n = this.n++;
    this.views[n] = writeCircle(this.ordViews, this.nOrd++, key, x, y, vx, vy, radius);
    this.cls[n] = ORDNANCE_TARGET_CLASS;
    this.sig[n] = radius;
    this.ordHostile[n] = isHostile;
  };

  /** This tick's candidates (rebuilt only when `tick` changed). `players`:
   *  the pilot views, `kinds[j]` the ship kind of pilot j. */
  build(
    tick: number, players: ReadonlyArray<MountTargetView>, kinds: ReadonlyArray<string | undefined>,
    structs: ReadonlyArray<CapitalStructureTarget> | undefined,
    visitOrdnance: ((visit: MissileNearVisitor) => void) | undefined,
  ): MountTargetView[] {
    const out = this.views;
    if (this.builtTick === tick) return out;
    this.builtTick = tick;
    let n = 0;
    for (let j = 0; j < players.length; j++, n++) {
      out[n] = players[j]!;
      this.cls[n] = targetClass(getShipKind(kinds[j] ?? DEFAULT_SHIP_KIND));
      this.sig[n] = -1;
      this.ordHostile[n] = null;
    }
    if (structs) {
      for (let k = 0; k < structs.length; k++, n++) {
        const s = structs[k]!;
        out[n] = writeCircle(this.structViews, k, s.id, s.x, s.y, 0, 0, s.radius);
        this.cls[n] = STRUCTURE_TARGET_CLASS;
        this.sig[n] = s.radius;
        this.ordHostile[n] = null;
      }
    }
    this.n = n;
    this.nOrd = 0;
    visitOrdnance?.(this.addMissile);
    out.length = this.n;
    return out;
  }

  /** Is candidate j hostile to capital `droneId` (whose own rule for pilots
   *  and structures is `isHostile`)? */
  hostileTo(j: number, droneId: string, isHostile: (id: string) => boolean): boolean {
    if (this.cls[j] !== ORDNANCE_TARGET_CLASS) return isHostile(this.views[j]!.id);
    const h = this.ordHostile[j];
    return h !== null && h !== undefined && h(droneId);
  }
}
