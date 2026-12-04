/**
 * Trailer C1 (#15): a fence post stands exactly on a hex corner, shared by up
 * to three plates, and the core plate rule asks which plate its point rounds
 * into. The server tests the exact snapped pose; the client reads the
 * wire-rounded one, and half a unit flipped the answer, so the Build ghost
 * refused "plate area not clear" for a plate beside the base's fence that the
 * server accepted. The client verdict must give the server's answer for any
 * sub-unit rounding of a fence post's pose.
 */
import { describe, expect, it } from 'vitest';
import { placementRejection, type PlacementDeck } from '../../core/structures/placementRules.js';
import { snapPlacementToDeck } from '../../core/structures/deckPlacement.js';
import type { DeckSnap } from '../../core/hex/deckSnap.js';
import { OwnerPlateList } from '../../core/hex/plateSet.js';
import { deckHexCentreInto, plateCentreWorldInto, plateHexes } from '../../core/hex/plates.js';
import { structureHalfExtents } from '../../shared-types/structureKinds.js';
import { PlacementGhostVerdict } from './placementGhostVerdict.js';

const centre = (i: number, j: number): { x: number; y: number } => plateCentreWorldInto(i, j, { x: 0, y: 0 });
const hexesOf = (i: number, j: number): Array<{ x: number; y: number }> =>
  plateHexes(i, j).map((h) => deckHexCentreInto(h.q, h.r, { x: 0, y: 0 }));

/** My deck: plate (0,0) only. */
function deck(): PlacementDeck {
  return { plates: new OwnerPlateList().set('me', [0, 0]), owner: 'me' };
}

/** Every corner shared by a hex of my plate (0,0) and a hex of the new plate (1,0), snapped as the server places a post. */
function sharedCorners(): Array<{ x: number; y: number }> {
  const mine = hexesOf(0, 0), next = hexesOf(1, 0), all = [...mine, ...next];
  const step = Math.hypot(mine[1]!.x - mine[0]!.x, mine[1]!.y - mine[0]!.y);
  const adj = (p: { x: number; y: number }, q: { x: number; y: number }): boolean => Math.abs(Math.hypot(p.x - q.x, p.y - q.y) - step) < 1;
  const out: Array<{ x: number; y: number }> = [];
  for (const a of mine) for (const b of next) for (const c of all) {
    if (c === a || c === b || !adj(a, b) || !adj(a, c) || !adj(b, c)) continue;
    const s = snapPlacementToDeck('shield_pylon', (a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, { x: 0, y: 0, q: 0, r: 0, rhombus: -1, slot: 'small', rot: -1 } as DeckSnap);
    out.push({ x: s.x, y: s.y });
  }
  return out;
}

describe('fence posts on a plate corner: the ghost agrees with the server (#15)', () => {
  it('a post rounded off its corner by up to half a unit gives the exact pose\'s verdict', () => {
    const c = centre(1, 0);
    const corners = sharedCorners();
    expect(corners.length, 'corners the two plates share').toBeGreaterThan(0);
    const ext = structureHalfExtents('shield_pylon', 0);
    for (const p of corners) {
      const server = placementRejection('connector', c.x, c.y,
        [{ x: p.x, y: p.y, radius: 40, halfW: ext.hw, halfH: ext.hh, kind: 'shield_pylon', rot: 0 }], null, 0, false, deck());
      for (const [dx, dy] of [[0.4, 0], [-0.4, 0], [0, 0.4], [0, -0.4], [0.3, 0.3], [-0.3, -0.3]] as const) {
        const v = new PlacementGhostVerdict();
        const structures = new Map([[1, { mirror: false }]]);
        const swarm = new Map([[1, { x: p.x + dx, y: p.y + dy, angle: 0, shipKind: 'shield_pylon' }]]);
        const client = v.check({ kind: 'connector', x: c.x, y: c.y, angle: 0 }, structures as never, swarm as never, null, deck());
        expect(client, `post at (${p.x.toFixed(1)}, ${p.y.toFixed(1)}) shifted (${dx}, ${dy})`).toBe(server);
      }
    }
  });
});
