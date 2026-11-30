/**
 * The do-hexes for Command with own ships selected (selection-HUD S2b): built
 * from the fleet builder's action data (`useFleetStripItems`, the same list the
 * left strip draws), so every order still goes through
 * `resolveFleetCommands` / the map pick exactly as the strip sends it.
 *
 * Owner-approved set: Stance, Hunt, Move / More, Patrol, Stop. While a ship has
 * a Target, Clear takes Patrol's cell (Patrol stays in the Orders panel) so More fits.
 * - Move: the builder's `move` button (arms the one-point move pick); the main
 *   action, thumb-nearest, lit while armed.
 * - Hunt: the builder's Order fly-out picking the Hunt mode (seek out enemies
 *   nearby); lit while the fleet is hunting. Named for what it sets: an attack
 *   on one target is the target set's Attack (ship intent S1).
 * - Patrol: the Order fly-out picking Patrol (starts the route pick); lit while
 *   patrolling.
 * - Stop: the builder's `stop` button.
 * - Stance: opens the stance choices IN the honeycomb (`stance` sub-set:
 *   each stance plus Back in the far corner); a pick sends the builder's stance
 *   order and returns.
 * - More: opens the Orders panel (every order, speed), the strip's ⚙ panel.
 * - Formation (two or more ships, formations F4): a leftover behind More on
 *   touch (`DoHexesHost`); its tap opens the `formation` sub-set, the four
 *   shapes plus Back, the current one lit; a pick holds it for the next Move.
 *
 * Pure: unit-tested; `DoHexesHost` owns the sub-set state.
 */
import { EqxIcon } from '../../ui/index.js';
import type { DoHex } from './doHexLayout.js';
import type { FleetFormationShape } from '@shared-types/messages/fleetStatusMessages';
import { FORMATION_ICON } from './fleetStripItems.js';
import type { StripAction, StripButtonAction, StripFlyoutAction } from './stripActions.js';

/** Which hex set is showing: the orders, or the stance / formation choices. */
export type FleetHexSub = 'stance' | 'formation' | null;

export interface FleetDoHexOptions {
  sub: FleetHexSub;
  setSub: (sub: FleetHexSub) => void;
  /** Opens the Orders panel (More). */
  openMore: () => void;
}

function button(actions: readonly StripAction[], key: string): StripButtonAction | null {
  const a = actions.find((x) => x.key === key);
  return a !== undefined && a.kind === 'button' ? a : null;
}

function flyout(actions: readonly StripAction[], key: string): StripFlyoutAction | null {
  const a = actions.find((x) => x.key === key);
  return a !== undefined && a.kind === 'flyout' ? a : null;
}

/** A pick-one fly-out's choices (stance, formation): one hex per option
 *  (current lit) plus Back; a pick returns to the orders. */
function choiceHexes(
  name: string, label: string, pick: StripFlyoutAction, setSub: (s: FleetHexSub) => void,
): DoHex[] {
  const out: DoHex[] = pick.options.map((o) => ({
    key: `${name}-${o.id}`,
    testId: `do-hex-${name}-${o.id}`,
    icon: o.icon,
    word: o.tooltip,
    tooltip: `${label}: ${o.tooltip}`,
    tone: o.tone === 'danger' ? 'danger' : 'neutral',
    lit: o.id === pick.value,
    onPress: () => { setSub(null); pick.onPick(o.id); },
  }));
  out.push({
    key: 'back', testId: 'do-hex-back', icon: <EqxIcon name="back" />, word: 'Back', tooltip: 'Back to orders',
    tone: 'neutral', role: 'cancel', onPress: () => setSub(null),
  });
  return out;
}

/** The fleet builder's actions the do-hexes carry (Order -> Hunt / Patrol /
 *  More, Move, Stance, Stop): the left strip leaves them out while these
 *  hexes draw (`LeftStripHost`). */
export const FLEET_HEX_KEYS: ReadonlySet<string> = new Set(['order', 'move', 'stance', 'stop', 'clear']);

