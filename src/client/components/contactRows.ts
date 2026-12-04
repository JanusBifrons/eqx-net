/**
 * Contacts overview (EVE-style list for locking far targets): pure row
 * building from the render mirror. With real-scale gun ranges (a 16" reaches
 * 38.7 km) a fighter is ~1.6 px at the zoom needed to see it, so the honest
 * way to pick a far target is a list, like the warp picker's.
 *
 * Called a few times a second while the panel is open (4 Hz, the sanctioned
 * low-cadence mirror read; never per frame, never Zustand: invariant #2), so
 * allocation here is fine. Names come from the kind, callsign or owner
 * display name, never an id (ids stay in the lock KEY, which is not shown).
 *
 * Lockable = what the lock line considers (`ColyseusClient._lgVisitSwarm` /
 * `_lgVisitShip`): NPC ships (drones and capitals, swarm kind 1), structures
 * that aren't yours (swarm kind 2) and other players' ships, whether a pilot or
 * an AI pilot flies them (never one of your own).
 *
 * Sensors S10: a base your side knows only from far away is ONE row, "Base ·
 * large", keyed `b:<owner>` (not lockable: a tap selects nothing), with a
 * "SEEN" / "seen 12s ago" chip, until one of its buildings is spotted (S8).
 */
import type { RenderMirror } from '@core/contracts/IRenderer';
import { factionDisplayName, type FactionId } from '@shared-types/factions';
import { parseOwner } from '@shared-types/relations';
import { codeAgeSec, codeState } from '@shared-types/sensors/sensorWire';
import { FADE_SECONDS, SENSOR_FADING, SENSOR_SEEN } from '@shared-types/sensors/spotting';
import { allegianceOfKind, getShipKind } from '@shared-types/shipKinds';
import { getStructureKind } from '@shared-types/structureKinds';
import { ENTITY_VISUALS, type EntityKind } from '../render/entityVisuals';
import { farIconRelation } from '../render/relationToLocal';
import { acquiringPct } from '../hud/lockPct';
import { isOwnedByMe, shipOwner, streamCentreShip } from '../render/shipOwnership';
import { factionColor as ownerColor } from '../render/galaxy/galaxyTerritories';
import { HUD } from '../hud/tokens';
import { structureOwnerLabel } from './ownerLabel';
import { FOG_GHOST, FOG_HIDDEN, FOG_LIVE } from '@shared-types/sensors/sensorFog';
import { fogOfShip, fogOfStructure, fogOfSwarm, newFogLook } from '../sensors/sensorFogView';
import { baseBlipChip, baseBlipLive, baseSizeLabel } from '../sensors/baseBlipView';

/** Sensors S2 scratch (the shared fog rule, `sensors/sensorFogView.ts`). */
const _fog = newFogLook();

/** Coarse object type (the Type column's icon / filter). */
export type ContactType = 'ship' | 'structure';
/** Stance to you (the Stance filter and the row text colour). */
export type ContactStance = 'hostile' | 'neutral' | 'friendly';

export const CONTACT_TYPE_LABEL: Readonly<Record<ContactType, string>> = { ship: 'Ship', structure: 'Structure' };
export const CONTACT_STANCE_LABEL: Readonly<Record<ContactStance, string>> = {
  hostile: 'Hostile', neutral: 'Neutral', friendly: 'Friendly',
};
/** Stance colour (owner, 2026-11-22: "neutral should be grey, the normal
 *  colour, not amber. Only green for friendly/own/allied and red for enemy"):
 *  hostile and friendly are the shared relationship colours (radar, far
 *  icons); neutral is the panel's normal ink. The contacts table's row text
 *  and the left strip's focus icon both read it. */
export const STANCE_COLOUR: Readonly<Record<ContactStance, string>> = {
  hostile: ENTITY_VISUALS.hostile.cssColor,
  neutral: HUD.color.ink,
  friendly: ENTITY_VISUALS.ship.cssColor,
};

const UNKNOWN = 'Unknown';

/** A weapon group's fire reach (the server's `groupGeometry().reach`). */
export interface GroupReach {
  id: string;
  /** Weapon (fire) reach in u. Locks reach the ship's longest gun (`shipLockRange`); this marks only what the group can shoot. */
  reach: number;
}

export interface ContactLock {
  groupId: string;
  /** 0 failsafe, 1 acquiring, 2 locked (the wire stage). */
  stage: number;
  /** Shown percent: acquiring capped at 99 (`acquiringPct`), locked 100. */
  pct: number;
}

