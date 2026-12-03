/**
 * Fire Control lock status (exp/fire-control, `?ui=d`), top-centre band.
 *
 *  - Threat row (red): who is locking YOU. "⚠ LOCKED · Fighter ×2" flashes the
 *    moment a lock completes; while one only builds it reads
 *    "LOCKING YOU · Heavy 60%". Sources: the own-ship `lockedBy` slice (#16).
 *  - Missile row (red): "MISSILES INBOUND · 6 · impact 0:42 · from NE", the
 *    missiles locked on you (`inboundMissiles.ts`). FOCUS swings the camera to
 *    the nearest one and back (a look glide, `focusInbound`).
 *  - Own row: the lock you're building, "FORE → Fighter · 62%" in the group
 *    colour (yellow while the failsafe runs on a neutral).
 *
 * Percentages change ~10×/s, so this polls the render mirror at 10 Hz and
 * only re-renders when the shown text changes (never a per-frame Zustand
 * write, invariant #2). Names come from the ship kind, never an id.
 */
import { useEffect, useState } from 'react';
import { getShipKind } from '@shared-types/shipKinds';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { getGameClient } from '../net/clientSingleton';
import { swarmEntityName } from '../fleet/fleetView';
import { useUIStore } from '../state/store';
import { FAILSAFE_COLOUR, THREAT_COLOUR_HEX, groupColourHex } from './groupColours';
import { HUD } from './tokens';
import { acquiringPct, acquiringRank } from './lockPct';
import { etaText, focusInbound, summariseInbound, type FocusCamera, type InboundSummary } from './inboundMissiles';
import { useTouchClickActivate } from '../components/touchClickActivate';

export interface ThreatSummary {
  /** Every NPC locking you (`lockedByN`, else the rows' count). */
  total: number;
  /** Rows shown: the nearest lockers, completed locks first. */
  rows: number;
  locked: number;
  lockedName: string;
  acquiring: number;
  /** The closest-to-done acquiring lock. */
  acquiringName: string;
  acquiringPct: number;
}

export interface OwnLockSummary {
  group: string;
  groupIndex: number;
  target: string;
  pct: number;
  failsafe: boolean;
  /** Let go before it finished: draining back to 0. */
  losing: boolean;
}

const NO_ROWS: NonNullable<RenderMirror['localLockedBy']> = [];

function nameOf(mirror: RenderMirror, key: string): string {
  if (key.startsWith('s:')) {
    const e = mirror.swarm?.get(Number(key.slice(2)));
    return e ? swarmEntityName(mirror, e, 'Ship') : 'Ship';
  }
  const s = mirror.ships.get(key.slice(2));
  return s?.displayName ?? (s?.kind ? getShipKind(s.kind).displayName : 'Pilot');
}

/** Pure: summarise the NPC locks on the local ship. */
export function summariseThreats(mirror: RenderMirror): ThreatSummary | null {
  const list = mirror.localLockedBy ?? NO_ROWS;
  // Sensors S4: completed locks by ships your side can't see (bearing only).
  const unseen = mirror.localLockedByBearings?.length ?? 0;
  if (list.length === 0 && unseen === 0) return null;
  const total = Math.max(mirror.localLockedByTotal ?? 0, list.length) + unseen;
  const out: ThreatSummary = { total, rows: list.length + unseen, locked: 0, lockedName: '', acquiring: 0, acquiringName: '', acquiringPct: -1 };
  const lockedNames = new Set<string>();
  for (const l of list) {
    const n = nameOf(mirror, l.t);
    if (l.s === 2) { out.locked++; lockedNames.add(n); }
    else {
      out.acquiring++;
      if (l.p > out.acquiringPct) { out.acquiringPct = l.p; out.acquiringName = n; }
    }
  }
  if (out.acquiring > 0) out.acquiringPct = acquiringPct(out.acquiringPct);
  // Completed locks off the rows ride `lockedByL` (the exact count); absent,
  // the locked rows are all of them. The rest of the total is acquiring.
  const offRows = Math.max(0, (mirror.localLockedByLocked ?? 0) - out.locked);
  out.locked += offRows + unseen;
  if (unseen > 0) lockedNames.add('Unknown');
  out.acquiring = total - out.locked;
  // One kind on the rows: "Fighter" (+ " ×2" in the view). Mixed kinds or
  // locks off the rows (kinds unknown): "14 ships".
  out.lockedName = offRows === 0 && lockedNames.size === 1 ? [...lockedNames][0]! : `${out.locked} ships`;
  return out;
}

