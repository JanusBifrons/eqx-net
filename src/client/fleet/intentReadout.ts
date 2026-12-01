/**
 * Ship intent S4: the top-centre readout's words, as pure data. Row 1 is the
 * Course (where the ship goes), row 2 the Guns (what they do, and if they are
 * not firing, why), then one pip per weapon group. Every reason comes from
 * the server's fire-hold code (`FIRE_HOLD_REASONS`, recorded where the real
 * gate refused), never worked out again here (#15). Timers are the sent
 * seconds counted down locally (`fleetGroupSecsNow`, game time).
 */
import { FIRE_HOLD_REASONS, type FireHoldReason } from '@shared-types/fireHold';
import { fleetGroupSecsNow, type FleetGroupWire } from '@shared-types/messages/fleetStatusMessages';
import type { FleetStatusRow } from './fleetStatus.js';
import { describeActivity } from './fleetView.js';

/** course = green, fire = red, warn = amber, mute = grey. */
export type IntentTone = 'course' | 'fire' | 'warn' | 'mute';

export interface IntentLine {
  label: string;
  text: string;
  tone: IntentTone;
}

export interface IntentPip {
  label: string;
  tone: IntentTone;
  /** Whole seconds left on its timer (reload / lock), when one runs. */
  secs?: number;
}

export interface IntentReadoutModel {
  lines: IntentLine[];
  /** One per weapon group, only when the ship has two or more. */
  pips: IntentPip[];
}

/** One selected ship, as the readout needs it. */
export interface IntentShipInput {
  row: FleetStatusRow;
  /** The Target's name, else the name of what its guns have locked. */
  targetName?: string;
  /** Distance to the Course's end (world units), with a move order. */
  courseDist?: number;
  hullPct?: number | null;
  /** Game seconds since `row.groups` arrived. */
  elapsedSecs: number;
  /** A weapon group's name ("Primary") from its id. */
  groupName(id: string): string;
}

