/**
 * Run from what they spot (sensors S7e). Guide: docs/architecture/sensors.md
 * "S7e run from what they spot".
 *
 * Morale used to roll only inside a combat decision, so a pilot with no
 * target never noticed a battleship arriving. `ThreatWatch` is the pilot's
 * look round while it has no target: once per beat (`WATCH_BEAT_TICKS`, the
 * slot staggered by the id hash) it runs the SAME side count, sensor scan and
 * morale die the combat decision uses (`PilotSenses`, `PilotMorale.decide`),
 * on what its SIDE sees (`view.sees`; an unseen ship triggers nothing). A far
 * bigger threat (`MORALE_TRIGGER.ThreatSpotted`) or being outnumbered rolls:
 *  - Fight on: it carries on with its job.
 *  - Flee: `MANOEUVRE_FLEE` along the line away from the threats (the brain's
 *    Flee run-out, `tickFleeClear`), warping 2 s after its side sees nothing
 *    (or after `FLEE_MAX_TICKS`), the same as a combat Flee.
 *  - Fall back: it drops its job and flies to the nearest friendly capital
 *    or group (the scan's anchor) with the shared fly-to, until nothing is
 *    SEEN and the lock has run (or the cap); none to reach ⇒ it carries on.
 * Every stance watches, Hold fire included: running is not firing. AI pilots
 * use the player's controls only (#19: no cheats; the die decides).
 *
 * Followers (a flock follower) never roll here: the pack leader posts its
 * roll (`view.squadMorale`) and each follower takes it on its next beat, so a
 * pack runs (or stays) together instead of shedding single ships. A Flee is
 * flown along the leader's line; a Fall back or Fight on keeps it with its
 * leader. A follower of a player-flown leader (no posts) keeps flocking.
 *
 * Off (sensors switch off: `view.sees` absent) it does nothing, so intents
 * are byte-identical. Alloc-free (#14): plain fields, the board reuses its
 * entries.
 */
import type { AiEntity, AiWorldView, IAiSquadMorale } from '../../contracts/IAiBehaviour.js';
import { fnv1a32 } from '../../random/rng.js';
import { FLEE_CANCEL_FRAC, WATCH_BEAT_TICKS } from '../hostileDroneTuning.js';
import {
  MANOEUVRE_FALL_BACK, MANOEUVRE_FLEE, MANOEUVRE_HOLD, type TacticalContext,
} from '../tactics/manoeuvre.js';
import { MORALE_OUTCOME, type MoraleOutcome } from '../tactics/morale.js';
import type { CombatDecision } from '../tactics/combatDecision.js';
import type { RoleProfile } from '../tactics/roleProfiles.js';
import type { PilotMorale } from './pilotMorale.js';
import type { PilotSenses } from './pilotSenses.js';

interface SquadPost { outcome: number; tick: number; dirX: number; dirY: number }

/** Each pack leader's last threat-watch roll (`view.squadMorale`), owned by
 *  `AiController`. A leader's first post adds its entry; later posts reuse it. */
export class SquadMoraleBoard implements IAiSquadMorale {
  private readonly posts = new Map<string, SquadPost>();
  readOutcome = -1;
  readTick = -1;
  readDirX = 0;
  readDirY = 0;

  post(id: string, outcome: number, tick: number, dirX: number, dirY: number): void {
    let p = this.posts.get(id);
    if (p === undefined) { p = { outcome, tick, dirX, dirY }; this.posts.set(id, p); return; }
    p.outcome = outcome; p.tick = tick; p.dirX = dirX; p.dirY = dirY;
  }

  read(id: string): boolean {
    const p = this.posts.get(id);
    if (p === undefined) return false;
    this.readOutcome = p.outcome; this.readTick = p.tick; this.readDirX = p.dirX; this.readDirY = p.dirY;
    return true;
  }

  remove(id: string): void { this.posts.delete(id); }
  clear(): void { this.posts.clear(); }
}

export class ThreatWatch {
  /** Falling back (drop the job, fly to `anchorX/Y`). */
  fallingBack = false;
  anchorX = 0;
  anchorY = 0;
  /** Beats run (test-visible). */
  beats = 0;
  private slot = -1;
  private idHash = 0;
  /** The leader post a follower took last (no double take). */
  private takenTick = -1;

  constructor(
    private readonly senses: PilotSenses,
    private readonly moraleP: PilotMorale,
    private readonly decide: CombatDecision,
    private readonly flock: { readonly leaderId: string | null },
    private readonly role: RoleProfile,
    private readonly radius: number,
    private readonly maxHealth: number,
  ) {}

