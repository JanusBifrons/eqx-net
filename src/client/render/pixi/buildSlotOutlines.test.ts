/**
 * Base platforms — free build-slot outlines (`?buildSlots=on`). Every slot
 * drawn is one the ghost itself would show cyan (same snap, same verdict:
 * the server's `placementRejection`); hex-edge kinds (gates) get none;
 * recomputed only on change.
 */
import { describe, it, expect, vi } from 'vitest';
import { Container } from 'pixi.js';
import { BuildSlotOutlines, readBuildSlotsFlag, SLOT_STRIDE, BUILD_SLOT_Z } from './buildSlotOutlines.js';
import { PlacementGhostVerdict } from '../../structures/placementGhostVerdict.js';
import { ghostDeckContext } from './placementDeckSnap.js';
import { plateCentreWorldInto } from '../../../core/hex/plates.js';
import type { RenderMirror, StructureRenderState, SwarmRenderState } from '../../../core/contracts/IRenderer.js';
import type { HexPoint } from '../../../core/hex/hex.js';
import { EyeCircles } from '../../../core/sensors/placementSight.js';

type Placed = { id: number; kind: string; x: number; y: number; angleDeg?: number };

function mirrorFor(kind: string, placed: Placed[], angle = 0): RenderMirror {
  const swarm = new Map<number, SwarmRenderState>();
  const structures = new Map<number, StructureRenderState>();
  for (const p of placed) {
    swarm.set(p.id, { x: p.x, y: p.y, angle: ((p.angleDeg ?? 0) * Math.PI) / 180, shipKind: p.kind } as unknown as SwarmRenderState);
    structures.set(p.id, { mirror: false } as unknown as StructureRenderState);
  }
  return {
    swarm, structures, deckPlates: { version: 1, count: 1, ij: new Int32Array([0, 0]) },
    pendingPlacementPreview: { kind, x: 0, y: 0, angle, deckOwner: 'me', deckPlates: [0, 0] },
  } as unknown as RenderMirror;
}

function slotsOf(o: BuildSlotOutlines): Array<{ x: number; y: number; rot: number }> {
  const out: Array<{ x: number; y: number; rot: number }> = [];
  for (let n = 0; n < o.slots.length; n += SLOT_STRIDE) out.push({ x: o.slots[n]!, y: o.slots[n + 1]!, rot: o.slots[n + 4]! });
  return out;
}

/** The ghost's own verdict at a slot (what turns it cyan / red). */
function ghostVerdict(m: RenderMirror, x: number, y: number, rotDeg: number): string | null {
  const p = m.pendingPlacementPreview!;
  return new PlacementGhostVerdict().check({ kind: p.kind, x, y, angle: (rotDeg * Math.PI) / 180 }, m.structures, m.swarm!, null, ghostDeckContext(p));
}

const centre: HexPoint = { x: 0, y: 0 };
plateCentreWorldInto(0, 0, centre);

