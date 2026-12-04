import type { AiEntity, AiWorldView, IAiNeighbourQuery } from '../../contracts/IAiBehaviour.js';
import { isFriendly, isNpcAllegianceId, type AllegianceSide } from '../../../shared-types/allegiances.js';
import type { TacticalContext } from '../tactics/manoeuvre.js';
import { LOD_PILOT_RANGE_MUL } from '../tactics/utility.js';
import {
  COMBAT_NEIGHBOUR_K, COUNT_RANGE_MUL, HIT_HALF_LIFE_TICKS, THREAT_FADE_HALF_LIFE_TICKS, THREAT_FORGET_TICKS, THREAT_MEMORY,
} from '../hostileDroneTuning.js';

/** Does the observer's side see a contact (`AiWorldView.sees`)? Absent ⇒ always. */
export type SideSees = (observerId: string, targetId: string) => boolean;
/** A FADING contact's last-seen spot (`AiWorldView.lastKnown`). */
export type SideLastKnown = (observerId: string, targetId: string, out: { x: number; y: number }) => boolean;

/**
 * The pilot's senses at decision time (owned by `HostileDroneBehaviour`, built
 * once): the sensor scan, the side count, the pilot-near LOD check and the
 * decaying recent-hit count. Plain fields, alloc-free (#14); the neighbour
 * index buffer is the brain's shared one.
 */
export class PilotSenses {
  /** Sensor scan (decision time): allies within sensor range, the enemies'
   *  summed radii, a friendly capital seen. */
  sensorAllies = 0;
  enemySize = 0;
  capitalNear = false;
  /** Sensors S7e: the SEEN enemies' summed radii (0 with sensors off: the
   *  ThreatSpotted trigger is a sensors rule). */
  spottedSize = 0;
  /** Sensors S7e: the threats' pull away (Σ weight × unit vector from each
   *  threat to me) and their summed weight, FADING remembered ones included
   *  (weighted down by age). The flee line reads it (`ThreatWatch`). */
  awayX = 0;
  awayY = 0;
  threatW = 0;
  /** The recent hostiles (sensors S7e): the last `THREAT_MEMORY` enemies the
   *  scan SAW, their radius and the tick last seen (a ring, biggest kept). */
  private readonly _memIds: (string | null)[] = new Array<string | null>(THREAT_MEMORY).fill(null);
  private readonly _memR = new Float64Array(THREAT_MEMORY);
  private readonly _memAt = new Float64Array(THREAT_MEMORY);
  private readonly _spot = { x: 0, y: 0 };
  /** Recent-hit counter (decays with `HIT_HALF_LIFE_TICKS`), from `markHostile`. */
  private _hitsVal = 0;
  private _hitsTick = 0;

  constructor(
    private readonly _nbIdx: Int32Array,
    private readonly allegiance: AllegianceSide,
    private readonly friendlyToPilots: boolean,
    private readonly sensorRange: number,
    private readonly fireRange: number,
  ) {}

  /** A hit landed at `atTick` (the "under fire" signal). */
  noteHit(atTick: number): void {
    this._hitsVal = this.recentHitsAt(atTick) + 1;
    this._hitsTick = atTick;
  }

  /** The decaying recent-hit count at `tick`. */
  recentHitsAt(tick: number): number {
    if (this._hitsVal <= 0) return 0;
    const age = tick - this._hitsTick;
    return age <= 0 ? this._hitsVal : this._hitsVal * Math.pow(0.5, age / HIT_HALF_LIFE_TICKS);
  }