/** "640 m", "9.4 km", "120 km" (1 u = 1 m). */
export function formatDist(u: number): string {
  if (u < 1000) return `${Math.round(u)} m`;
  const km = u / 1000;
  return km < 100 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

/** A countdown as shown: whole seconds, rounded up ("31 s"). */
function secsText(s: number): string {
  return `${Math.ceil(s)} s`;
}

const CODE = (h: FireHoldReason): number => FIRE_HOLD_REASONS.indexOf(h);

/** The group nearest to shooting: 'firing' first, then the highest hold code
 *  (the codes run from furthest to closest to firing). */
function leadGroup(groups: readonly FleetGroupWire[] | undefined): FleetGroupWire | undefined {
  if (groups === undefined) return undefined;
  let best: FleetGroupWire | undefined;
  let bestCode = -1;
  for (const g of groups) {
    if (g.hold === undefined) continue;
    const c = g.hold === 'firing' ? Number.MAX_SAFE_INTEGER : CODE(g.hold);
    if (c > bestCode) { best = g; bestCode = c; }
  }
  return best;
}

/** A building lock's time left, from any group (the longest). */
function lockLeft(groups: readonly FleetGroupWire[] | undefined, elapsed: number): number {
  let left = 0;
  if (groups === undefined) return 0;
  for (const g of groups) if (g.lockSecs !== undefined) left = Math.max(left, fleetGroupSecsNow(g.lockSecs, elapsed));
  return left;
}

/** Row 1: where the ship goes. */
export function courseLine(s: IntentShipInput): IntentLine {
  const r = s.row;
  if (r.orderKind === 'move') {
    return { label: 'COURSE', text: s.courseDist === undefined ? 'MOVING' : `MOVING · ${formatDist(s.courseDist)}`, tone: 'course' };
  }
  switch (r.activity) {
    case 'chasing': return { label: 'COURSE', text: 'CLOSING TO RANGE', tone: 'course' };
    case 'attacking': return { label: 'COURSE', text: 'HOLDING RANGE', tone: 'mute' };
    case 'idle': return { label: 'COURSE', text: 'NONE', tone: 'mute' };
    default: {
      const moving = r.activity === 'moving' || r.activity === 'patrolling' || r.activity === 'retreating' || r.activity === 'formingUp';
      return { label: 'COURSE', text: describeActivity(r, undefined, s.hullPct ?? null).toUpperCase(), tone: moving ? 'course' : 'mute' };
    }
  }
}

/** The words for one hold code (no target name). */
function holdText(h: FireHoldReason, g: FleetGroupWire, elapsed: number, lock: number): { text: string; named: boolean } {
  switch (h) {
    case 'firing': return { text: 'FIRING', named: true };
    case 'no_guns': return { text: 'NO GUNS', named: false };
    case 'no_lock': return lock > 0 ? { text: `LOCKING ${secsText(lock)}`, named: true } : { text: 'NO LOCK', named: true };
    case 'out_of_reach': return { text: 'OUT OF RANGE', named: true };
    case 'off_bearing': return { text: 'TURNING GUNS', named: true };
    case 'line_blocked': return { text: 'HOLDING · line blocked', named: false };
    case 'friendly_in_line': return { text: 'HOLDING · friendly in the line', named: false };
    case 'reloading': {
      const left = g.readySecs === undefined ? 0 : fleetGroupSecsNow(g.readySecs, elapsed);
      return { text: left > 0 ? `RELOADING ${secsText(left)}` : 'RELOADING', named: true };
    }
    case 'no_energy': return { text: 'NO POWER', named: false };
    case 'charging': {
      const left = g.readySecs === undefined ? 0 : fleetGroupSecsNow(g.readySecs, elapsed);
      return { text: left > 0 ? `CHARGING ${secsText(left)}` : 'CHARGED', named: true };
    }
  }
}

/** Row 2: what the guns do and, when they are not firing, why. */
export function gunsLine(s: IntentShipInput): IntentLine {
  const r = s.row;
  const name = s.targetName;
  const withName = (t: string): string => (name !== undefined ? `${t} · ${name}` : t);
  if (r.stance === 'holdFire') return { label: 'GUNS', text: withName('HOLD FIRE'), tone: 'warn' };
  const lead = leadGroup(r.groups);
  if (lead?.hold === 'firing') return { label: 'GUNS', text: withName('FIRING'), tone: 'fire' };
  if (r.targetId === null && r.targetLost !== undefined && lead === undefined) {
    return { label: 'GUNS', text: 'TARGET GONE · none in reach', tone: 'warn' };
  }
  const lock = lockLeft(r.groups, s.elapsedSecs);
  if (lead !== undefined && lead.hold !== undefined) {
    const h = holdText(lead.hold, lead, s.elapsedSecs, lock);
    return { label: 'GUNS', text: h.named ? withName(h.text) : h.text, tone: 'warn' };
  }
  if (lock > 0) return { label: 'GUNS', text: withName(`LOCKING ${secsText(lock)}`), tone: 'warn' };
  if (r.targetId === null && name === undefined) return { label: 'GUNS', text: 'RESTING · no target', tone: 'mute' };
  // No fresh fire-gate answer: the guns are not pulling the trigger. Say
  // what the locks say (a fact), never a guessed why.
  const lockOn = r.targetId !== null ? r.locks?.find((l) => l.targetId === r.targetId) : r.locks?.find((l) => l.locked);
  if (lockOn?.locked === true) return { label: 'GUNS', text: withName('LOCKED'), tone: 'warn' };
  return { label: 'GUNS', text: withName('NO LOCK'), tone: 'warn' };
}

/** One pip per weapon group, coloured by its own state; none for one group. */
export function groupPips(s: IntentShipInput): IntentPip[] {
  const groups = s.row.groups;
  if (groups === undefined || groups.length < 2) return [];
  return groups.map((g) => {
    const label = s.groupName(g.id).toUpperCase();
    if (g.hold === 'firing') return { label, tone: 'fire' as const };
    if (g.hold === 'reloading' && g.readySecs !== undefined) {
      const left = fleetGroupSecsNow(g.readySecs, s.elapsedSecs);
      return left > 0 ? { label, tone: 'warn' as const, secs: Math.ceil(left) } : { label, tone: 'warn' as const };
    }
    if (g.lockSecs !== undefined && g.lockSecs > 0) {
      const left = fleetGroupSecsNow(g.lockSecs, s.elapsedSecs);
      if (left > 0) return { label, tone: 'warn' as const, secs: Math.ceil(left) };
    }
    if (g.hold !== undefined) return { label, tone: 'warn' as const };
    return { label, tone: 'mute' as const };
  });
}

/** The readout for one ship. */
export function shipIntentModel(s: IntentShipInput): IntentReadoutModel {
  return { lines: [courseLine(s), gunsLine(s)], pips: groupPips(s) };
}

/** The readout for several ships: how many fire / reload / hold, how many move.
 *  Tapping it steps through the ships one at a time (the component). */
export function groupIntentModel(ships: readonly IntentShipInput[]): IntentReadoutModel {
  let firing = 0, reloading = 0, holding = 0, resting = 0, moving = 0;
  let reloadMax = 0;
  for (const s of ships) {
    if (s.row.orderKind === 'move') moving++;
    const g = gunsLine(s);
    if (g.tone === 'fire') firing++;
    else if (g.text.startsWith('RELOADING')) {
      reloading++;
      for (const gr of s.row.groups ?? []) {
        if (gr.hold === 'reloading' && gr.readySecs !== undefined) reloadMax = Math.max(reloadMax, fleetGroupSecsNow(gr.readySecs, s.elapsedSecs));
      }
    } else if (g.tone === 'warn') holding++;
    else resting++;
  }
  const parts: string[] = [];
  if (firing > 0) parts.push(`${firing} FIRING`);
  if (reloading > 0) parts.push(reloadMax > 0 ? `${reloading} RELOADING ${secsText(reloadMax)}` : `${reloading} RELOADING`);
  if (holding > 0) parts.push(`${holding} HOLDING`);
  if (resting > 0) parts.push(`${resting} RESTING`);
  return {
    lines: [
      { label: `${ships.length} SHIPS`, text: `${parts.join(' · ')}  ▸`, tone: firing > 0 ? 'fire' : holding + reloading > 0 ? 'warn' : 'mute' },
      { label: 'COURSE', text: moving > 0 ? `${moving} MOVING` : 'NONE', tone: moving > 0 ? 'course' : 'mute' },
    ],
    pips: [],
  };
}