describe('build-slot outlines', () => {
  it('flag: on by default, `?buildSlots=off` hides it', () => {
    expect(readBuildSlotsFlag('')).toBe(true);
    expect(readBuildSlotsFlag('?room=deck&buildSlots=off')).toBe(false);
    expect(readBuildSlotsFlag('?room=deck&buildSlots=on')).toBe(true);
  });

  it('an empty plate: one outline per hex for a hex-slot kind, each one the ghost accepts', () => {
    const o = new BuildSlotOutlines(new Container());
    const m = mirrorFor('reactor', []);
    o.update(m.pendingPlacementPreview, m);
    expect(o.count).toBe(7);
    expect(o.gfx.visible).toBe(true);
    expect(o.gfx.zIndex).toBe(BUILD_SLOT_Z);
    for (const s of slotsOf(o)) expect(ghostVerdict(m, s.x, s.y, s.rot < 0 ? 0 : s.rot)).toBeNull();
  });

  it('draws an outline at EVERY slot, not all at the last one (Pixi keeps each poly\'s point array)', () => {
    // Stills bug: a reused scratch array put all seven outlines on the last
    // hex, so one bright thick hex showed and the other free hexes none.
    const o = new BuildSlotOutlines(new Container());
    const m = mirrorFor('reactor', []);
    o.update(m.pendingPlacementPreview, m);
    const shapes = o.gfx.context.instructions.flatMap((i) => (i.action === 'stroke' ? i.data.path.shapePath.shapePrimitives : []));
    expect(shapes.length).toBe(7);
    const centres = new Set(shapes.map((sp) => {
      const b = sp.shape.getBounds();
      return `${Math.round(b.x + b.width / 2)},${Math.round(b.y + b.height / 2)}`;
    }));
    expect(centres.size).toBe(7);
    // Faint: thinner than the deck seams and well under the ghost's 0.7 alpha.
    const stroke = o.gfx.context.instructions.find((i) => i.action === 'stroke');
    expect(stroke!.data.style.alpha).toBeLessThanOrEqual(0.3);
    expect(stroke!.data.style.width).toBeLessThan(28);
  });

  it('a placed building takes its slot out (the verdict refuses it there)', () => {
    const o = new BuildSlotOutlines(new Container());
    const m = mirrorFor('reactor', [{ id: 1, kind: 'reactor', x: centre.x, y: centre.y }]);
    o.update(m.pendingPlacementPreview, m);
    expect(o.count).toBeLessThan(7);
    expect(slotsOf(o).some((s) => Math.abs(s.x - centre.x) < 1 && Math.abs(s.y - centre.y) < 1)).toBe(false);
    expect(ghostVerdict(m, centre.x, centre.y, 0)).not.toBeNull();
  });

  it('a small-slot kind outlines rhombi (three a hex on an empty plate)', () => {
    const o = new BuildSlotOutlines(new Container());
    const m = mirrorFor('cargo_bay', []);
    o.update(m.pendingPlacementPreview, m);
    expect(o.count).toBeGreaterThan(7);
    for (const s of slotsOf(o)) expect(ghostVerdict(m, s.x, s.y, s.rot)).toBeNull();
  });

  it('shield gate (hex-edge slot): no outlines', () => {
    const o = new BuildSlotOutlines(new Container());
    const m = mirrorFor('shield_gate', []);
    o.update(m.pendingPlacementPreview, m);
    expect(o.count).toBe(0);
    expect(o.gfx.visible).toBe(false);
  });

  it('recomputes only when the kind, turn or structure set changes', () => {
    const o = new BuildSlotOutlines(new Container());
    const spy = vi.spyOn((o as unknown as { verdict: PlacementGhostVerdict }).verdict, 'prepare');
    const m = mirrorFor('reactor', []);
    o.update(m.pendingPlacementPreview, m);
    o.update(m.pendingPlacementPreview, m);
    o.update(m.pendingPlacementPreview, m);
    expect(spy).toHaveBeenCalledTimes(1);
    m.swarm!.set(3, { x: centre.x, y: centre.y, angle: 0, shipKind: 'reactor' } as unknown as SwarmRenderState);
    m.structures!.set(3, { mirror: false } as unknown as StructureRenderState);
    o.update(m.pendingPlacementPreview, m);
    expect(spy).toHaveBeenCalledTimes(2);
    m.pendingPlacementPreview!.kind = 'cargo_bay';
    o.update(m.pendingPlacementPreview, m);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('hidden for the pending (sent) ghost and with no preview', () => {
    const o = new BuildSlotOutlines(new Container());
    const m = mirrorFor('reactor', []);
    o.update(m.pendingPlacementPreview, m);
    expect(o.gfx.visible).toBe(true);
    m.pendingPlacementPreview!.pending = true;
    o.update(m.pendingPlacementPreview, m);
    expect(o.gfx.visible).toBe(false);
    o.update(undefined, m);
    expect(o.gfx.visible).toBe(false);
  });
  describe('sensors S11b: no free slot shown out of sight', () => {
    it('a slot outside every eye is not offered; in sight it is; no sight (switch off) all are', () => {
      const o = new BuildSlotOutlines(new Container());
      const m = mirrorFor('reactor', []);
      o.update(m.pendingPlacementPreview, m, null);
      expect(o.count).toBe(7);
      const far = new EyeCircles();
      far.add(centre.x + 100_000, centre.y, 1400);
      o.update(m.pendingPlacementPreview, m, far);
      expect(o.count).toBe(0);
      expect(o.gfx.visible).toBe(false);
      // An eye over the plate's centre hex only (a hex is DECK_HEX_SIZE across): some slots, not all.
      const one = new EyeCircles();
      one.add(centre.x, centre.y, 10);
      o.update(m.pendingPlacementPreview, m, one);
      expect(o.count).toBe(1);
      expect(o.gfx.visible).toBe(true);
      // Every shown slot is one the ghost with the same sight accepts.
      const v = new PlacementGhostVerdict();
      v.useSight(one);
      const p = m.pendingPlacementPreview!;
      for (let n = 0; n < o.slots.length; n += SLOT_STRIDE) {
        const ok = v.check({ kind: p.kind, x: o.slots[n]!, y: o.slots[n + 1]!, angle: 0 }, m.structures, m.swarm!, null, ghostDeckContext(p)) === null;
        expect(o.shown(n / SLOT_STRIDE)).toBe(ok);
      }
    });

    it('sight changes re-gate without recomputing the slot set; redraws only on a change', () => {
      const o = new BuildSlotOutlines(new Container());
      const prepare = vi.spyOn((o as unknown as { verdict: PlacementGhostVerdict }).verdict, 'prepare');
      const m = mirrorFor('reactor', []);
      const eyes = new EyeCircles();
      eyes.add(centre.x + 100_000, centre.y, 1400);
      o.update(m.pendingPlacementPreview, m, eyes);
      const clear = vi.spyOn(o.gfx, 'clear');
      o.update(m.pendingPlacementPreview, m, eyes);
      o.update(m.pendingPlacementPreview, m, eyes);
      expect(clear).toHaveBeenCalledTimes(0); // same eyes: no redraw
      eyes.reset();
      eyes.add(centre.x, centre.y, 50_000); // the ship flew over: everything in sight
      o.update(m.pendingPlacementPreview, m, eyes);
      expect(o.count).toBe(7);
      expect(clear).toHaveBeenCalledTimes(1);
      expect(prepare).toHaveBeenCalledTimes(1); // the slot set was never recomputed
    });

    it('the first Capital: no eyes at all still offers its slots (the server allows it)', () => {
      const o = new BuildSlotOutlines(new Container());
      const m = mirrorFor('capital', []);
      o.update(m.pendingPlacementPreview, m, null);
      const all = o.count;
      o.update(m.pendingPlacementPreview, m, new EyeCircles());
      expect(o.count).toBe(all);
    });
  });
});
