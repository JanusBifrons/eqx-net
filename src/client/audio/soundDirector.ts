/**
 * Sound spike: what to play this frame, read off the render mirror.
 *
 * SPIKE SHORTCUT: the client rules say SFX trigger off bus events, never
 * polling. This reads the same one-frame queues the renderer drains (effect
 * triggers, missile and shell ends) and diffs a few mirror maps (new
 * projectiles, refreshed beams, shield-down flips, new wrecks, charge masks,
 * thrust). Built for the slice, not for main: a real build moves each cue to
 * its net handler / bus event.
 *
 * Call `step` once per frame, BEFORE `consumeOneFrameTriggers`, and only on
 * frames the renderer ran (the queues are kept for the next render frame on
 * a skip frame, so reading them then would play them twice).
 */
import type { RenderMirror } from '@core/contracts/render/RenderMirror';
import type { IAudio } from '@core/contracts/IAudio';
import { isCapitalKindId } from '@core/combat/capitalHits.js';
import { getWeapon } from '@core/combat/WeaponCatalogue';
import { shellBurstSize } from '../render/art/fx/turretFx.js';
import { DISPLAY_DELAY_MS } from '../net/swarmDelaySizing.js';

/** A weapon's firing sound and how loud (pack ids). */
function shotSound(weaponId: string | undefined): { id: string; scale: number } | null {
  switch (weaponId) {
    case 'railgun': return RAIL;
    case 'naval_s': case 'naval_m': return NAVAL_S;
    case 'naval_l': case 'naval_xl': case 'naval_xxl': case 'naval_siege': return NAVAL_L;
    case 'autocannon': case 'pdc': return SMALL;
    case 'heat-seeker': return null;
    default: return LASER;
  }
}
const RAIL = { id: 'rail_fire', scale: 1 };
const NAVAL_S = { id: 'rail_fire_bed', scale: 0.5 };
const NAVAL_L = { id: 'rail_fire_bed', scale: 0.8 };
const SMALL = { id: 'laser', scale: 0.6 };
const LASER = { id: 'laser', scale: 1 };
/** A railgun hit's burst size (the third value of a `pendingShellEnds` triple). */
const RAIL_DEF = getWeapon('railgun');
const RAIL_BURST = shellBurstSize('railgun', RAIL_DEF.mode !== 'hitscan' ? RAIL_DEF.radius : 3);

/** Server ms per tick. */
const TICK_MS = 1000 / 60;
/**
 * The railgun charge, timed to the SHOT the player sees. `rail_charge` builds
 * for 6 s and peaks at 6.0 s (the railgun's 360-tick charge). The charge mask
 * comes off the newest snapshot, but the slug is drawn `DISPLAY_DELAY_MS`
 * later, so the sound runs that much behind the server's count: its peak
 * lands on the drawn shot, not on the (unseen) server fire.
 */
const CHARGE_PEAK_S = 6.0;
/** Past this point in `rail_charge` (a gun still waiting to bear, or a slow
 *  shot), the steady peak loop `rail_charge_hold` takes over. */
const CHARGE_LOOP_AT_S = 5.9;
/** A cleared mask this close to the peak was a shot (not a cancelled charge). */
const CHARGE_FULL_SLACK_S = 0.35;
/** Longest a full charge keeps sounding after its mask clears with no shot seen. */
export const CHARGE_WAIT_MAX_MS = 450;
/** The charge cuts this fast the instant the shot shows (the shot's own attack covers it). */
export const CHARGE_CUT_MS = 50;
interface ChargeState { pos: number; clearedAt: number; done: boolean }

/** A beam re-fired (its expiry jumped by at least this, ms) rather than kept burning. */
const BEAM_REFIRE_MS = 150;
/** A drone moving faster than this (world units/s) runs its engine. */
const ENGINE_MIN_SPEED = 20;
/** A new wreck waits this many frames for its pieces before it sounds at the camera. */
const WRECK_WAIT_FRAMES = 20;

export class SoundDirector {
  private seeded = false;
  private projSeen = new Set<string>();
  private projNext = new Set<string>();
  private readonly beamLast = new WeakMap<object, number>();
  private readonly localBeams = new Set<string>();
  private readonly shieldDown = new Map<string | number, boolean>();
  private readonly wrecksSeen = new Set<number>();
  private readonly wreckWait = new Map<number, number>();
  private readonly keys = new Map<string, string>();
  /** Per capital drone: how far through its charge the sound is (s), when its mask cleared. */
  private readonly charges = new Map<number, ChargeState>();
  /** AI ships (swarm entity ids) whose railgun slug first showed this frame. An AI
   *  shot is owned on the wire by `swarm-<entityId>` (AiFireResolver). */
  private readonly railShots = new Set<number>();

