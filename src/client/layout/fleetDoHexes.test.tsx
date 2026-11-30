import { describe, expect, it } from 'vitest';
import { fleetDoHexes } from './fleetDoHexes';
import { DO_HEX_MAX } from './doHexLayout';
import type { StripAction } from './stripActions';

const noop = (): void => {};
const btn = (key: string): StripAction => ({ kind: 'button', key, icon: null, tooltip: key, onPress: noop }) as unknown as StripAction;
const order: StripAction = {
  kind: 'flyout', key: 'order', tooltip: 'Order', value: 'defend', emptyIcon: null, onPick: noop,
  options: [{ id: 'hunt', icon: null, tooltip: 'Hunt' }, { id: 'patrol', icon: null, tooltip: 'Patrol' }],
} as unknown as StripAction;
const stance: StripAction = {
  kind: 'flyout', key: 'stance', tooltip: 'Stance', value: 'defensive', emptyIcon: null, onPick: noop,
  options: [{ id: 'defensive', icon: null, tooltip: 'Defensive' }],
} as unknown as StripAction;
const opts = { sub: null, setSub: noop, openMore: noop };
const keys = (a: StripAction[]): string[] => fleetDoHexes(a, opts).map((h) => h.key);

describe('fleetDoHexes fits the honeycomb (ship intent)', () => {
  it('no Target: Move, Stop, Stance, Patrol, More; no Hunt hex (Hunt is a standing behaviour behind More)', () => {
    expect(keys([btn('move'), btn('stop'), order, stance])).toEqual(['move', 'stop', 'stance', 'patrol', 'more']);
  });

  it('with a Target, Clear takes the free sixth cell; no other hex moves', () => {
    const k = keys([btn('move'), btn('stop'), btn('clear'), order, stance]);
    expect(k).toEqual(['move', 'stop', 'stance', 'patrol', 'more', 'clear']);
    expect(k.length).toBeLessThanOrEqual(DO_HEX_MAX);
  });
});