/** The leftovers with the Formation fly-out turned into one hex that opens
 *  the `formation` sub-set (its icon the current shape), not a tap-to-cycle
 *  (`leftoverHex`). Every other leftover passes through. Pure. */
export function withFormationOpener(extras: readonly StripAction[], setSub: (s: FleetHexSub) => void): StripAction[] {
  return extras.map((a): StripAction => (a.kind !== 'flyout' || a.key !== 'formation' ? a : {
    kind: 'button', key: 'formation', testId: 'do-hex-formation', tooltip: a.tooltip,
    icon: FORMATION_ICON[a.value as FleetFormationShape] ?? 'formationWedge',
    onPress: () => setSub('formation'), state: a.value ?? 'wedge',
  }));
}

/** The do-hexes for the fleet builder's `actions`; [] when it has none (not Command, no own ships). */
export function fleetDoHexes(actions: readonly StripAction[], opts: FleetDoHexOptions): DoHex[] {
  if (actions.length === 0) return [];
  const order = flyout(actions, 'order');
  const stance = flyout(actions, 'stance');
  const move = button(actions, 'move');
  const stop = button(actions, 'stop');
  const clear = button(actions, 'clear');
  if (opts.sub === 'stance' && stance !== null) return choiceHexes('stance', 'Stance', stance, opts.setSub);
  const formation = flyout(actions, 'formation');
  if (opts.sub === 'formation' && formation !== null) {
    return choiceHexes('formation', 'Formation', formation, opts.setSub);
  }

  // Nearness order (doHexLayout): Move under the thumb, then Hunt, Stop,
  // Stance, Patrol, More, so the rows read "Stance Hunt Move / More Patrol Stop".
  const out: DoHex[] = [];
  if (move !== null) {
    out.push({
      key: 'move', testId: 'do-hex-move', icon: <EqxIcon name={move.icon} />, word: 'Move', tooltip: move.tooltip,
      tone: 'good', lit: move.active === true, role: 'main', onPress: move.onPress,
      state: move.active === true ? 'armed' : 'idle',
    });
  }
  if (order !== null && order.options.some((o) => o.id === 'hunt')) {
    out.push({
      key: 'hunt', testId: 'do-hex-hunt', icon: <EqxIcon name="hunt" />, word: 'Hunt',
      tooltip: 'Hunt: seek out enemies nearby', tone: 'danger', lit: order.value === 'hunt',
      onPress: () => order.onPick('hunt'),
    });
  }
  if (stop !== null) {
    out.push({
      key: 'stop', testId: 'do-hex-stop', icon: <EqxIcon name={stop.icon} />, word: 'Stop', tooltip: stop.tooltip,
      tone: 'neutral', onPress: stop.onPress,
    });
  }
  if (clear !== null) {
    out.push({
      key: 'clear', testId: 'do-hex-clear', icon: <EqxIcon name={clear.icon} />, word: 'Clear', tooltip: clear.tooltip,
      tone: 'neutral', onPress: clear.onPress,
    });
  }
  if (stance !== null) {
    const current = stance.options.find((o) => o.id === stance.value);
    out.push({
      key: 'stance', testId: 'do-hex-stance', icon: current?.icon ?? stance.emptyIcon, word: 'Stance',
      tooltip: stance.tooltip, tone: 'neutral', onPress: () => opts.setSub('stance'),
    });
  }
  // Clear (a ship has a Target) takes Patrol's cell so More still fits the
  // honeycomb (DO_HEX_MAX); Patrol stays in the Orders panel behind More.
  if (clear === null && order !== null && order.options.some((o) => o.id === 'patrol')) {
    out.push({
      key: 'patrol', testId: 'do-hex-patrol', icon: <EqxIcon name="patrol" />, word: 'Patrol',
      tooltip: 'Patrol: tap points for a route', tone: 'patrol', lit: order.value === 'patrol',
      onPress: () => order.onPick('patrol'),
    });
  }
  out.push({
    key: 'more', testId: 'do-hex-more', icon: <EqxIcon name="orders" />, word: 'More', tooltip: 'More orders',
    tone: 'primary', onPress: opts.openMore,
  });
  return out;
}
