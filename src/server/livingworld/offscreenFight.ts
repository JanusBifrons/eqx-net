/**
 * Off-screen fight resolver (empty-sectors plan, S6a; owner pick: dice).
 *
 * When forces clash in a sleeping sector, the fight is resolved in rounds
 * instead of simulated. Pure and deterministic: the same ships and seed give
 * the same fight, round by round, so S6c can pace it over game time and a
 * player arriving mid-fight wakes the sector with the state so far.
 *
 * No second set of numbers (CLAUDE.md "no parallel systems"):
 *  - damage per round = each mount's catalogue weapon (`getWeapon`: damage
 *    per `cooldownTicks` + `chargeTicks`, at 60 game ticks a second), times
 *    `weaponTargetFactor` per layer (shield first, then hull);
 *  - anti-fighter vs anti-capital = tracking: a mount's size
 *    (`mountSizeOf`, `MOUNT_SIZE_TUNING.radius`) against the target's radius;
 *  - retreat = the real morale dice: a `MoraleTracker` per ship fires the
 *    same triggers (hull 50 / 25 %, burst, outnumbered, capital lost), and
 *    `rollMorale` with the kind's `roleProfile(aiRole).moraleWeights` decides
 *    fight on / fall back (sit out a few rounds) / flee (leaves the fight).
 * The resolver's own knobs (dice, pacing, wrecks) are `OffscreenFightOptions`.
 *
 * Sensors S7c (owner pick 2026-12-02: a spot roll each round): with
 * `opts.sensors` on, every ship in the fight rolls once a round to be seen,
 * with the live odds (`spotChance(signatureFor(kind))`, the same die
 * `SensorPicture` rolls to acquire a contact); an unseen ship cannot be picked
 * as a target that round. Switch off: no roll, no extra rng draw, today's
 * fight exactly.
 *
 * Sensors S7g: with the switch on, morale counts only the enemies the side
 * has SPOTTED (SEEN this round, or FADING: seen within `FADE_SECONDS`, judged
 * by the live `contactState` on round times). Allies always count. Off: every
 * enemy counts, as before.
 */
import { getWeapon, weaponTargetFactor, type WeaponId } from '../../core/combat/WeaponCatalogue.js';
import {
  MoraleTracker,
  MORALE_OUTCOME,
  moraleSeed,
  rollMorale,
  type MoraleInputs,
} from '../../core/ai/tactics/morale.js';
import { roleProfile } from '../../core/ai/tactics/roleProfiles.js';
import { fnv1a32, stream, type Rng } from '../../core/random/rng.js';
import { signatureFor } from '../../shared-types/combat/lockProfile.js';
import { contactState, SENSOR_GONE, spotChance } from '../../shared-types/sensors/spotting.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import { MOUNT_SIZE_TUNING, mountSizeOf, sizeClassOf } from '../../shared-types/shipScale/tuning.js';
import { OFFSCREEN_FIGHT_OPTIONS, type OffscreenFightOptions } from './OffscreenFightOptions.js';

const TICKS_PER_SECOND = 60;

export type FightShipState = 'fighting' | 'fallingBack' | 'fled' | 'destroyed';

/** One ship going into a fight. */
export interface FightShipInput {
  readonly id: string;
  readonly kind: string;
  /** Current hull and shield (absolute); default full. */
  readonly hull?: number;
  readonly shield?: number;
  /** Max hull override (elites: `droneMaxHealthOf`); default the kind's. */
  readonly maxHull?: number;
}

export interface FightShip {
  readonly id: string;
  readonly kind: ShipKind;
  readonly side: 0 | 1;
  readonly maxHull: number;
  hull: number;
  shield: number;
  state: FightShipState;
  /** Rounds left sitting out a FallBack. */
  fallBackLeft: number;
  /** Round it was destroyed or fled (−1 while in the fight). */
  leftAtRound: number;
  readonly morale: MoraleTracker;
  readonly idHash: number;
  readonly isCapital: boolean;
  /** Sensors S7c: chance an enemy spots this ship on one round's roll
   *  (`spotChance(signatureFor(kind))`, the live acquire odds). */
  readonly spotChance: number;
  /** Sensors S7c: seen by the other side this round (always true with the
   *  sensors switch off). Only a seen ship can be picked as a target. */
  spotted: boolean;
  /** Sensors S7g: fight ms of the last round the other side spotted it (NaN
   *  = never). Unused with the switch off. */
  lastSpottedMs: number;
  /** Sensors S7g: the other side counts it for morale this round (SEEN or
   *  FADING; always true with the switch off). */
  known: boolean;
  /** Damage per round per weapon, before dice, tracking and layer factors. */
  readonly guns: readonly { readonly weapon: WeaponId; readonly perRound: number; readonly mountRadius: number }[];
}