  /**
   * Sensor picture at decision time (one K ≤ 8 grid query within sensor
   * range): same-side ships (their centroid, the nearest friendly capital:
   * the fall-back anchor) and enemies (count, summed radii, radius-weighted
   * centroid: what Flee runs from). Plain writes into the context (#14).
   * Sensors (#19): an enemy counts only if `sees` says my side sees it (an
   * AI pilot knows only what a player could); allies always count.
   * Sensors S7e: with `lastKnown`, a remembered hostile now FADING pulls the
   * Flee centroid and line from its last-seen spot, weighted down by age
   * (half every `THREAT_FADE_HALF_LIFE_TICKS`), so a pursuer that just faded
   * does not flip the line; it never counts toward morale.
   */
  scanSensors(self: AiEntity, nb: IAiNeighbourQuery, c: TacticalContext, sees?: SideSees, lastKnown?: SideLastKnown): void {
    const idx = this._nbIdx;
    const n = nb.queryNeighbours(self.x, self.y, this.sensorRange, COMBAT_NEIGHBOUR_K, idx, self.id);
    let allies = 0, ax = 0, ay = 0;
    let enemies = 0, ew = 0, ex = 0, ey = 0, wx = 0, wy = 0;
    let capD2 = Infinity, capX = 0, capY = 0;
    for (let k = 0; k < n; k++) {
      const i = idx[k]!;
      const x = nb.xAt(i), y = nb.yAt(i);
      const pilot = nb.isPilotAt(i);
      const side = nb.sideAt(i);
      if (pilot ? this.friendlyToPilots : side === this.allegiance) {
        allies++;
        ax += x; ay += y;
        // A friendly capital anchors morale whoever flies it (a pilot's too).
        if (nb.isCapitalAt(i)) {
          const d2 = (x - self.x) * (x - self.x) + (y - self.y) * (y - self.y);
          if (d2 < capD2) { capD2 = d2; capX = x; capY = y; }
        }
      } else if (pilot ? !this.friendlyToPilots : !isNpcAllegianceId(side) || !isFriendly(this.allegiance, side)) {
        if (sees !== undefined && !sees(self.id, nb.idAt(i))) continue;
        const r = nb.radiusAt(i) > 1 ? nb.radiusAt(i) : 1;
        enemies++;
        ew += r; ex += x * r; ey += y * r;
        if (lastKnown !== undefined) this.remember(nb.idAt(i), r, c.tick);
        const dx = self.x - x, dy = self.y - y, d = Math.sqrt(dx * dx + dy * dy);
        if (d > 1e-6) { wx += r * dx / d; wy += r * dy / d; }
      }
    }
    this.sensorAllies = allies;
    this.enemySize = ew;
    this.spottedSize = sees !== undefined ? ew : 0;
    this.capitalNear = capD2 < Infinity;
    c.sensorEnemies = enemies;
    let tw = ew;
    if (lastKnown !== undefined) {
      // FADING remembered hostiles: their last-seen spots, weighted by age.
      const s = this._spot;
      for (let k = 0; k < THREAT_MEMORY; k++) {
        const id = this._memIds[k] ?? null;
        const age = c.tick - this._memAt[k]!;
        if (id === null || age <= 0) continue; // empty, or SEEN this scan
        if (age > THREAT_FORGET_TICKS) { this._memIds[k] = null; continue; }
        if (!lastKnown(self.id, id, s)) continue; // SEEN (outside the K query) or GONE
        const w = this._memR[k]! * Math.pow(0.5, age / THREAT_FADE_HALF_LIFE_TICKS);
        tw += w; ex += s.x * w; ey += s.y * w;
        const dx = self.x - s.x, dy = self.y - s.y, d = Math.sqrt(dx * dx + dy * dy);
        if (d > 1e-6) { wx += w * dx / d; wy += w * dy / d; }
      }
    }
    this.awayX = wx; this.awayY = wy; this.threatW = tw;
    if (tw > 0) { c.threatX = ex / tw; c.threatY = ey / tw; }
    if (this.capitalNear) { c.hasAnchor = true; c.anchorX = capX; c.anchorY = capY; }
    else if (allies > 0) { c.hasAnchor = true; c.anchorX = ax / allies; c.anchorY = ay / allies; }
    else c.hasAnchor = false;
  }

  /** Note a SEEN enemy in the memory ring: refresh its slot, else take an
   *  empty one, else the one weighing least now (alloc-free). */
  private remember(id: string, r: number, tick: number): void {
    let slot = -1, least = Infinity;
    for (let k = 0; k < THREAT_MEMORY; k++) {
      const m = this._memIds[k];
      if (m === id) { slot = k; break; }
      const w = m === null ? -1 : this._memR[k]! * Math.pow(0.5, (tick - this._memAt[k]!) / THREAT_FADE_HALF_LIFE_TICKS);
      if (w < least) { least = w; slot = k; }
    }
    this._memIds[slot] = id;
    this._memR[slot] = r;
    this._memAt[slot] = tick;
  }

  /** Any pilot hull within `LOD_PILOT_RANGE_MUL` × sensor range? */
  pilotNear(self: AiEntity, view: AiWorldView): boolean {
    const r = LOD_PILOT_RANGE_MUL * this.sensorRange;
    const r2 = r * r;
    const ps = view.players;
    for (let i = 0; i < ps.length; i++) {
      const dx = ps[i]!.x - self.x;
      const dy = ps[i]!.y - self.y;
      if (dx * dx + dy * dy <= r2) return true;
    }
    return false;
  }

  /** Same-side and other ships within `COUNT_RANGE_MUL` × fire range (K ≤ 8).
   *  Sensors (#19): an other-side ship counts only if `sees` says my side sees it. */
  countSides(self: AiEntity, nb: IAiNeighbourQuery, c: TacticalContext, sees?: SideSees): void {
    const idx = this._nbIdx;
    const n = nb.queryNeighbours(self.x, self.y, this.fireRange * COUNT_RANGE_MUL, COMBAT_NEIGHBOUR_K, idx, self.id);
    let allies = 0, enemies = 0;
    for (let k = 0; k < n; k++) {
      const i = idx[k]!;
      if (nb.isPilotAt(i) ? this.friendlyToPilots : nb.sideAt(i) === this.allegiance) allies++;
      else if (sees === undefined || sees(self.id, nb.idAt(i))) enemies++;
    }
    c.allies = allies;
    c.enemies = enemies;
  }
}
