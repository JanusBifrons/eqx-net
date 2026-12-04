/**
 * Factions F3 T1 — the faction turn. Every NPC faction that keeps money (the
 * region powers, the traders guild, the companies and the raider bands:
 * `earnsMoney`) gets a turn every 3 to 5 game minutes: it LOOKS at what it
 * owns, PICKS a move it can really do, ACTS through the game's own systems,
 * and the turn is LOGGED (server event log + gameplay audit log).
 *
 * Moves (F4): a move says whether the faction can do it from its look, and
 * acts; the first doable one in the list that is off its cool-down and really
 * happens wins (`act` may still refuse, e.g. the treasury is short), so Hold
 * stays last as the fallback. The F4 empire moves run for the four region
 * powers only (`powersOnly`); the F5 company moves for the companies only
 * (`companiesOnly`: the minor companies, never the raider bands or the
 * traders guild); the AI leaders later pick from the same list.
 *
 * Driven by the Living World's control tick (game time, `livingWorldBoot`),
 * beside the flagship and event directors. Turns are spread out: each
 * faction's first turn falls at its own offset in the first interval, and at
 * most `FACTION_TURNS_PER_TICK` run in one tick (a long downtime makes many
 * due at once; they drain over a few ticks, each faction once). Saved as one
 * `economy_state` row (`faction_turns`), at most every `FACTION_TURN_SAVE_MS`
 * and on shutdown; a restart of any length resumes each faction's schedule.
 */
import { z } from 'zod';
import { auditEvent } from '../audit/GameplayAuditLog.js';
import { serverLogEvent } from '../debug/ServerEventLog.js';
import { gameNow } from '../time/gameTime.js';
import { REGION_POWER_IDS, npcFactionDef } from '../../shared-types/factions.js';

/** Shortest and longest gap between one faction's turns (game ms). */
export const FACTION_TURN_MIN_MS = 3 * 60_000;
export const FACTION_TURN_MAX_MS = 5 * 60_000;
/** At most this many faction turns in one control tick. */
export const FACTION_TURNS_PER_TICK = 8;
/** The turn schedule is saved at most this often (and on shutdown). */
export const FACTION_TURN_SAVE_MS = 30_000;
/** The `economy_state` key the schedule is saved under. */
export const FACTION_TURNS_KEY = 'faction_turns';

/** What a faction sees when it takes its turn. */
export interface FactionLook {
  faction: string;
  /** Its treasury, credits. */
  treasury: number;
  /** One of the four region powers (F4 empire moves). */
  isPower: boolean;
  /** A minor company (F5 company moves): not a raider band, not the guild. */
  isCompany: boolean;
  /** A raider band (F6 raider moves). */
  isRaider: boolean;
  nowMs: number;
}

/** One move a faction can make on its turn. */
export interface FactionMove {
  id: string;
  /** Can the faction really do it now? */
  canDo(look: FactionLook): boolean;
  /** Do it, through the game's own systems. False: it did not happen after
   *  all (nothing spent); the next move is tried. */
  act(look: FactionLook): boolean | void;
  /** After it happens, the faction can't make this move again for this long. */
  cooldownMs?: number;
}

/** Hold: the faction keeps what it has and does nothing this turn. */
export const HOLD_MOVE: FactionMove = { id: 'hold', canDo: () => true, act: () => undefined };

/** The moves, in priority order; Hold is last (always doable). */
export const FACTION_MOVES: readonly FactionMove[] = [HOLD_MOVE];

const POWERS: ReadonlySet<string> = new Set(REGION_POWER_IDS);

/** F4: the same move, made only by the four region powers. */
export function powersOnly(m: FactionMove): FactionMove {
  return { ...m, canDo: (l) => l.isPower && m.canDo(l) };
}

/** A minor company: kind `minor` but not a raider band (raiders get their own
 *  moves, F6); the traders guild is not a company. */
export function isCompanyFaction(faction: string): boolean {
  const d = npcFactionDef(faction);
  return d?.kind === 'minor' && d.specialty !== 'raider';
}

/** F5: the same move, made only by the minor companies. */
export function companiesOnly(m: FactionMove): FactionMove {
  return { ...m, canDo: (l) => l.isCompany && m.canDo(l) };
}

/** A raider band: kind `minor`, specialty `raider` (from the faction table). */
export function isRaiderFaction(faction: string): boolean {
  const d = npcFactionDef(faction);
  return d?.kind === 'minor' && d.specialty === 'raider';
}

/** F6: the same move, made only by the raider bands. */
export function raidersOnly(m: FactionMove): FactionMove {
  return { ...m, canDo: (l) => l.isRaider && m.canDo(l) };
}

/** A faction's last turn, as saved and shown in the readout. */
export interface FactionLastTurn { move: string; atMs: number; treasury: number }

interface Slot {
  nextAtMs: number;
  turns: number;
  last: FactionLastTurn | null;
  /** F4: move id → game time it may be made again. */
  cooldowns?: Record<string, number>;
}

const SavedSchema = z.record(z.string(), z.object({
  nextAtMs: z.number().finite(),
  turns: z.number().int().nonnegative(),
  last: z.object({ move: z.string(), atMs: z.number().finite(), treasury: z.number().finite() }).nullable(),
  cooldowns: z.record(z.string(), z.number().finite()).optional(),
}));

export interface FactionTurnsDeps {
  /** The factions that take turns (fixed for the run). */
  factions: readonly string[];
  treasuryOf(faction: string): number;
  /** The saved row (unvalidated JSON), or null for a fresh galaxy. */
  restore?: string | null;
  /** Write the row (`economy_state` `faction_turns`). */
  save?(payloadJson: string): void;
  now?: () => number;
  rng?: () => number;
  moves?: readonly FactionMove[];
  /** More for the dev readout (each move's own state, e.g. the trade tax). */
  extraReadout?: () => Record<string, unknown>;
}

