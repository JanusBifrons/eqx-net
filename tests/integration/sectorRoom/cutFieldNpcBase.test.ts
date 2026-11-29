/**
 * Macro terrain C5f / C5g: generated NPC bases seeded at room create
 * (`SectorRoom.onCreate` → `seedNpcBases`) in a cut-field deck room (bases
 * are deck-only: plates laid by the deck grower). A base cannot sit on rocks
 * and rock is never carved for it: a base whose deck (any plate, structure or
 * fence piece) would touch a field rock is skipped (fewer bases is fine).
 * Deck links skip obstacle checks (`deckSeamVerdict`), so this is what keeps
 * every link off the rocks too.
 *
 * Two bases in chunks (-9..-6, 5..8) of seed 'look': one where the field is
 * dense (slots on rocks, generated links across one) must be skipped; one
 * whose deck is clear but whose deck box has rocks round it is placed, with
 * no structure on a rock and no link through one.
 *
 * Links are socket-to-socket curved cables (structure restyle 0d), so the
 * placed base's links are checked along each stored link's real cable
 * (`flattenLinkCable`), not the centre line.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { NpcBaseSubsystem, type NpcBaseSpec } from '../../../src/server/bases/NpcBaseSubsystem.js';
import { deckBaseOriginInto } from '../../../src/core/bases/growDeck.js';
import { deckExtent } from '../../../src/core/bases/baseSite.js';
import { cutFieldOpts, fieldRockBody, fieldRocksInBox } from '../../../src/core/terrain/chunkStreamer.js';
import { CHUNK_SIZE } from '../../../src/core/terrain/fieldLayout.js';
import { isPlateAnchorKind, structureHalfExtents } from '../../../src/shared-types/structureKinds.js';
import { clampToSectorBounds } from '../../../src/shared-types/sectorBounds.js';
import { placementRejection } from '../../../src/core/structures/placementRules.js';
import { plateOverlapsObstacle } from '../../../src/core/structures/plateClearance.js';
import { plateCentreAtWorldInto } from '../../../src/core/hex/plateSet.js';
import { rockObstacleParts, segmentHitsObstacle, type GridObstacle } from '../../../src/core/structures/Grid.js';
import { CABLE_CURVE_FLOATS, CABLE_CURVE_SEGMENTS, flattenLinkCable, makeCableBox } from '../../../src/core/structures/cableCurve.js';
import { structureToGridNode } from '../../../src/server/structures/structureGridView.js';

let harness: SectorTestHarness | undefined;
afterEach(async () => { await harness?.cleanup(); harness = undefined; });

describe('SectorRoom integration — NPC deck bases seeded in the cut field (C5f/C5g)', () => {
  it('a base whose deck would touch a field rock is skipped; a placed one has no structure on a rock and no link across one', { timeout: 120_000 }, async () => {
    const o = cutFieldOpts('look');
    const shaped = (x0: number, y0: number, x1: number, y1: number): GridObstacle[] =>
      fieldRocksInBox(o, x0, y0, x1, y1).map((n) => { const b = fieldRockBody(n); return { x: n.x, y: n.y, radius: n.radius, angle: 0, parts: rockObstacleParts(b.verts, b.parts, true) }; });
    const onRock = (kind: string, x: number, y: number, rot: number, rocks: readonly GridObstacle[]): boolean =>
      placementRejection(kind, x, y, [], rocks, rot) !== null;

    // The grown layout (pure: the generator, nothing placed). `grow` reads
    // only the room's deck flag: a deck room grows on plates.
    const base: Omit<NpcBaseSpec, 'x' | 'y' | 'baseId'> = { role: 'refinery', tier: 'settlement', seed: 12, features: ['minerals'] };
    const grower = new NpcBaseSubsystem({ registry: { deck: true } as never, place: () => null, setHealth: () => {} });
    const grown = grower.grow({ ...base, baseId: 'f1', x: 0, y: 0 });
    const ext = deckExtent(grown.placements);
    const plate = { i: 0, j: 0 };

    // Every snapped site (the seeder puts the origin plate on the lattice):
    // how many slots sit on rocks, how many generated links between clear
    // slots cross one, whether a laid plate touches one, and the rocks in its
    // deck box.
    type Site = { x: number; y: number; slotsOnRock: number; linksAcross: number; platesOnRock: number; rocksInBox: number };
    const at = { x: 0, y: 0 };
    /** Every distinct snapped site of an n×n grid over [x0, x0 + span]². */
    const survey = (x0: number, y0: number, span: number, steps: number): Site[] => {
      const sites: Site[] = [];
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps; j++) {
          deckBaseOriginInto(x0 + (i / steps) * span, y0 + (j / steps) * span, at);
          const { x, y } = at;
          if (sites.some((s) => s.x === x && s.y === y)) continue;
          if (clampToSectorBounds(x + ext.x0, y + ext.y0).clamped || clampToSectorBounds(x + ext.x1, y + ext.y1).clamped) continue;
          const rocks = shaped(x + ext.x0, y + ext.y0, x + ext.x1, y + ext.y1);
          const hit = grown.placements.map((p) => onRock(p.kind, x + p.x, y + p.y, p.rot ?? 0, rocks));
          let platesOnRock = 0;
          for (const p of grown.placements) {
            if (isPlateAnchorKind(p.kind) && plateCentreAtWorldInto(x + p.x, y + p.y, plate) && rocks.some((r) => plateOverlapsObstacle(plate.i, plate.j, r))) platesOnRock++;
          }
          let linksAcross = 0;
          for (const [a, b] of grown.edges) {
            if (hit[a] || hit[b]) continue;
            const pa = grown.placements[a]!, pb = grown.placements[b]!;
            if (rocks.some((r) => segmentHitsObstacle(x + pa.x, y + pa.y, x + pb.x, y + pb.y, r))) linksAcross++;
          }
          sites.push({ x, y, slotsOnRock: hit.filter(Boolean).length, linksAcross, platesOnRock, rocksInBox: rocks.length });
        }
      }
      return sites;
    };
    // Dense: generated links across a rock, then the most slots on rocks.
    const dense = survey(-9 * CHUNK_SIZE, 5 * CHUNK_SIZE, 3 * CHUNK_SIZE, 24).filter((s) => s.linksAcross > 0 && s.slotsOnRock < grown.placements.length)
      .sort((a, b) => b.slotsOnRock - a.slotsOnRock || b.linksAcross - a.linksAcross)[0];
    expect(dense, 'a dense site with links across rocks').toBeDefined();
    // A clear deck with rocks round it: the rim of the field's open core
    // (no deck fits in the dense field: fewer bases is fine).
    const clear = survey(-12 * CHUNK_SIZE, -12 * CHUNK_SIZE, 24 * CHUNK_SIZE, 24).filter((s) => s.slotsOnRock === 0 && s.platesOnRock === 0 && s.rocksInBox > 0)
      .sort((a, b) => b.rocksInBox - a.rocksInBox)[0];
    expect(clear, 'a clear deck site next to rocks').toBeDefined();
    console.log(`[C5f] ${grown.placements.length} slots; dense (${dense!.x}, ${dense!.y}): ${dense!.slotsOnRock} on rocks, ${dense!.linksAcross} links across; clear (${clear!.x}, ${clear!.y}): ${clear!.rocksInBox} rocks in its box`);

    harness = await bootSectorTestServer({
      sectorKey: null, deck: true, cutField: { seed: 'look' }, asteroidConfig: [], droneCount: 0, defaultSpawnX: 60_000, defaultSpawnY: 0,
      npcBases: [
        { ...base, baseId: 'f1', features: [...(base.features ?? [])], x: dense!.x, y: dense!.y },
        { ...base, baseId: 'f2', features: [...(base.features ?? [])], x: clear!.x, y: clear!.y },
      ],
    });
    await harness.connectActive(randomUUID()); // the room is created on the first join
    const int = (harness.getServerRoom() as unknown as SectorRoom)._internals;
    const placed = [...int.structureRegistry.all()];
    expect(placed.filter((s) => s.owner === 'npc:traders:f1').length, 'the base on the rocks is skipped, not carved').toBe(0);
    expect(placed.length, 'the clear base was seeded').toBeGreaterThan(0);
    expect(placed.every((s) => s.owner === 'npc:traders:f2')).toBe(true);
    expect(placed.some((s) => s.kind === 'capital'), 'the Capital is placed').toBe(true);

    for (const s of placed) {
      const rot = s.rot ?? 0, { hw, hh } = structureHalfExtents(s.kind, rot);
      const rocks = shaped(s.x - hw * 2, s.y - hh * 2, s.x + hw * 2, s.y + hh * 2);
      expect(placementRejection(s.kind, s.x, s.y, [], rocks, rot), `${s.kind} at (${s.x.toFixed(0)}, ${s.y.toFixed(0)}) sits on a field rock`).toBeNull();
    }

    // Each stored link's real cable (the socket pair `canConnect` picked).
    const poly = new Float64Array(CABLE_CURVE_FLOATS), cbox = makeCableBox();
    let links = 0;
    for (const c of int.structureRegistry.allConnections()) {
      const a = int.structureRegistry.get(c.aId)!, b = int.structureRegistry.get(c.bId)!;
      links++;
      flattenLinkCable(structureToGridNode(a), c.socketA, structureToGridNode(b), c.socketB, poly, cbox);
      const rocks = shaped(cbox.x0, cbox.y0, cbox.x1, cbox.y1);
      let hitRock: GridObstacle | undefined;
      for (let sg = 0; sg < CABLE_CURVE_SEGMENTS && !hitRock; sg++) {
        const j = sg * 2;
        hitRock = rocks.find((r) => segmentHitsObstacle(poly[j]!, poly[j + 1]!, poly[j + 2]!, poly[j + 3]!, r));
      }
      expect(hitRock, `link ${a.kind}(${a.x.toFixed(0)}, ${a.y.toFixed(0)}) - ${b.kind}(${b.x.toFixed(0)}, ${b.y.toFixed(0)}) cable crosses a field rock`).toBeUndefined();
    }
    expect(links, 'the base is linked').toBeGreaterThan(0);
  });
});
