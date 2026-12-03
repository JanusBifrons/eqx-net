/**
 * Contracts C5 — the dock window's supply contracts: your own dock lists and
 * posts priced orders beside (never mixed with) convoy orders, and every save
 * carries both halves; a seller at a contract dock sees "Wanted" and the
 * sector holder's cut.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const send = vi.fn();
vi.mock('../net/clientSingleton', () => ({
  getGameClient: () => ({ getRoom: () => ({ send }) }),
}));

vi.mock('../net/tradeApi', async (orig) => ({ ...(await orig<object>()), fetchFactions: async () => ({ rows: [{ factionId: 'bex-id', name: 'Bex', kind: 'player', color: 0, theirView: 0, yourView: 0 }, { factionId: 'npc-x', name: 'Guild', kind: 'guild', color: 0, theirView: 0, yourView: 0 }] }) }));
vi.mock('../identity/token', async (orig) => ({ ...(await orig<object>()), loadStoredPlayerId: () => 'me' }));

import { CargoPanel } from './CargoPanel';
import { useUIStore } from '../state/store';
import type { CargoState, FreightOrder } from '../../shared-types/messages/cargoMessages';

const state = (over: Partial<CargoState> = {}): CargoState => ({
  type: 'cargo_state', entityId: 9, open: true,
  hold: { goods: { alloy: 20 }, blueprints: [] }, used: 40, capacity: 5000,
  ship: { goods: { minerals: 30 }, blueprints: [] }, shipCapacity: 300, ...over,
});
const convoy: FreightOrder = { good: 'alloy', mode: 'import', level: 200 };
const contract: FreightOrder = { good: 'minerals', mode: 'import', level: 50, price: 40, hours: 20 };
const lastOrders = (): FreightOrder[] => (send.mock.calls.at(-1)![1] as { orders: FreightOrder[] }).orders;

describe('supply contracts in the dock window (contracts C5)', () => {
  afterEach(() => {
    send.mockReset();
    act(() => useUIStore.getState().setCargoState(null));
  });

  it('lists contracts apart from convoy orders, with what they lock', () => {
    render(<CargoPanel entityId={9} />);
    act(() => useUIStore.getState().setCargoState(state({ orders: [convoy, contract] })));
    expect(screen.getAllByTestId('freight-order')).toHaveLength(1);
    const row = screen.getByTestId('supply-contract');
    expect(row.textContent).toContain('50 wanted at 40');
    expect(row.textContent).toContain('2000');
    expect(row.textContent).toContain('20 h left');
  });

  it('posting keeps the convoy orders and the open contracts; a good with a contract is not offered again', () => {
    render(<CargoPanel entityId={9} />);
    act(() => useUIStore.getState().setCargoState(state({ orders: [convoy, contract] })));
    const goods = [...(screen.getByTestId('supply-contract-good') as HTMLSelectElement).options].map((o) => o.value);
    expect(goods).not.toContain('minerals');
    fireEvent.change(screen.getByTestId('supply-contract-good'), { target: { value: 'fuel' } });
    fireEvent.change(screen.getByTestId('supply-contract-qty'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('supply-contract-price'), { target: { value: '7' } });
    fireEvent.change(screen.getByTestId('supply-contract-hours'), { target: { value: '5' } });
    expect(screen.getByTestId('supply-contract-post').textContent).toContain('70');
    fireEvent.click(screen.getByTestId('supply-contract-post'));
    expect(lastOrders()).toEqual([convoy, contract, { good: 'fuel', mode: 'import', level: 10, price: 7, hours: 5 }]);
  });

  it('cancelling a contract keeps the convoy orders; editing convoy orders keeps the contracts', () => {
    render(<CargoPanel entityId={9} />);
    act(() => useUIStore.getState().setCargoState(state({ orders: [convoy, contract] })));
    fireEvent.click(screen.getByTestId('supply-contract-cancel'));
    expect(lastOrders()).toEqual([convoy]);
    fireEvent.click(screen.getByTestId('freight-order-remove'));
    expect(lastOrders()).toEqual([contract]);
  });

  it('a seller sees what the dock still wants and the sector holder cut; selling uses it up', () => {
    render(<CargoPanel entityId={9} />);
    act(() => useUIStore.getState().setCargoState(state({
      hold: { goods: { minerals: 2 }, blueprints: [] }, used: 0, capacity: 0,
      market: { buy: {}, sell: { minerals: 40 }, contract: { cutPct: 10 } },
    })));
    expect(screen.getByText('Wanted')).toBeTruthy();
    expect(screen.getByTestId('trade-contract-note').textContent).toContain('10%');
    const row = (): HTMLElement => screen.getByTestId('trade-row-minerals');
    expect(row().getAttribute('data-stock')).toBe('2');
    fireEvent.click(screen.getByTestId('trade-sell-minerals'));
    fireEvent.click(screen.getByTestId('trade-sell-minerals'));
    expect(row().getAttribute('data-stock')).toBe('0');
    expect((screen.getByTestId('trade-sell-minerals') as HTMLButtonElement).disabled).toBe(true);
  });

  it('D3: posts an allies deal and a free named-pilot deal beside a public one for the same good', async () => {
    render(<CargoPanel entityId={9} />);
    act(() => useUIStore.getState().setCargoState(state({ orders: [convoy, contract] })));
    fireEvent.change(screen.getByTestId('supply-contract-audience'), { target: { value: 'allies' } });
    const goods = [...(screen.getByTestId('supply-contract-good') as HTMLSelectElement).options].map((o) => o.value);
    expect(goods).toContain('minerals');
    fireEvent.change(screen.getByTestId('supply-contract-good'), { target: { value: 'minerals' } });
    fireEvent.change(screen.getByTestId('supply-contract-qty'), { target: { value: '99999' } });
    fireEvent.change(screen.getByTestId('supply-contract-price'), { target: { value: '0' } });
    expect(screen.getByTestId('supply-contract-post').textContent).toBe('Post (free)');
    fireEvent.click(screen.getByTestId('supply-contract-post'));
    expect(lastOrders().at(-1)).toMatchObject({ good: 'minerals', level: 99999, price: 0, audience: 'allies' });

    fireEvent.change(screen.getByTestId('supply-contract-audience'), { target: { value: 'pilots' } });
    const box = await screen.findByTestId('supply-contract-pilot');
    expect(screen.getByTestId('supply-contract-pilots').textContent).toContain('Bex');
    expect(screen.getByTestId('supply-contract-pilots').textContent).not.toContain('Guild');
    fireEvent.click(box);
    fireEvent.click(screen.getByTestId('supply-contract-post'));
    expect(lastOrders().at(-1)).toMatchObject({ audience: 'pilots', pilots: ['bex-id'] });
  });

  it('your dock: the grids, orders and contracts scroll as one area, so the grids never squash (bug: header sliver on a sideways phone)', () => {
    render(<CargoPanel entityId={9} />);
    act(() => useUIStore.getState().setCargoState(state({ orders: [convoy, contract] })));
    const scroll = screen.getByTestId('cargo-scroll');
    expect(scroll.getAttribute('data-orders')).toBe('1');
    expect(scroll.contains(screen.getByTestId('cargo-body'))).toBe(true);
    expect(scroll.contains(screen.getByTestId('supply-contracts'))).toBe(true);
    expect(getComputedStyle(screen.getByTestId('cargo-body')).flexShrink).toBe('0');
  });
});
