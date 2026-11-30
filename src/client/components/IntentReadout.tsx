/**
 * Ship intent S4: the top-centre readout for your selected ships in Command.
 * Row 1 is the Course, row 2 the Guns (a verb, the target, and if they are
 * not firing, why, with a timer), then one pip per weapon group. With several
 * ships selected it sums them up; a tap steps through the ships one at a time.
 * The words are `fleet/intentReadout.ts` (pure); this only reads the status
 * rows and the mirror at 4 Hz (never per frame) and lets the timers tick.
 * An EqxPrompt in the `top-center-prompt` Slot: it never places itself.
 */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { getShipKind } from '@shared-types/shipKinds';
import { EqxPrompt } from '../../ui/index.js';
import { HUD } from '../hud/tokens.js';
import { getGameClient } from '../net/clientSingleton.js';
import { shipHullPct } from '../net/shipSchemaHealth.js';
import { fleetStatusNow, getFleetStatus } from '../fleet/fleetStatus.js';
import { useFleetSelectionView } from '../fleet/useFleetSelectionView.js';
import { fleetTargetName } from '../fleet/fleetView.js';
import {
  groupIntentModel, shipIntentModel, type IntentReadoutModel, type IntentShipInput, type IntentTone,
} from '../fleet/intentReadout.js';

/** Re-read cadence: the timers tick in whole seconds, the stream is 2.5 Hz. */
export const INTENT_READOUT_TICK_MS = 250;

const TONE_COLOR: Readonly<Record<IntentTone, string>> = {
  course: HUD.color.hullOk,
  fire: HUD.color.danger,
  warn: HUD.color.manual,
  mute: HUD.color.inkDim,
};

/** The readout inputs of one selected ship, or null when it has no status row
 *  (the hull you fly reports through its own HUD, not the fleet stream). */
function shipInput(id: string): IntentShipInput | null {
  const row = getFleetStatus(id);
  if (row === undefined) return null;
  const mirror = getGameClient()?.mirror;
  const ship = mirror?.ships.get(id);
  let targetName = fleetTargetName(mirror, row.targetId);
  if (targetName === undefined && row.locks !== undefined) {
    for (const l of row.locks) if (l.locked) { targetName = fleetTargetName(mirror, l.targetId); break; }
    // Else what it is locking on to (a building lock), so "LOCKING 25 s" names it.
    if (targetName === undefined && row.locks.length > 0) targetName = fleetTargetName(mirror, row.locks[0]!.targetId);
  }
  const kind = ship?.kind !== undefined ? getShipKind(ship.kind) : undefined;
  const input: IntentShipInput = {
    row,
    hullPct: shipHullPct(ship),
    elapsedSecs: row.groupsAtMs === undefined ? 0 : Math.max(0, (fleetStatusNow() - row.groupsAtMs) / 1000),
    groupName: (gid) => kind?.slots?.find((s) => s.id === gid)?.displayName ?? gid,
  };
  if (targetName !== undefined) input.targetName = targetName;
  if (row.orderKind === 'move' && row.orderX !== undefined && row.orderY !== undefined && ship !== undefined) {
    input.courseDist = Math.hypot(row.orderX - ship.x, row.orderY - ship.y);
  }
  return input;
}

/** The model for the selection: one ship, the summary (step 0) or the
 *  `step`th ship of several, and how many selected ships report. Null when
 *  none does. */
export function readoutFor(ids: readonly string[], step: number): { model: IntentReadoutModel; reporting: number } | null {
  const inputs: IntentShipInput[] = [];
  for (const id of ids) {
    const s = shipInput(id);
    if (s !== null) inputs.push(s);
  }
  if (inputs.length === 0) return null;
  const n = inputs.length;
  if (n === 1) return { model: shipIntentModel(inputs[0]!), reporting: 1 };
  const i = step % (n + 1);
  return { model: i === 0 ? groupIntentModel(inputs) : shipIntentModel(inputs[i - 1]!), reporting: n };
}

const ROWS_SX: CSSProperties = { display: 'grid', gridTemplateColumns: 'auto auto', columnGap: 6, rowGap: 1, alignItems: 'baseline', textAlign: 'left' };
const LABEL_SX: CSSProperties = { fontSize: 9, letterSpacing: '0.08em', color: HUD.color.inkFaint };
const PIPS_SX: CSSProperties = { display: 'flex', gap: 4, justifyContent: 'center', marginTop: 2 };
const PIP_SX: CSSProperties = { fontSize: 9, letterSpacing: '0.06em', padding: '0 4px', border: '1px solid', borderRadius: 3, lineHeight: 1.4 };

function ReadoutBody({ model }: { model: IntentReadoutModel }) {
  return (
    <span style={{ display: 'block' }}>
      <span style={ROWS_SX}>
        {model.lines.map((l) => (
          <span key={l.label} style={{ display: 'contents' }}>
            <span style={LABEL_SX}>{l.label}</span>
            <span style={{ color: TONE_COLOR[l.tone] }} data-testid={`intent-${l.label === 'GUNS' || l.label === 'COURSE' ? l.label.toLowerCase() : 'group'}`}>{l.text}</span>
          </span>
        ))}
      </span>
      {model.pips.length > 0 && (
        <span style={PIPS_SX}>
          {model.pips.map((p, i) => (
            <span key={i} style={{ ...PIP_SX, color: TONE_COLOR[p.tone], borderColor: TONE_COLOR[p.tone] }} data-testid="intent-pip">
              {p.secs !== undefined ? `${p.label} ${p.secs}s` : p.label}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

export function IntentReadout() {
  const view = useFleetSelectionView();
  const [step, setStep] = useState(0);
  const [tick, setTick] = useState(0);
  const idsKey = view.ids.join(',');
  // A new selection starts on its summary.
  useEffect(() => setStep(0), [idsKey]);
  useEffect(() => {
    if (!view.active) return undefined;
    const h = window.setInterval(() => setTick((t) => t + 1), INTENT_READOUT_TICK_MS);
    return () => window.clearInterval(h);
  }, [view.active]);
  // `tick` is the timer signal: re-read the rows and the mirror on it.
  const out = useMemo(() => (view.active ? readoutFor(view.ids, step) : null), [view.active, view.ids, step, tick]);
  if (out === null) return null;
  const several = out.reporting > 1;
  return (
    <EqxPrompt
      message={<ReadoutBody model={out.model} />}
      tone="plain"
      {...(several ? { onTap: () => setStep((s) => s + 1) } : {})}
      data-testid="intent-readout"
    />
  );
}