  constructor(private readonly audio: IAudio, private readonly now: () => number = () => performance.now()) {}

  private key(prefix: string, id: string | number): string {
    const raw = prefix + id; // TODO: alloc-debt (spike): string per lookup
    let k = this.keys.get(raw);
    if (!k) { k = raw; this.keys.set(raw, k); }
    return k;
  }

  step(m: RenderMirror, viewX: number, viewY: number, viewHalf: number): void {
    const a = this.audio;
    a.setListener(viewX, viewY, viewHalf);
    const first = !this.seeded;
    this.seeded = true;

    // ── One-frame queues ────────────────────────────────────────────────
    if (!first) {
      const fx = m.pendingEffectTriggers;
      if (fx) for (let i = 0; i < fx.length; i++) {
        const t = fx[i]!;
        switch (t.kind) {
          case 'shield-hit': case 'wall-hit': a.play('shield_hit', t.worldX, t.worldY); break;
          case 'impact': a.play('hull_hit', t.worldX, t.worldY); break;
          case 'destruction': a.play('explosion', t.worldX, t.worldY); break;
          default: break;
        }
      }
      const mx = m.pendingMissileExplosions;
      if (mx) for (let i = 0; i < mx.length; i++) a.play('explosion', mx[i]!.x, mx[i]!.y, 0.8);
      const se = m.pendingShellEnds;
      // A railgun slug's hit (its burst is the railgun's size): the heavy slam.
      if (se) for (let i = 0; i + 2 < se.length; i += 3) {
        if (se[i + 2]! >= RAIL_BURST * 0.99) a.play('rail_impact', se[i]!, se[i + 1]!);
        else a.play('explosion', se[i]!, se[i + 1]!, 0.6);
      }
    }

    // ── Shots: new projectiles (own shots on their ghost, not the echo) ──
    const local = m.localPlayerId;
    const next = this.projNext;
    next.clear();
    this.railShots.clear();
    if (m.projectiles) for (const [id, p] of m.projectiles) {
      next.add(id);
      if (first || this.projSeen.has(id)) continue;
      if (!p.isGhost && p.ownerId === local && local !== null) continue;
      const s = shotSound(p.weaponId);
      const rail = p.weaponId === 'railgun' && p.ownerId.startsWith('swarm-') ? Number(p.ownerId.slice(6)) : -1;
      if (rail >= 0) this.railShots.add(rail);
      // Only the shot whose charge was heard is the hero; any other rail shot sits in the bed.
      if (s) a.play(s === RAIL && !this.charges.has(rail) ? 'rail_fire_bed' : s.id, p.x, p.y, s.scale);
    }
    this.projNext = this.projSeen; this.projSeen = next;

    // Remote beams: pooled entries; a re-fire moves `expiresAt` on.
    if (m.remoteLasers) for (const per of m.remoteLasers.values()) for (const b of per.values()) {
      const last = this.beamLast.get(b);
      this.beamLast.set(b, b.expiresAt);
      if (first) continue;
      if (last === undefined || b.expiresAt - last >= BEAM_REFIRE_MS) a.play('laser', b.fromX, b.fromY);
    }
    // The local ship's beams: a mount starting to fire.
    const me = local !== null ? m.ships.get(local) : undefined;
    if (m.liveBeams && me) {
      for (const mount of m.liveBeams.keys()) {
        if (!this.localBeams.has(mount)) { this.localBeams.add(mount); a.play('laser', me.x, me.y); }
      }
      for (const mount of this.localBeams) if (!m.liveBeams.has(mount)) this.localBeams.delete(mount);
    } else this.localBeams.clear();

    // ── Ships (players and AI-flown hulls in `ships`) ───────────────────
    for (const [id, s] of m.ships) {
      const down = !!s.shieldDown;
      const was = this.shieldDown.get(id);
      if (was === false && down && !first) a.play('shield_break', s.x, s.y);
      this.shieldDown.set(id, down);
      if (m.thrustingShips?.has(id)) {
        const cap = isCapitalKindId(s.kind);
        a.hold(this.key('e:', id), cap ? 'engine_capital' : 'engine_small', s.x, s.y);
        if (m.boostingShips?.has(id)) a.hold(this.key('b:', id), 'boost', s.x, s.y);
      }
    }

    // ── Drones (swarm kind 1): engines, charge-up, shield breaks ────────
    if (m.swarm) for (const [eid, d] of m.swarm) {
      if (d.kind === 4 && d.wreckId !== undefined && this.wreckWait.has(d.wreckId)) {
        this.wreckSound(m, d.wreckId, d.x, d.y);
        continue;
      }
      if (d.kind !== 1) continue;
      const down = !!d.shieldDown;
      const was = this.shieldDown.get(eid);
      if (was === false && down && !first) a.play('shield_break', d.x, d.y);
      this.shieldDown.set(eid, down);
      const cap = isCapitalKindId(d.shipKind);
      const speed = Math.hypot(d.vx, d.vy);
      if (speed > ENGINE_MIN_SPEED || d.boosting) {
        a.hold(this.key('e:', eid), cap ? 'engine_capital' : 'engine_small', d.x, d.y,
          cap ? 1 : Math.min(1, 0.5 + speed / 400));
      }
      if (d.boosting) a.hold(this.key('b:', eid), 'boost', d.x, d.y);
      if (cap) this.railCharge(eid, d.chargingMask ?? 0, d.chargeStartTick, d.lastUpdateTick, d.x, d.y, first);
      else if (d.chargingMask) {
        // A lighter, faster whine for the robot's charge laser.
        a.hold(this.key('c:', eid), 'rail_charge', d.x, d.y, 0.5, 2);
      }
    }

    // ── Break-ups: a new wreck ──────────────────────────────────────────
    if (m.wrecks) for (const [wid] of m.wrecks) {
      if (this.wrecksSeen.has(wid)) continue;
      this.wrecksSeen.add(wid);
      if (!first) this.wreckWait.set(wid, 0);
    }
    for (const [wid, n] of this.wreckWait) {
      if (n >= WRECK_WAIT_FRAMES) this.wreckSound(m, wid, viewX, viewY);
      else this.wreckWait.set(wid, n + 1);
    }

    for (const eid of this.charges.keys()) if (!m.swarm?.has(eid)) this.charges.delete(eid);

    a.endFrame();
  }

