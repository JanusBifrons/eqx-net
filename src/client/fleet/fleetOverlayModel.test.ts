/**
 * RTS slice 15a: the main thread turns fleet status rows into the renderer's
 * compact overlay model and pushes it only when the status version moves.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IRenderer } from '@core/contracts/IRenderer';
import { applyFleetStatus, getFleetStatus, getFleetStatusVersion, resetFleetStatus, type FleetStatusUpdate } from './fleetStatus.js';
import { buildFleetOverlayModel, overlayShipFor, pushFleetOverlayModelIfChanged } from './fleetOverlayModel.js';

const row = (id: string, over: Partial<FleetStatusUpdate> = {}): FleetStatusUpdate => ({
  id, mode: 'defend', stance: 'defensive', activity: 'guarding', targetId: null, ...over,
});

describe('fleetStatus slice-15a fields', () => {
  beforeEach(() => resetFleetStatus());
  it('stores orderX / orderY / route / escortId', () => {
    applyFleetStatus([row('a', { orderKind: 'move', orderX: 5, orderY: 6, route: [[1, 2]], escortId: 'b' })]);
    expect(getFleetStatus('a')).toMatchObject({ orderX: 5, orderY: 6, route: [[1, 2]], escortId: 'b' });
  });
  it('an equal route in a new array does not bump the version; a changed one does', () => {
    applyFleetStatus([row('a', { route: [[1, 2], [3, 4]] })]);
    const v = getFleetStatusVersion();
    applyFleetStatus([row('a', { route: [[1, 2], [3, 4]] })]);
    expect(getFleetStatusVersion()).toBe(v);
    applyFleetStatus([row('a', { route: [[1, 2], [3, 5]] })]);
    expect(getFleetStatusVersion()).toBe(v + 1);
    applyFleetStatus([row('a', { route: [[1, 2], [3, 5]], orderX: 1 })]);
    expect(getFleetStatusVersion()).toBe(v + 2);
  });
});

describe('fleetStatus gone-Target mark', () => {
  beforeEach(() => resetFleetStatus());
  it('only a new point bumps the version (the age ticks every send); dropping the mark does', () => {
    applyFleetStatus([row('a', { targetLost: { x: 1, y: 2, ageSecs: 0 } })]);
    const v = getFleetStatusVersion();
    applyFleetStatus([row('a', { targetLost: { x: 1, y: 2, ageSecs: 0.5 } })]);
    expect(getFleetStatusVersion()).toBe(v);
    applyFleetStatus([row('a', { targetLost: { x: 3, y: 2, ageSecs: 0 } })]);
    expect(getFleetStatusVersion()).toBe(v + 1);
    applyFleetStatus([row('a')]);
    expect(getFleetStatusVersion()).toBe(v + 2);
    expect(getFleetStatus('a')!.targetLost).toBeUndefined();
  });
});

describe('overlayShipFor', () => {
  it('maps squad + move destination', () => {
    expect(overlayShipFor('a', row('a', { squadId: 'sq', orderKind: 'move', orderX: 1, orderY: 2 })))
      .toEqual({ id: 'a', squadId: 'sq', orderKind: 'move', destX: 1, destY: 2 });
  });
  it('maps an attack order to its target', () => {
    expect(overlayShipFor('a', row('a', { orderKind: 'attack', targetId: 'swarm-3' })))
      .toEqual({ id: 'a', squadId: null, orderKind: 'attack', targetId: 'swarm-3' });
  });
  it('the Target draws beside a Move: its own slot (ship intent S1)', () => {
    const s = overlayShipFor('a', row('a', { targetId: 'swarm-3', orderKind: 'move', orderX: 9, orderY: 8 }));
    expect(s).toMatchObject({ targetId: 'swarm-3', destX: 9, destY: 8, orderKind: 'move' });
    expect(overlayShipFor('a', row('a', { mode: 'hunt' }))).toEqual({ id: 'a', squadId: null, orderKind: null });
  });
  it('patrol route and escort show only while no direct order runs', () => {
    expect(overlayShipFor('a', row('a', { mode: 'patrol', route: [[0, 0], [1, 1]] })).route).toEqual([[0, 0], [1, 1]]);
    expect(overlayShipFor('a', row('a', { escortId: 'c' })).escortId).toBe('c');
    const ordered = overlayShipFor('a', row('a', { mode: 'patrol', route: [[0, 0], [1, 1]], orderKind: 'move', orderX: 9, orderY: 9 }));
    expect(ordered.route).toBeUndefined();
  });
  it('Target lines (ship intent S3): firing when any group fires, and the gone-Target mark', () => {
    // Between shots the gate answers 'reloading' (it passed lock, reach, bearing
    // and line first): the 2.5 Hz stream almost never samples the firing tick
    // itself, so a reloading group IS a firing one (live stills, 2026-11-30).
    expect(overlayShipFor('a', row('a', { targetId: 's', groups: [{ id: 'g1', hold: 'reloading' }] })).targetFiring).toBe(true);
    expect(overlayShipFor('a', row('a', { targetId: 's', groups: [{ id: 'g1', hold: 'friendly_in_line' }, { id: 'g2', hold: 'no_energy' }] })).targetFiring).toBeUndefined();
    expect(overlayShipFor('a', row('a', { targetId: 's', groups: [{ id: 'g1' }, { id: 'g2', hold: 'firing' }] })).targetFiring).toBe(true);
    expect(overlayShipFor('a', row('a', { targetLost: { x: 4, y: -5, ageSecs: 0.5 } })))
      .toMatchObject({ lostX: 4, lostY: -5, lostAgeSecs: 0.5 });
  });
  it('the model is structured-cloneable', () => {
    const s = overlayShipFor('a', row('a', { route: [[0, 0], [1, 1]] }));
    expect(structuredClone(s)).toEqual(s);
  });
});

describe('pushFleetOverlayModelIfChanged', () => {
  beforeEach(() => resetFleetStatus());
  it('pushes once per version change and never on unchanged frames', () => {
    const setFleetOverlayModel = vi.fn();
    const r = { setFleetOverlayModel } as unknown as IRenderer;
    let last = getFleetStatusVersion();
    last = pushFleetOverlayModelIfChanged(r, last);
    expect(setFleetOverlayModel).not.toHaveBeenCalled();
    applyFleetStatus([row('a', { squadId: 'sq' }), row('b', { squadId: 'sq' })]);
    last = pushFleetOverlayModelIfChanged(r, last);
    last = pushFleetOverlayModelIfChanged(r, last);
    expect(setFleetOverlayModel).toHaveBeenCalledTimes(1);
    expect(setFleetOverlayModel.mock.calls[0]![0]).toEqual(buildFleetOverlayModel());
    expect(buildFleetOverlayModel().ships.map((s) => s.squadId)).toEqual(['sq', 'sq']);
    resetFleetStatus();
    pushFleetOverlayModelIfChanged(r, last);
    expect(setFleetOverlayModel).toHaveBeenCalledTimes(2);
    expect(setFleetOverlayModel.mock.calls[1]![0]).toEqual({ ships: [] });
  });
});