/** The total chip, shown only when lockers are off the rows: "20 ON YOU". */
export function threatTotalText(t: ThreatSummary): string | null {
  return t.total > t.rows ? `${t.total} ON YOU` : null;
}

/** Pure: the most advanced lock the pilot is still building (null = none). */
export function summariseOwnLock(mirror: RenderMirror, names: ReadonlyArray<string>): OwnLockSummary | null {
  const groups = mirror.localGroups;
  if (!groups) return null;
  let best: OwnLockSummary | null = null;
  let bestRank = -1;
  for (let gi = 0; gi < groups.length; gi++) {
    for (const l of groups[gi]!.l) {
      if (l.s === 2) continue;
      const rank = acquiringRank(l);
      if (best && rank <= bestRank) continue;
      bestRank = rank;
      best = { group: names[gi] ?? groups[gi]!.id, groupIndex: gi, target: nameOf(mirror, l.t), pct: l.p, failsafe: l.s === 0, losing: l.r === 1 };
    }
  }
  if (best) best.pct = acquiringPct(best.pct);
  return best;
}

const FLASH_CSS = '@keyframes eqxFcThreat{0%,100%{opacity:1}50%{opacity:.55}}.eqx-fc-threat-locked{animation:eqxFcThreat .6s ease-in-out infinite}@media (prefers-reduced-motion: reduce){.eqx-fc-threat-locked{animation:none}}';

/** FOCUS tap: a one-off mirror read (not per frame). */
function focus(cameraRef: { readonly current: FocusCamera | null }): void {
  const m = getGameClient()?.mirror;
  if (m && cameraRef.current) focusInbound(m, cameraRef.current);
}

function sig(t: ThreatSummary | null, o: OwnLockSummary | null, i: InboundSummary | null): string {
  return `${i ? `${i.count}|${i.etaS === null ? '-' : etaText(i.etaS)}|${i.from}` : '-'}#${t ? `${t.total}/${t.rows}|${t.locked}|${t.lockedName}|${t.acquiring}|${t.acquiringName}|${Math.floor(t.acquiringPct / 5)}` : '-'}#${
    o ? `${o.group}|${o.target}|${Math.floor(o.pct / 2)}|${o.failsafe}|${o.losing}` : '-'}`;
}

