/**
 * Macro terrain C5g on the deck (deck only 9c): a power link never runs
 * through a cut-field rock whose chunk is NOT loaded (no ship near, so no
 * body in the registry).
 *
 * Every room is a deck room, so a free connector lays a whole plate and links
 * by the deck rules: an anchor links to what stands on its plate and to the
 * anchors of neighbouring plates along the seam (`deckSeamVerdict`: no
 * obstacle check, deck cables run on the plates). What keeps those cables off
 * the rocks is that a plate must be clear of rock to be laid (`plate-blocked`,
 * dormant rocks included over the plate's reach).
 *
 * The old C5g case (two free connectors either side of a dormant rock, in
 * link range, refused because every plug pair's cable crosses it) no longer
 * exists on a deck: two connectors lay two plates, non-neighbouring plates are
 * at least a hex (1300 u) apart, past `CONNECTION_MAX_RANGE`, and neighbouring
 * plates share a seam on clear deck. So this guards the deck form instead: a
 * base laid on clear plates in the far field (the generator's layout,
 * `prebuiltPoses`, moved onto a lattice site by `deckBaseOriginInto`) with
 * dormant rocks round its deck; the player extends it by a plate the rock
 * touches (refused `plate-blocked`, so no link can reach across it) and by a
 * clear neighbouring plate (laid and seam-linked to the base); every stored
 * link's real cable (`flattenLinkCable`, deck seam path) misses every rock.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { prebuiltPoses } from '../../../src/server/rooms/prebuiltPoses.js';
import { deckBaseOriginInto } from '../../../src/core/bases/growDeck.js';
import { cutFieldOpts, fieldRockBody, fieldRockId, fieldRocksInBox } from '../../../src/core/terrain/chunkStreamer.js';
import { CHUNK_SIZE } from '../../../src/core/terrain/fieldLayout.js';
import { structureHalfExtents } from '../../../src/shared-types/structureKinds.js';
import { clampToSectorBounds } from '../../../src/shared-types/sectorBounds.js';
import { placementRejection } from '../../../src/core/structures/placementRules.js';
import { plateOverlapsObstacle } from '../../../src/core/structures/plateClearance.js';
import { isPlateAnchor, plateCentreAtWorldInto } from '../../../src/core/hex/plateSet.js';
import { PLATE_DIRS, PLATE_REACH, plateCentreWorldInto, type PlateIndex } from '../../../src/core/hex/plates.js';
import { rockObstacleParts, segmentHitsObstacle, type GridObstacle } from '../../../src/core/structures/Grid.js';
import { CABLE_CURVE_FLOATS, CABLE_CURVE_SEGMENTS, flattenLinkCable, makeCableBox } from '../../../src/core/structures/cableCurve.js';
import { linkReachBox, structureToGridNode } from '../../../src/server/structures/structureGridView.js';
import { CONNECTION_MAX_RANGE } from '../../../src/core/structures/structureGridConstants.js';
import type { HexPoint } from '../../../src/core/hex/hex.js';

let harness: SectorTestHarness | undefined;
afterEach(async () => { await harness?.cleanup(); harness = undefined; });

/** The scenario base's kinds, laid on the deck by the base generator. */
const BASE = [{ kind: 'capital' }, { kind: 'solar' }, { kind: 'solar' }, { kind: 'miner' }, { kind: 'turret' }];