/** A stable offset in [0, 1) per faction, so first turns are spread out. */
function spreadOf(faction: string): number {
  let h = 2166136261;
  for (let i = 0; i < faction.length; i++) { h ^= faction.charCodeAt(i); h = Math.imul(h, 16777619); }
  // Final avalanche (murmur3 fmix32): ids that differ only at the end still spread.
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export class FactionTurns {
  private readonly slots = new Map<string, Slot>();
  private readonly now: () => number;
  private readonly rng: () => number;
  private readonly moves: readonly FactionMove[];
  private dirty = false;
  private nextSaveAtMs = 0;

  constructor(private readonly deps: FactionTurnsDeps) {
    this.now = deps.now ?? gameNow;
    this.rng = deps.rng ?? Math.random;
    this.moves = deps.moves ?? FACTION_MOVES;
    const saved = FactionTurns.parse(deps.restore);
    const t = this.now();
    for (const f of deps.factions) {
      const s = saved?.[f];
      this.slots.set(f, s ? { ...s } : { nextAtMs: t + spreadOf(f) * FACTION_TURN_MAX_MS, turns: 0, last: null });
    }
  }

  /** A saved row, validated; null when absent or malformed (fresh schedule). */
  static parse(json: string | null | undefined): z.infer<typeof SavedSchema> | null {
    if (!json) return null;
    try {
      const r = SavedSchema.safeParse(JSON.parse(json));
      return r.success ? r.data : null;
    } catch { return null; }
  }

  /** Control tick: take the due turns (at most `FACTION_TURNS_PER_TICK`,
   *  most overdue first), then save if due. */
  tick(nowMs: number): void {
    for (let n = 0; n < FACTION_TURNS_PER_TICK; n++) {
      let due: string | null = null;
      let at = Infinity;
      for (const [f, s] of this.slots) if (s.nextAtMs <= nowMs && s.nextAtMs < at) { due = f; at = s.nextAtMs; }
      if (due === null) break;
      this.take(due, nowMs);
    }
    if (this.dirty && nowMs >= this.nextSaveAtMs) this.persist(nowMs);
  }

  /** Write the schedule now (also on shutdown). */
  persist(nowMs = this.now()): void {
    this.nextSaveAtMs = nowMs + FACTION_TURN_SAVE_MS;
    this.dirty = false;
    this.deps.save?.(JSON.stringify(Object.fromEntries(this.slots)));
  }

  /** Each faction's last turn and when its next is due (dev readout). */
  readout(): Record<string, { last: FactionLastTurn | null; turns: number; nextAtMs: number; cooldowns?: Record<string, number> }> {
    const out: Record<string, { last: FactionLastTurn | null; turns: number; nextAtMs: number; cooldowns?: Record<string, number> }> = {};
    for (const [f, s] of this.slots) out[f] = { last: s.last, turns: s.turns, nextAtMs: s.nextAtMs, ...(s.cooldowns ? { cooldowns: s.cooldowns } : {}) };
    return out;
  }

  /** The moves' own state for the dev readout. */
  extras(): Record<string, unknown> {
    return this.deps.extraReadout?.() ?? {};
  }

  /** Dev: make `moveId` now for `faction` (its checks and cool-down still
   *  apply). The move made, or why not. Does not move the turn schedule. */
  forceMove(faction: string, moveId: string, nowMs = this.now()): { ok: boolean; reason?: string } {
    const slot = this.slots.get(faction);
    if (!slot) return { ok: false, reason: 'no such faction' };
    const move = this.moves.find((m) => m.id === moveId);
    if (!move) return { ok: false, reason: 'no such move' };
    const look = this.lookAt(faction, nowMs);
    if (!this.ready(slot, move, look)) return { ok: false, reason: 'cannot do it now' };
    if (move.act(look) === false) return { ok: false, reason: 'refused' };
    this.made(faction, slot, move, look);
    return { ok: true };
  }

  private lookAt(faction: string, nowMs: number): FactionLook {
    return { faction, treasury: this.deps.treasuryOf(faction), isPower: POWERS.has(faction), isCompany: isCompanyFaction(faction), isRaider: isRaiderFaction(faction), nowMs };
  }

  private ready(slot: Slot, m: FactionMove, look: FactionLook): boolean {
    return (slot.cooldowns?.[m.id] ?? -Infinity) <= look.nowMs && m.canDo(look);
  }

  private take(faction: string, nowMs: number): void {
    const slot = this.slots.get(faction)!;
    const look = this.lookAt(faction, nowMs);
    let move = HOLD_MOVE;
    for (const m of this.moves) {
      if (!this.ready(slot, m, look)) continue;
      if (m.act(look) === false) continue;
      move = m;
      break;
    }
    this.made(faction, slot, move, look);
    slot.turns++;
    slot.nextAtMs = nowMs + FACTION_TURN_MIN_MS + this.rng() * (FACTION_TURN_MAX_MS - FACTION_TURN_MIN_MS);
  }

  private made(faction: string, slot: Slot, move: FactionMove, look: FactionLook): void {
    slot.last = { move: move.id, atMs: look.nowMs, treasury: look.treasury };
    if (move.cooldownMs !== undefined) (slot.cooldowns ??= {})[move.id] = look.nowMs + move.cooldownMs;
    this.dirty = true;
    serverLogEvent('faction_turn', { faction, move: move.id, treasury: look.treasury });
    auditEvent({ event: 'faction_turn', faction, move: move.id, treasury: look.treasury });
  }
}