export function LockStatusBand({ scale = 1, cameraRef }: { scale?: number; cameraRef?: { readonly current: FocusCamera | null } }): JSX.Element | null {
  const { touchActivate, clickActivate } = useTouchClickActivate();
  const groupNames = useUIStore((s) => s.fcGroups);
  const [state, setState] = useState<{ t: ThreatSummary | null; o: OwnLockSummary | null; i: InboundSummary | null; k: string }>({ t: null, o: null, i: null, k: '-#-#-' });
  useEffect(() => {
    const names = groupNames.map((g) => g.name);
    const tick = (): void => {
      const m = getGameClient()?.mirror;
      if (!m) return;
      const t = summariseThreats(m);
      const o = summariseOwnLock(m, names);
      const i = summariseInbound(m);
      const k = sig(t, o, i);
      setState((prev) => (prev.k === k ? prev : { t, o, i, k }));
    };
    tick();
    const h = window.setInterval(tick, 100);
    return () => window.clearInterval(h);
  }, [groupNames]);

  const { t, o, i } = state;
  if (!t && !o && !i) return null;
  const fs = Math.max(9, Math.round(10 * scale));
  const row = { display: 'flex', alignItems: 'center', gap: 6, padding: '2px 9px', borderRadius: 4, fontFamily: HUD.font.label, fontWeight: 700, fontSize: fs, letterSpacing: 1, whiteSpace: 'nowrap' as const };
  return (
    <div data-testid="fc-lock-band" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, pointerEvents: 'none' }}>
      <style>{FLASH_CSS}</style>
      {t && (
        <div
          data-testid="fc-threats"
          data-total={t.total}
          data-locked={t.locked}
          data-acquiring={t.acquiring}
          className={t.locked > 0 ? 'eqx-fc-threat-locked' : undefined}
          style={{
            ...row,
            color: t.locked > 0 ? '#fff' : THREAT_COLOUR_HEX,
            background: t.locked > 0 ? THREAT_COLOUR_HEX : 'rgba(30,4,8,.8)',
            border: `1px solid ${THREAT_COLOUR_HEX}`,
            boxShadow: `0 0 12px ${THREAT_COLOUR_HEX}66`,
          }}
        >
          <span aria-hidden>⚠</span>
          {t.locked > 0 && (
            <span>
              {t.lockedName.endsWith(' ships')
                ? `${t.lockedName.toUpperCase()} HAVE YOU LOCKED`
                : `${t.lockedName.toUpperCase()}${t.locked > 1 ? ` ×${t.locked}` : ''} ${t.locked > 1 ? 'HAVE' : 'HAS'} YOU LOCKED`}
            </span>
          )}
          {t.locked > 0 && t.acquiring > 0 && <span style={{ opacity: 0.6 }}>|</span>}
          {t.acquiring > 0 && (
            <span>
              {t.locked > 0 ? '+ ' : ''}{t.acquiringName} LOCKING ON YOU <span style={{ fontFamily: HUD.font.num }}>{t.acquiringPct}%</span>
            </span>
          )}
          {threatTotalText(t) !== null && (
            <span data-testid="fc-threat-total" data-total={t.total} style={{ opacity: 0.8 }}>· {threatTotalText(t)}</span>
          )}
        </div>
      )}
      {i && (
        <div
          data-testid="fc-missiles-inbound"
          data-count={i.count}
          data-from={i.from}
          className="eqx-fc-threat-locked"
          style={{ ...row, color: '#fff', background: THREAT_COLOUR_HEX, border: `1px solid ${THREAT_COLOUR_HEX}`, boxShadow: `0 0 12px ${THREAT_COLOUR_HEX}66` }}
        >
          <span aria-hidden>⚠</span>
          <span>MISSILE{i.count > 1 ? 'S' : ''} INBOUND</span>
          <span style={{ fontFamily: HUD.font.num }}>· {i.count}</span>
          {i.etaS !== null && <span>· IMPACT <span style={{ fontFamily: HUD.font.num }}>{etaText(i.etaS)}</span></span>}
          <span>· FROM {i.from}</span>
          {cameraRef && (
            <button
              type="button"
              data-testid="fc-missiles-focus"
              onTouchStart={touchActivate(() => focus(cameraRef))}
              onClick={clickActivate(() => focus(cameraRef))}
              style={{ pointerEvents: 'auto', font: 'inherit', fontSize: fs, letterSpacing: 1, color: '#fff', background: 'rgba(0,0,0,.3)', border: '1px solid #fff', borderRadius: 3, padding: '0 6px', cursor: 'pointer' }}
            >
              FOCUS
            </button>
          )}
        </div>
      )}
      {o && (
        <div
          data-testid="fc-own-lock"
          data-pct={o.pct}
          data-losing={o.losing ? '1' : '0'}
          style={{
            ...row,
            color: o.failsafe ? `#${FAILSAFE_COLOUR.toString(16)}` : groupColourHex(o.groupIndex),
            background: 'rgba(6,10,20,.75)',
            border: `1px solid ${o.failsafe ? `#${FAILSAFE_COLOUR.toString(16)}` : groupColourHex(o.groupIndex)}`,
          }}
        >
          <span>{o.group.toUpperCase()} → {o.target}</span>
          <span style={{ opacity: 0.7 }}>{o.losing ? 'LOSING LOCK' : o.failsafe ? 'FAILSAFE' : 'LOCKING'}</span>
          <span style={{ fontFamily: HUD.font.num }}>{o.pct}%</span>
          <span style={{ width: 46, height: 3, background: 'rgba(255,255,255,.15)', borderRadius: 2, overflow: 'hidden' }}>
            <span style={{ display: 'block', height: '100%', width: `${o.pct}%`, background: 'currentColor' }} />
          </span>
        </div>
      )}
    </div>
  );
}