describe('SectorRoom integration — links by unloaded cut-field rocks (C5g, deck)', () => {
  it('a base on clear plates by dormant rocks links without crossing them; a plate the rock touches is refused, a clear one links', { timeout: 120_000 }, async () => {
    const o = cutFieldOpts('look');
    const shaped = (x0: number, y0: number, x1: number, y1: number): Array<GridObstacle & { key: number }> =>
      fieldRocksInBox(o, x0, y0, x1, y1).map((n) => { const b = fieldRockBody(n); return { key: n.key, x: n.x, y: n.y, radius: n.radius, angle: 0, parts: rockObstacleParts(b.verts, b.parts, true) }; });
    const rocksOnPlate = (p: PlateIndex): Array<GridObstacle & { key: number }> => {
      const c: HexPoint = { x: 0, y: 0 };
      plateCentreWorldInto(p.i, p.j, c);
      return shaped(c.x - PLATE_REACH, c.y - PLATE_REACH, c.x + PLATE_REACH, c.y + PLATE_REACH).filter((r) => plateOverlapsObstacle(p.i, p.j, r));
    };
    const poses = prebuiltPoses(BASE);
    const plateOf = (x: number, y: number): PlateIndex | null => { const p = { i: 0, j: 0 }; return plateCentreAtWorldInto(x, y, p) ? p : null; };
    const key = (p: PlateIndex): string => `${p.i},${p.j}`;

    // Every lattice site of the far field (chunks -10..-6, 4..8: dormant, the
    // player spawns at +60 km): the base's structures and plates all clear of
    // rock, one neighbouring plate a rock touches (its centre clear, so the
    // refusal is the plate's) and one clear neighbouring plate to grow onto.
    type Site = { x: number; y: number; blocked: { x: number; y: number; rocks: number[] }; clear: { x: number; y: number; anchor: { x: number; y: number } } };
    const at = { x: 0, y: 0 }, c: HexPoint = { x: 0, y: 0 };
    let site: Site | null = null;
    for (let gx = -10 * CHUNK_SIZE; gx <= -6 * CHUNK_SIZE && site === null; gx += CHUNK_SIZE / 2) {
      for (let gy = 4 * CHUNK_SIZE; gy <= 8 * CHUNK_SIZE && site === null; gy += CHUNK_SIZE / 2) {
        deckBaseOriginInto(gx, gy, at);
        const ox = at.x, oy = at.y;
        const moved = poses.map((p) => ({ ...p, x: p.x + ox, y: p.y + oy }));
        if (moved.some((p) => clampToSectorBounds(p.x - PLATE_REACH, p.y - PLATE_REACH).clamped || clampToSectorBounds(p.x + PLATE_REACH, p.y + PLATE_REACH).clamped)) continue;
        const onRock = moved.some((p) => {
          const { hw, hh } = structureHalfExtents(p.kind, p.rot ?? 0);
          return placementRejection(p.kind, p.x, p.y, [], shaped(p.x - hw, p.y - hh, p.x + hw, p.y + hh), p.rot ?? 0) !== null;
        });
        if (onRock) continue;
        const anchors = moved.filter((p) => isPlateAnchor(p.kind, p.x, p.y)).map((p) => ({ p, plate: plateOf(p.x, p.y)! }));
        if (anchors.some((a) => rocksOnPlate(a.plate).length > 0)) continue;
        const laid = new Set(anchors.map((a) => key(a.plate)));
        let blocked: Site['blocked'] | null = null, clear: Site['clear'] | null = null;
        for (const a of anchors) {
          for (const d of PLATE_DIRS) {
            const n = { i: a.plate.i + d.i, j: a.plate.j + d.j };
            if (laid.has(key(n))) continue;
            plateCentreWorldInto(n.i, n.j, c);
            const rocks = rocksOnPlate(n);
            const centreClear = placementRejection('connector', c.x, c.y, [], shaped(c.x - 50, c.y - 50, c.x + 50, c.y + 50)) === null;
            if (!centreClear) continue;
            if (rocks.length > 0) blocked ??= { x: c.x, y: c.y, rocks: rocks.map((r) => r.key) };
            else clear ??= { x: c.x, y: c.y, anchor: { x: a.p.x, y: a.p.y } };
          }
        }
        if (blocked && clear) site = { x: ox, y: oy, blocked, clear };
      }
    }
    expect(site, 'a clear base site in the far field with a rock-touched and a clear neighbouring plate').not.toBeNull();
    console.log(`[C5g deck] base at (${site!.x.toFixed(0)}, ${site!.y.toFixed(0)}), ${poses.length} structures; blocked plate (${site!.blocked.x.toFixed(0)}, ${site!.blocked.y.toFixed(0)}) by ${site!.blocked.rocks.length} rock(s)`);

    const owner = randomUUID();
    harness = await bootSectorTestServer({
      sectorKey: null, deck: true, cutField: { seed: 'look' }, asteroidConfig: [], defaultSpawnX: 60_000, defaultSpawnY: 0,
      prebuiltStructures: poses.map((p) => ({ ...p, x: p.x + site!.x, y: p.y + site!.y })), prebuiltStructuresOwner: owner,
    });
    const client = await harness.connectActive(owner);
    const int = (harness.getServerRoom() as unknown as SectorRoom)._internals;
    expect([...int.structureRegistry.all()].filter((s) => s.owner === owner), 'the whole base is seeded').toHaveLength(poses.length);
    for (const k of site!.blocked.rocks) expect(int.swarmRegistry.get(fieldRockId(k)), 'the rock by the base has no body (dormant)').toBeNull();

    const replies = new Map<number, string | null>();
    client.onMessage('place_structures_placed', (m: { batchId: number }) => { replies.set(m.batchId, null); });
    client.onMessage('place_structures_refused', (m: { batchId: number; refused: Array<{ code: string }> }) => { replies.set(m.batchId, m.refused[0]?.code ?? 'refused'); });
    let batchId = 0;
    /** Lay a plate (a connector on a plate centre): the new id, or the refusal code. */
    async function build(x: number, y: number): Promise<{ id: string | null; code: string | null }> {
      const id = ++batchId, before = new Set([...int.structureRegistry.all()].map((s) => s.id));
      client.send('place_structures', { type: 'place_structures', batchId: id, items: [{ kind: 'connector', x, y }] });
      for (let k = 0; k < 40 && !replies.has(id); k++) await harness!.advance(25);
      expect(replies.has(id), `a reply to the build at (${x.toFixed(0)}, ${y.toFixed(0)})`).toBe(true);
      const added = [...int.structureRegistry.all()].filter((s) => !before.has(s.id));
      return { id: added[0]?.id ?? null, code: replies.get(id)! };
    }

    const refused = await build(site!.blocked.x, site!.blocked.y);
    expect(refused.code, 'a plate touching the dormant rock is not laid').toBe('plate-blocked');
    expect(refused.id).toBeNull();
    const grown = await build(site!.clear.x, site!.clear.y);
    expect(grown.code, 'a clear neighbouring plate is laid').toBeNull();
    expect(grown.id).not.toBeNull();
    await harness.advance(2_500); // past a reconnect-sweep pulse (1 Hz)
    for (const k of site!.blocked.rocks) expect(int.swarmRegistry.get(fieldRockId(k)), 'still dormant').toBeNull();
    const anchor = [...int.structureRegistry.all()].find((s) => s.x === site!.clear.anchor.x && s.y === site!.clear.anchor.y)!;
    expect(anchor, 'the base anchor beside the new plate').toBeDefined();
    expect([...int.structureRegistry.allConnections()].some((cn) => (cn.aId === grown.id && cn.bId === anchor.id) || (cn.bId === grown.id && cn.aId === anchor.id)),
      'the new plate seam-links to the base').toBe(true);

    // Every stored link's real cable (deck links: the seam path) is clear of the field rocks.
    const poly = new Float64Array(CABLE_CURVE_FLOATS), cbox = makeCableBox();
    let links = 0;
    for (const conn of int.structureRegistry.allConnections()) {
      const ra = int.structureRegistry.get(conn.aId)!, rb = int.structureRegistry.get(conn.bId)!;
      links++;
      flattenLinkCable(structureToGridNode(ra), conn.socketA, structureToGridNode(rb), conn.socketB, poly, cbox, true);
      const rocks = shaped(cbox.x0, cbox.y0, cbox.x1, cbox.y1);
      for (let sgi = 0; sgi < CABLE_CURVE_SEGMENTS; sgi++) {
        const j = sgi * 2;
        expect(rocks.some((rk) => segmentHitsObstacle(poly[j]!, poly[j + 1]!, poly[j + 2]!, poly[j + 3]!, rk)), `cable ${ra.kind}-${rb.kind} crosses a rock`).toBe(false);
      }
    }
    expect(links, 'the base is linked').toBeGreaterThan(poses.length - 1);

    // Cost (printed, never asserted): one dormant query over a link-range box,
    // as auto-connect and each reconnect-sweep attempt make one.
    const box = { x0: 0, y0: 0, x1: 0, y1: 0 };
    linkReachBox(int.structureRegistry, grown.id!, box);
    const wide = { x0: site!.blocked.x - CONNECTION_MAX_RANGE, y0: site!.blocked.y - CONNECTION_MAX_RANGE, x1: site!.blocked.x + CONNECTION_MAX_RANGE, y1: site!.blocked.y + CONNECTION_MAX_RANGE };
    for (const [name, bx] of [['link box', box], ['± link range', wide]] as const) {
      const out: GridObstacle[] = [];
      const t0 = performance.now();
      for (let i = 0; i < 10; i++) { out.length = 0; int.cutFieldSub!.dormantObstacles(bx, out); }
      console.log(`[C5g] dormantObstacles ${name} ${Math.round(bx.x1 - bx.x0)}x${Math.round(bx.y1 - bx.y0)}: ${((performance.now() - t0) / 10).toFixed(2)} ms, ${out.length} rocks`);
    }
  });
});