  /** A tick with no target. True ⇒ the pilot falls back: fly to `anchorX/Y`. */
  beat(self: AiEntity, view: AiWorldView, c: TacticalContext): boolean {
    const nb = view.neighbours;
    if (view.sees === undefined || nb === undefined) return false;
    const tick = view.tick;
    if (this.slot < 0) { this.idHash = fnv1a32(self.id); this.slot = this.idHash % WATCH_BEAT_TICKS; }
    if (tick % WATCH_BEAT_TICKS !== this.slot) return this.fallingBack;
    this.beats++;
    const st = view.stats;
    if (st !== undefined) st.threatWatches = (st.threatWatches ?? 0) + 1;
    c.tick = tick;
    const s = this.senses, d = this.decide, m = this.moraleP;
    s.countSides(self, nb, c, view.sees);
    s.scanSensors(self, nb, c, view.sees, view.lastKnown);
    const seen = c.sensorEnemies > 0;
    if (!seen) m.rearmThreat();
    if (d.picker.current === MANOEUVRE_FLEE) {
      // Fleeing (from here or from a fight): the clear clock, and the line
      // bent by a fresh contact (kept when the threats cancel out).
      d.flee.noteScan(tick, seen);
      this.line(self, false);
      return false;
    }
    if (this.fallingBack) {
      if ((seen || tick < m.lockUntil) && tick < m.fallBackCapUntil && c.hasAnchor) {
        this.anchorX = c.anchorX; this.anchorY = c.anchorY;
        return true;
      }
      this.fallingBack = false; // safe (or the cap ran out): back to the job
      if (d.picker.current === MANOEUVRE_FALL_BACK) d.switchTo(MANOEUVRE_HOLD, tick, c);
    }
    if (this.flock.leaderId !== null) return this.take(view, c, seen);
    if (!seen) return false;
    c.hullFrac = self.health !== undefined && this.maxHealth > 0 ? Math.max(0, Math.min(1, self.health / this.maxHealth)) : 1;
    const out = m.decide(tick, c, false, s, this.radius, this.role.moraleWeights, this.idHash);
    if (out === -1) return false;
    this.act(out, self, c, seen);
    view.squadMorale?.post(self.id, out, tick, d.flee.dirX, d.flee.dirY);
    return this.fallingBack;
  }

  /** A follower takes its leader's fresh post (posted within the last beat). */
  private take(view: AiWorldView, c: TacticalContext, seen: boolean): boolean {
    const b = view.squadMorale;
    if (b === undefined || !b.read(this.flock.leaderId!)) return false;
    const t = b.readTick;
    if (t <= this.takenTick || view.tick - t > WATCH_BEAT_TICKS) return false;
    this.takenTick = t;
    const out = b.readOutcome as MoraleOutcome;
    this.moraleP.adopt(view.tick, out);
    if (out !== MORALE_OUTCOME.Flee) return false; // Fall back / Fight on: it keeps with its leader
    this.decide.switchTo(MANOEUVRE_FLEE, view.tick, c);
    this.decide.flee.dirX = b.readDirX;
    this.decide.flee.dirY = b.readDirY;
    this.decide.flee.noteScan(view.tick, seen);
    return false;
  }

  /** Carry out a roll. */
  private act(out: MoraleOutcome, self: AiEntity, c: TacticalContext, seen: boolean): void {
    const d = this.decide, tick = c.tick;
    if (out === MORALE_OUTCOME.Flee) {
      d.switchTo(MANOEUVRE_FLEE, tick, c);
      this.line(self, true);
      d.flee.noteScan(tick, seen);
    } else if (out === MORALE_OUTCOME.FallBack && c.hasAnchor) {
      this.fallingBack = true;
      this.anchorX = c.anchorX; this.anchorY = c.anchorY;
      d.switchTo(MANOEUVRE_FALL_BACK, tick, c);
    }
  }

  /** The flee line: the threats' weighted pull away (`PilotSenses.awayX/Y`,
   *  FADING remembered ones weighted down by age). When they cancel out
   *  (pull under `FLEE_CANCEL_FRAC` of their weight) the line is kept; at
   *  the start with nothing to go on, the ship runs on along its nose. */
  private line(self: AiEntity, start: boolean): void {
    const s = this.senses, f = this.decide.flee;
    const l = Math.sqrt(s.awayX * s.awayX + s.awayY * s.awayY);
    if (s.threatW > 0 && l >= FLEE_CANCEL_FRAC * s.threatW) {
      f.dirX = s.awayX / l; f.dirY = s.awayY / l;
    } else if (start) {
      f.dirX = -Math.sin(self.angle); f.dirY = Math.cos(self.angle);
    }
  }
}