export interface ContactRow {
  /** Lock key (`s:<entityId>` / `p:<ship mirror key>`). Never shown. */
  key: string;
  /** Icon + colour family (`render/entityVisuals.ts`). */
  icon: EntityKind;
  name: string;
  type: ContactType;
  /** Whose it is: an NPC faction's name, a pilot's name, "you"-free (yours
   *  are never contacts), or "Unknown". Never an id. */
  faction: string;
  /** The faction's colour (the ships' team colour, `teamColorOf`, as the
   *  galaxy map tints it); the default grey when unknown. 0xRRGGBB. */
  factionColor: number;
  stance: ContactStance;
  /** Centre-to-centre, game units. */
  dist: number;
  /** Hostile to you (NPC aggro, a turret aiming at you, or locking you). */
  hostile: boolean;
  /** Inside the ACTIVE group's fire reach (centre distance). */
  inActiveReach: boolean;
  /** Inside any group's fire reach. */
  inAnyReach: boolean;
  /** The active group's lock on it, else the first other group's; null = none. */
  lock: ContactLock | null;
  /** The active group's own lock on it (the row highlight). */
  activeLock: ContactLock | null;
  /** It is locking you: 0 no, 1 acquiring, 2 locked. */
  lockingYou: 0 | 1 | 2;
  /** Sensors S1b: the chip, "SEEN" or "FADING 4s" (`sensorChip`); null = no
   *  chip (sensors off, or GONE / never seen: an enemy mover is then not
   *  listed (S2), a structure or an enemy capital still is). */
  sensor: string | null;
}

/**
 * Sensors S1b: the chip for a contact whose last received code is `code`
 * (undefined = not in the picture: GONE or never seen), `elapsedSec` game
 * seconds after that list arrived. SEEN holds until the next beat says
 * otherwise; FADING counts up from the received age and the chip goes at
 * `FADE_SECONDS` (GONE).
 */
export function sensorChip(code: number | undefined, elapsedSec: number): string | null {
  const st = codeState(code);
  if (st === SENSOR_SEEN) return 'SEEN';
  if (st !== SENSOR_FADING) return null;
  const age = Math.floor(codeAgeSec(code!) + elapsedSec);
  return age < FADE_SECONDS ? `FADING ${age}s` : null;
}

/** Rows per page in the panel's table. */
export const CONTACTS_PAGE_SIZE = 8;

/**
 * Stance from the ONE relationship rule the radar and far-zoom icons use
 * (`farIconRelation`): anything hostile to you (aggro, aiming at you or
 * locking you) is hostile first, so a pilot locking you never reads as
 * friendly; other pilots and their buildings are friendly; the rest neutral
 * (a trade hauler included).
 */
export function contactStance(hostile: boolean, isPlayerSide: boolean, shipKind: string | undefined): ContactStance {
  const rel = farIconRelation(false, isPlayerSide, hostile, shipKind);
  if (hostile || rel === 'hostile') return 'hostile';
  return rel === 'friendly' || rel === 'self' ? 'friendly' : 'neutral';
}

function factionName(id: string | undefined): string | undefined {
  return id === undefined ? undefined : factionDisplayName(id as FactionId);
}

/** A structure's owner for the Faction column (`parseOwner` decides who);
 *  `id` is the owning faction (a player's is their id), '' when none. */
function structureFaction(owner: string | undefined, ownerName: string | undefined, localId: string): { faction: string; id: string; player: boolean } {
  if (owner === undefined) return { faction: UNKNOWN, id: '', player: false };
  const ref = parseOwner(owner);
  if (ref.kind === 'npc') return { faction: factionName(ref.faction) ?? ownerName ?? UNKNOWN, id: ref.faction, player: false };
  if (ref.kind === 'none') return { faction: ownerName ?? UNKNOWN, id: '', player: false };
  return { faction: structureOwnerLabel(owner, ownerName, localId), id: ref.faction, player: true };
}

/** A remembered owner field: '' = unknown. */
const orUndef = (s: string | undefined): string | undefined => (s === undefined || s === '' ? undefined : s);

/** The faction badge's letters: the first letter of each of the first two
 *  words ("Sol Dominion" → "SD", "Drones" → "D"); "?" when there is no name. */
export function factionInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return '?';
  return words.slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
}

