/**
 * A base's Capital never draws the flat stand-in for want of texture space.
 * Galaxy stills 2026-11-29 (sol-prime, 154-structure military base, phone):
 * on-screen art filled all 14 atlas pages, and the Capital's bake failed
 * "over the texture memory budget" for the whole visit (`__eqxArtStats()`
 * listed `m:capital:…:Sc.f1 failed`), so the ring fortress never landed.
 * Like the pilot's own ship, past the budget it gets textures of its own.
 */
import { describe, expect, it } from 'vitest';
import { Rectangle, Texture } from 'pixi.js';
import { ArtService, type ArtPacker, type BakeRunner } from './ArtService.js';
import type { Baked, BakeJob } from './bake.js';
import type { Frame, LightRig } from './shade.js';
import { structHandleFor, type ShipArtCtx } from './shipArtSprites.js';

const SHEET = new Texture({ source: Texture.WHITE.source, frame: new Rectangle(0, 0, 1, 1) });

/** One "page" per frame, at most `max` pages; stand-alone textures are outside it. */
class BudgetPacker implements ArtPacker {
  used = 0;
  standalones = 0;
  private out: Array<[Texture[], number]> = [];
  constructor(private readonly max: number) {}
  canFit(frames: readonly Frame[], reservePages = 0): boolean { return this.used + frames.length <= this.max - reservePages; }
  add(_fr: Frame, out: Texture[], idx: number): boolean { this.used++; this.out.push([out, idx]); return true; }
  commit(): void { for (const [o, i] of this.out) o[i] = SHEET; this.out.length = 0; }
  standalone(): Texture { this.standalones++; return SHEET; }
  get pageCount(): number { return this.used; }
  get maxPageCount(): number { return this.max; }
  get gpuBytes(): number { return 0; }
  destroy(): void { /* nothing */ }
}

/** A structure bake's shape: the lit frame and its half-size albedo. */
class StructRunner implements BakeRunner {
  readonly workers = 1;
  run(_job: BakeJob, _rig: LightRig): Promise<Baked> {
    const f = (s: number): Frame => ({ w: s, h: s, data: new Uint8ClampedArray(s * s * 4) });
    return Promise.resolve({ frames: [f(8), f(4)], w: 8, h: 8, density: 1, nozzles: [], navLights: [] });
  }
  destroy(): void { /* nothing */ }
}

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const settle = async (svc: ArtService): Promise<void> => { await flush(); svc.tick(); await flush(); svc.tick(); };

describe('a base Capital is never left bare for texture space', () => {
  it('gets its art when the rest of a big base has filled the page budget', async () => {
    const packer = new BudgetPacker(4);
    const art = new ArtService({ packer, runner: new StructRunner(), cache: null, packBudgetMs: 1000, now: () => 0 });
    const actx: ShipArtCtx = { art, handles: new Map(), sunAz: 0 };
    // The base's other structures fill every page first.
    structHandleFor(actx, 'swarm-1', 'connector', 0);
    structHandleFor(actx, 'swarm-2', 'solar', 0);
    await settle(art);
    expect(packer.used).toBe(4);
    const cap = structHandleFor(actx, 'swarm-3', 'capital', 0)!;
    await settle(art);
    expect(cap.reason).toBeUndefined();
    expect(cap.state).toBe('ready');
    expect(cap.struct).not.toBeNull();
    expect(packer.standalones).toBe(2); // its own textures, outside the pages
  });

  it('an ordinary structure past the budget still fails (the overflow is the Capital only)', async () => {
    const packer = new BudgetPacker(2);
    const art = new ArtService({ packer, runner: new StructRunner(), cache: null, packBudgetMs: 1000, now: () => 0 });
    const actx: ShipArtCtx = { art, handles: new Map(), sunAz: 0 };
    structHandleFor(actx, 'swarm-1', 'connector', 0);
    await settle(art);
    const solar = structHandleFor(actx, 'swarm-2', 'solar', 0)!;
    await settle(art);
    expect(solar.state).toBe('failed');
    expect(packer.standalones).toBe(0);
  });
});