export interface Fight {
  readonly ships: readonly FightShip[];
  readonly opts: OffscreenFightOptions;
  /** Rounds resolved so far. */
  round: number;
  /** Winning side once over (null = nobody left, or a stalemate). */
  winner: 0 | 1 | null;
  over: boolean;
  readonly rng: Rng;
}

function buildShip(input: FightShipInput, side: 0 | 1, opts: OffscreenFightOptions): FightShip {
  const kind = getShipKind(input.kind);
  const maxHull = input.maxHull ?? kind.maxHealth;
  const roundTicks = (opts.roundMs / 1000) * TICKS_PER_SECOND;
  const guns: { weapon: WeaponId; perRound: number; mountRadius: number }[] = [];
  for (const m of kind.mounts ?? []) {
    const def = getWeapon(m.weaponId as WeaponId);
    if (def.tractor !== undefined || !(def.damage > 0)) continue;
    const cycle = Math.max(1, def.cooldownTicks + (def.chargeTicks ?? 0));
    guns.push({
      weapon: def.id,
      perRound: def.damage * (roundTicks / cycle),
      mountRadius: MOUNT_SIZE_TUNING[mountSizeOf(m, kind)].radius,
    });
  }
  return {
    id: input.id,
    kind,
    side,
    maxHull,
    hull: Math.min(maxHull, input.hull ?? maxHull),
    shield: Math.min(kind.shieldMax, input.shield ?? kind.shieldMax),
    state: 'fighting',
    fallBackLeft: 0,
    leftAtRound: -1,
    morale: new MoraleTracker(),
    idHash: fnv1a32(input.id),
    isCapital: sizeClassOf(kind) === 'capital',
    spotChance: spotChance(signatureFor(kind)),
    spotted: true,
    lastSpottedMs: NaN,
    known: true,
    guns,
  };
}

/** Start a fight between two sides. `seed` makes it replayable. */
export function startFight(
  sideA: readonly FightShipInput[],
  sideB: readonly FightShipInput[],
  seed: number,
  opts: OffscreenFightOptions = OFFSCREEN_FIGHT_OPTIONS,
): Fight {
  const ships: FightShip[] = [];
  for (const s of sideA) ships.push(buildShip(s, 0, opts));
  for (const s of sideB) ships.push(buildShip(s, 1, opts));
  const fight: Fight = { ships, opts, round: 0, winner: null, over: false, rng: stream(seed, 'offscreen-fight') };
  settle(fight);
  return fight;
}

function inFight(s: FightShip): boolean {
  return s.state === 'fighting' || s.state === 'fallingBack';
}

/** Share of a target a gun hits: full at or above the mount's tracking size. */
export function trackingFactor(targetRadius: number, mountRadius: number, opts: OffscreenFightOptions): number {
  const ref = opts.trackingRadius * mountRadius;
  return ref > 0 ? Math.min(1, targetRadius / ref) : 1;
}

/** Damage `raw` (before layer factors) from `weapon` into `t`: shield, then hull. */
function applyHit(t: FightShip, weapon: WeaponId, raw: number): number {
  const def = getWeapon(weapon);
  let dealtHull = 0;
  let left = raw;
  if (t.shield > 0) {
    const f = weaponTargetFactor(def, 'shield');
    const absorb = Math.min(t.shield, left * f);
    t.shield -= absorb;
    left = f > 0 ? left - absorb / f : 0;
  }
  if (left > 0) {
    dealtHull = Math.min(t.hull, left * weaponTargetFactor(def, 'hull'));
    t.hull -= dealtHull;
  }
  return dealtHull;
}

const moraleIn: { -readonly [K in keyof MoraleInputs]: MoraleInputs[K] } = {
  hullFrac: 1, recentDamageRate: 0, alliesNear: 0, enemiesNear: 0,
  ownSize: 1, enemySize: 1, isCapitalNearbyFriendly: false,
};