/** "450 m", "3.2 km", "38 km" (1 km = 1,000 u). Below 10 km keeps a decimal:
 *  combat ranges are mostly a few km, and "<1 km" (the warp picker's
 *  `formatKm`) would hide every gun's reach. */
export function formatContactKm(dist: number): string {
  if (!(dist >= 0)) return '—';
  if (dist < 1000) return `${Math.round(dist / 10) * 10} m`;
  const km = dist / 1000;
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

function lockOf(groupId: string, l: { s: number; p: number }): ContactLock {
  return { groupId, stage: l.s, pct: l.s === 2 ? 100 : acquiringPct(l.p) };
}

/**
 * Pure: the lockable contacts around the local ship, unsorted: the ship I
 * fly, else (Command view, spectate) my own parked hull (`streamCentreShip`,
 * the one centre rule). Empty with neither.
 */
export function buildContactRows(
  mirror: RenderMirror,
  activeGroupId: string | null,
  reaches: ReadonlyArray<GroupReach>,
): ContactRow[] {
  const localId = mirror.localPlayerId;
  const me = streamCentreShip(mirror);
  if (!localId || !me) return [];
  let activeReach = 0;
  let anyReach = 0;
  for (const g of reaches) {
    const r = g.reach;
    if (g.id === activeGroupId) activeReach = r;
    if (r > anyReach) anyReach = r;
  }

  const lockedBy = new Map<string, number>();
  for (const l of mirror.localLockedBy ?? []) {
    if (l.s > (lockedBy.get(l.t) ?? 0)) lockedBy.set(l.t, l.s);
  }

  // Sensors S1b: chips only in a room with the sensors switch on.
  const sensors = mirror.sensors === true ? mirror.sensorContacts : undefined;
  const elapsed = sensors?.elapsedSec() ?? 0;
  const rows: ContactRow[] = [];
  const add = (
    key: string, icon: EntityKind, name: string, type: ContactType, faction: string, factionId: string,
    playerSide: boolean, shipKind: string | undefined, x: number, y: number, hostileHint: boolean,
    sensorCode: number | undefined,
  ): void => {
    const dist = Math.hypot(x - me.x, y - me.y);
    let lock: ContactLock | null = null;
    let activeLock: ContactLock | null = null;
    for (const g of mirror.localGroups ?? []) {
      for (const l of g.l) {
        if (l.t !== key) continue;
        const cl = lockOf(g.id, l);
        if (g.id === activeGroupId) activeLock = cl;
        else if (lock === null) lock = cl;
      }
    }
    const by = lockedBy.get(key) ?? 0;
    const lockingYou: 0 | 1 | 2 = by >= 2 ? 2 : by >= 1 ? 1 : 0;
    const hostile = hostileHint || lockingYou > 0;
    rows.push({
      key, icon, name, type, faction, factionColor: ownerColor(factionId), stance: contactStance(hostile, playerSide, shipKind), dist,
      hostile,
      inActiveReach: activeReach > 0 && dist <= activeReach,
      inAnyReach: anyReach > 0 && dist <= anyReach,
      lock: activeLock ?? lock,
      activeLock,
      lockingYou,
      sensor: sensors === undefined ? null : sensorChip(sensorCode, elapsed),
    });
  };

  mirror.swarm?.forEach((e, id) => {
    if (e.kind === 1) {
      if (e.warp === 2) return; // mid warp run: out of the world
      // Sensors S2: an unseen enemy is not listed; a FADING one sits where it was last seen.
      const fog = fogOfSwarm(mirror, id, e, _fog);
      if (fog === FOG_HIDDEN) return;
      const ex = fog === FOG_GHOST ? _fog.x : e.x, ey = fog === FOG_GHOST ? _fog.y : e.y;
      const hostile = e.isHostileToLocal === true;
      const name = e.eliteName ?? (e.shipKind ? getShipKind(e.shipKind).displayName : 'Ship');
      // A patrol flies for its faction, else its kind's allegiance (as its livery reads).
      const factionId = e.faction ?? allegianceOfKind(e.shipKind);
      const faction = factionName(factionId) ?? UNKNOWN;
      add(`s:${id}`, hostile ? 'hostile' : 'neutral', name, 'ship', faction, faction === UNKNOWN ? '' : factionId, false, e.shipKind, ex, ey, hostile,
        sensors?.swarm.get(id));
    } else if (e.kind === 2) {
      const st = mirror.structures?.get(id);
      if (st?.owner !== undefined && st.owner === localId) return; // your own: not lockable
      // Sensors S8: never seen = not listed; remembered (stale) = listed from the memory below.
      if (fogOfSwarm(mirror, id, e, _fog) !== FOG_LIVE) return;
      const name = e.shipKind ? getStructureKind(e.shipKind).displayName : 'Structure';
      // Sensors B2.6: no row (B2.2 hides it): the owner the side remembers.
      const memo = st === undefined ? sensors?.memory.structures.get(id) : undefined;
      const who = structureFaction(st?.owner ?? orUndef(memo?.owner), st?.ownerName ?? orUndef(memo?.ownerName), localId);
      add(`s:${id}`, 'structure', name, 'structure', who.faction, who.id, who.player, undefined, e.x, e.y,
        st?.turretTargetPlayerId === localId, sensors?.swarm.get(id));
    }
  });
  // Sensors B2.2: a stale structure is listed from the side's memory, whether or
  // not its row or pose entry reached this client (the server hides rows the side
  // cannot see); it leaves when it leaves the memory (a death the side learned of).
  // B2.6: with no row, the owner is the one the side remembers.
  sensors?.memory.structures.forEach((memo, id) => {
    if (fogOfStructure(mirror, id, _fog) !== FOG_GHOST) return;
    if (memo.owner !== '' && memo.owner === localId) return;
    const st = mirror.structures?.get(id);
    const who = structureFaction(st?.owner ?? orUndef(memo.owner), st?.ownerName ?? orUndef(memo.ownerName), localId);
    const name = memo.kind ? getStructureKind(memo.kind).displayName : 'Structure';
    add(`s:${id}`, 'structure', name, 'structure', who.faction, who.id, who.player, undefined, _fog.x, _fog.y, false, sensors.swarm.get(id));
  });
  mirror.ships.forEach((s, key) => {
    // Every other player's ship, pilot- or AI-flown (the mirror key is the
    // lock key the server resolves); never the ship you fly or your fleet.
    // Named by its hull; the pilot (`displayName`, the server's owner label) is its faction.
    if (isOwnedByMe(mirror, key, s)) return;
    const fog = fogOfShip(mirror, key, s, _fog); // sensors S2, as for NPC ships
    if (fog === FOG_HIDDEN) return;
    const name = s.kind ? getShipKind(s.kind).displayName : 'Ship';
    add(`p:${key}`, 'ship', name, 'ship', s.displayName || UNKNOWN, shipOwner(key, s), true, s.kind,
      fog === FOG_GHOST ? _fog.x : s.x, fog === FOG_GHOST ? _fog.y : s.y, false, sensors?.ships.get(key));
  });
  if (sensors !== undefined && sensors.baseMemory.blips.size > 0) {
    const nowMs = sensors.receivedAt + elapsed * 1000; // game clock (#20)
    sensors.baseMemory.blips.forEach((b, owner) => {
      if (!b.shown) return;
      const who = structureFaction(owner, undefined, localId);
      add(`b:${owner}`, 'structure', `Base · ${baseSizeLabel(b.size)}`, 'structure', who.faction, who.id, who.player, undefined, b.x, b.y, false, undefined);
      rows[rows.length - 1]!.sensor = baseBlipChip(baseBlipLive(sensors, owner), b.seenAt, nowMs);
    });
  }
  return rows;
}

/** How hard the thing under lock key `key` is locking you: 0 no, 1 acquiring, 2 locked. */
function lockingYouStage(mirror: RenderMirror, key: string): number {
  let by = 0;
  for (const l of mirror.localLockedBy ?? []) if (l.t === key && l.s > by) by = l.s;
  return by;
}

/**
 * Pure: the selection focus's stance to you, by the same inputs a contact row
 * uses (`contactStance`), so the left strip's focus icon and the contacts table
 * agree. Yours is friendly; a rock, a pod or a gone entity is null.
 */
export function focusStance(mirror: RenderMirror, focusId: string, focusKind: string): ContactStance | null {
  const localId = mirror.localPlayerId;
  if (!localId) return null;
  if (focusKind === 'ship' || focusKind === 'lingering') {
    const s = mirror.ships.get(focusId);
    if (s === undefined) return null;
    if (isOwnedByMe(mirror, focusId, s)) return 'friendly';
    return contactStance(lockingYouStage(mirror, `p:${focusId}`) > 0, true, s.kind);
  }
  if ((focusKind !== 'drone' && focusKind !== 'structure') || !focusId.startsWith('swarm-')) return null;
  const id = Number(focusId.slice(6));
  const e = mirror.swarm?.get(id);
  if (e === undefined) return null;
  const lockingYou = lockingYouStage(mirror, `s:${id}`) > 0;
  if (e.kind === 1) return contactStance(e.isHostileToLocal === true || lockingYou, false, e.shipKind);
  if (e.kind !== 2) return null;
  const st = mirror.structures?.get(id);
  if (st?.owner !== undefined && st.owner === localId) return 'friendly';
  const who = structureFaction(st?.owner, st?.ownerName, localId);
  return contactStance(st?.turretTargetPlayerId === localId || lockingYou, who.player, undefined);
}

/** A sortable column. */
export type ContactSortKey = 'name' | 'type' | 'faction' | 'dist';
export type ContactSortDir = 'asc' | 'desc';
/** Primary key first, then the secondary (the previously tapped column). */
export type ContactSort = ReadonlyArray<{ readonly key: ContactSortKey; readonly dir: ContactSortDir }>;

export const DEFAULT_CONTACT_SORT: ContactSort = [{ key: 'dist', dir: 'asc' }];

/** A header tap: the primary column flips direction; any other column becomes
 *  the primary (ascending) and the old primary its secondary, so you can
 *  cross-sort (tap Distance, then Faction = by faction, nearest first). */
export function tapContactSort(sort: ContactSort, key: ContactSortKey): ContactSort {
  const primary = sort[0];
  if (primary === undefined) return [{ key, dir: 'asc' }];
  if (primary.key === key) return [{ key, dir: primary.dir === 'asc' ? 'desc' : 'asc' }, ...sort.slice(1)];
  return [{ key, dir: 'asc' }, primary];
}

function compareBy(key: ContactSortKey, a: ContactRow, b: ContactRow): number {
  switch (key) {
    case 'dist': return a.dist - b.dist;
    case 'type': return CONTACT_TYPE_LABEL[a.type].localeCompare(CONTACT_TYPE_LABEL[b.type]);
    case 'faction': return a.faction.localeCompare(b.faction);
    case 'name': return a.name.localeCompare(b.name);
  }
}

/** Pure: sort in place by the sort keys in order, ties by distance then the
 *  lock key, so the order never jitters between polls. No cap: the panel pages. */
export function sortContacts(rows: ContactRow[], sort: ContactSort): ContactRow[] {
  rows.sort((a, b) => {
    for (const s of sort) {
      const c = compareBy(s.key, a, b);
      if (c !== 0) return s.dir === 'asc' ? c : -c;
    }
    const d = a.dist - b.dist;
    if (d !== 0) return d;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  return rows;
}

/** The table's filters; null = all. */
export interface ContactFilter {
  readonly type: ContactType | null;
  readonly faction: string | null;
  readonly stance: ContactStance | null;
}

export const NO_CONTACT_FILTER: ContactFilter = { type: null, faction: null, stance: null };

/** Pure: the rows passing every set filter (a new array). */
export function filterContacts(rows: ReadonlyArray<ContactRow>, f: ContactFilter): ContactRow[] {
  return rows.filter((r) => (f.type === null || r.type === f.type)
    && (f.faction === null || r.faction === f.faction)
    && (f.stance === null || r.stance === f.stance));
}

/** The distinct factions present, sorted (the Faction filter's options). */
export function contactFactions(rows: ReadonlyArray<ContactRow>): string[] {
  return [...new Set(rows.map((r) => r.faction))].sort((a, b) => a.localeCompare(b));
}

/** A short signature of what the panel shows, so the 4 Hz poll re-renders only
 *  when something visible changed (distance at the shown precision). */
export function contactsSignature(rows: ReadonlyArray<ContactRow>): string {
  let s = '';
  for (const r of rows) {
    s += `${r.key}|${r.name}|${r.type}|${r.faction}|${r.factionColor}|${r.stance}|${formatContactKm(r.dist)}|${r.hostile ? 1 : 0}${r.inActiveReach ? 1 : 0}${r.inAnyReach ? 1 : 0}|`
      + `${r.lock ? `${r.lock.groupId}:${r.lock.stage}:${r.lock.pct}` : '-'}|${r.activeLock ? 1 : 0}|${r.lockingYou}|${r.sensor ?? ''};`;
  }
  return s;
}