  /**
   * A capital's railgun charge: join at the point the charge has reached, peak
   * on the drawn shot, cut the instant that shot shows. A cleared mask after a
   * full charge keeps the sound until the slug appears (at most
   * `CHARGE_WAIT_MAX_MS`); a cancelled charge just fades.
   */
  private railCharge(eid: number, mask: number, startTick: number | undefined, nowTick: number,
    x: number, y: number, first: boolean): void {
    let st = this.charges.get(eid);
    const fired = !first && this.railShots.size > 0 && this.railShots.has(eid);
    if (mask !== 0) {
      const pos = Math.max(0, ((nowTick - (startTick ?? nowTick)) * TICK_MS - DISPLAY_DELAY_MS) / 1000);
      if (!st) { st = { pos, clearedAt: -1, done: false }; this.charges.set(eid, st); }
      if (st.clearedAt >= 0) { st.clearedAt = -1; st.done = false; } // a new charge
      st.pos = pos;
      if (st.done) return;
      if (fired && pos >= CHARGE_PEAK_S - CHARGE_FULL_SLACK_S - DISPLAY_DELAY_MS / 1000) { this.cutCharge(eid); st.done = true; return; }
      this.holdCharge(eid, pos, x, y);
      return;
    }
    if (!st) return;
    const t = this.now();
    if (st.clearedAt < 0) {
      st.clearedAt = t;
      // Cancelled (well short of full): not held, so it fades out normally.
      if (st.done || st.pos < CHARGE_PEAK_S - CHARGE_FULL_SLACK_S - DISPLAY_DELAY_MS / 1000) { this.charges.delete(eid); return; }
    }
    if (fired) { this.cutCharge(eid); this.charges.delete(eid); return; }
    if (t - st.clearedAt > CHARGE_WAIT_MAX_MS) { this.charges.delete(eid); return; } // no shot seen: fades
    this.holdCharge(eid, st.pos + (t - st.clearedAt) / 1000, x, y);
  }

  private holdCharge(eid: number, pos: number, x: number, y: number): void {
    if (pos >= CHARGE_LOOP_AT_S) this.audio.hold(this.key('ch:', eid), 'rail_charge_hold', x, y);
    else this.audio.hold(this.key('c:', eid), 'rail_charge', x, y, 1, 1, pos);
  }

  private cutCharge(eid: number): void {
    this.audio.release(this.key('c:', eid), CHARGE_CUT_MS);
    this.audio.release(this.key('ch:', eid), CHARGE_CUT_MS);
  }

  private wreckSound(m: RenderMirror, wid: number, x: number, y: number): void {
    this.wreckWait.delete(wid);
    const w = m.wrecks?.get(wid);
    if (!w || w.rock !== undefined) return;
    if (w.parentWreck !== undefined) this.audio.play('explosion', x, y, 0.7);
    else if (isCapitalKindId(w.parentKind)) this.audio.play('capital_split', x, y);
    else this.audio.play('explosion', x, y, 1);
  }
}