/** Resolve one round. Returns false once the fight is over. */
export function fightRound(f: Fight): boolean {
  if (f.over) return false;
  f.round++;
  const tick = Math.round((f.round * f.opts.roundMs * TICKS_PER_SECOND) / 1000);
  const ships = f.ships;
  const damageTaken = new Float64Array(ships.length);

  // 0. Sensors S7c: each ship still in the fight rolls to be seen this round,
  //    in ship order, before any target pick. Switch off: no draw at all.
  if (f.opts.sensors === true) {
    const nowMs = f.round * f.opts.roundMs;
    for (const s of ships) {
      if (!inFight(s)) continue;
      s.spotted = f.rng.u32() / 4294967296 < s.spotChance;
      if (s.spotted) s.lastSpottedMs = nowMs;
    }
  }

  // 1. Fire: every fighting ship picks one enemy still in the fight (dice)
  //    and fires every gun at it. Damage lands after everyone fired.
  const pending: { t: number; weapon: WeaponId; raw: number }[] = [];
  for (const s of ships) {
    if (s.state !== 'fighting' || s.guns.length === 0) continue;
    const t = pickTarget(f, s);
    if (t < 0) continue;
    const target = ships[t]!;
    for (const g of s.guns) {
      const dice = 1 + f.opts.diceSpread * (2 * (f.rng.u32() / 4294967296) - 1);
      const raw = g.perRound * dice * trackingFactor(target.kind.radius, g.mountRadius, f.opts);
      pending.push({ t, weapon: g.weapon, raw });
    }
  }
  for (const p of pending) {
    const t = ships[p.t]!;
    if (t.hull <= 0) continue;
    damageTaken[p.t]! += applyHit(t, p.weapon, p.raw);
  }

  // 2. Losses; a lost capital shakes its side's morale.
  for (const s of ships) {
    if (inFight(s) && s.hull <= 0) {
      s.state = 'destroyed';
      s.leftAtRound = f.round;
      if (s.isCapital) for (const o of ships) if (o.side === s.side && inFight(o)) o.morale.noteCapitalLost();
    }
  }

  // 3. Morale: the real triggers, the real dice. S7g: an enemy counts only
  //    if spotted (SEEN or FADING); allies always count.
  if (f.opts.sensors === true) {
    const nowMs = f.round * f.opts.roundMs;
    for (const s of ships) s.known = contactState(s.lastSpottedMs, s.lastSpottedMs === nowMs, nowMs) !== SENSOR_GONE;
  }
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i]!;
    if (!inFight(s)) continue;
    if (s.state === 'fallingBack' && --s.fallBackLeft <= 0) s.state = 'fighting';
    s.morale.noteDamage(tick, damageTaken[i]!, s.maxHull);
    let allies = 0, enemies = 0, enemySize = 0, capitalFriend = false;
    for (const o of ships) {
      if (o === s || !inFight(o)) continue;
      if (o.side === s.side) { allies++; if (o.isCapital) capitalFriend = true; }
      else if (o.known) { enemies++; enemySize += o.kind.radius; }
    }
    const hullFrac = s.hull / s.maxHull;
    if (s.morale.update(tick, hullFrac, allies, enemies) === -1) continue;
    moraleIn.hullFrac = hullFrac;
    moraleIn.recentDamageRate = s.morale.windowDamageFrac(tick);
    moraleIn.alliesNear = allies;
    moraleIn.enemiesNear = enemies;
    moraleIn.ownSize = s.kind.radius;
    moraleIn.enemySize = enemySize;
    moraleIn.isCapitalNearbyFriendly = capitalFriend;
    const out = rollMorale(moraleIn, roleProfile(s.kind.aiRole).moraleWeights, moraleSeed(s.idHash, s.morale.triggerCount));
    if (out === MORALE_OUTCOME.Flee) {
      s.state = 'fled';
      s.leftAtRound = f.round;
    } else if (out === MORALE_OUTCOME.FallBack) {
      s.state = 'fallingBack';
      s.fallBackLeft = f.opts.fallBackRounds;
    }
  }

  settle(f);
  return !f.over;
}

/** A random enemy still in the fight and seen this round (S7c), or −1. */
function pickTarget(f: Fight, s: FightShip): number {
  let n = 0;
  for (const o of f.ships) if (o.side !== s.side && inFight(o) && o.hull > 0 && o.spotted) n++;
  if (n === 0) return -1;
  let k = f.rng.u32() % n;
  for (let i = 0; i < f.ships.length; i++) {
    const o = f.ships[i]!;
    if (o.side !== s.side && inFight(o) && o.hull > 0 && o.spotted && k-- === 0) return i;
  }
  return -1;
}

/** Over when a side has nobody left, nobody has a gun, or at `maxRounds`. */
function settle(f: Fight): void {
  let a = 0, b = 0, armed = 0;
  for (const s of f.ships) {
    if (!inFight(s)) continue;
    if (s.side === 0) a++; else b++;
    if (s.guns.length > 0) armed++;
  }
  if (a > 0 && b > 0 && armed > 0 && f.round < f.opts.maxRounds) return;
  f.over = true;
  f.winner = a > 0 && b === 0 ? 0 : b > 0 && a === 0 ? 1 : null;
}

/** Run a fight to the end (calibration, tests). */
export function resolveFight(
  sideA: readonly FightShipInput[],
  sideB: readonly FightShipInput[],
  seed: number,
  opts: OffscreenFightOptions = OFFSCREEN_FIGHT_OPTIONS,
): Fight {
  const f = startFight(sideA, sideB, seed, opts);
  while (fightRound(f)) { /* next round */ }
  return f;
}

/** Game ms an off-screen fight of `rounds` rounds is paced over (S6c). */
export function pacedFightMs(rounds: number, opts: OffscreenFightOptions = OFFSCREEN_FIGHT_OPTIONS): number {
  return Math.max(opts.minFightMs, rounds * opts.roundMs * opts.durationMul);
}
