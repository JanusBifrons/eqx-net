import { describe, it, expect } from 'vitest';
import { SceneScriptRunner, SceneScriptSchema, scenePoint, expandRepeats, type SceneHooks } from './SceneScriptRunner';
import { sceneFormationSpacing, LANE_MARGIN_RADII } from './sceneFormation';
import { getShipKind } from '../../../shared-types/shipKinds';

function harness(capacity = Infinity): { hooks: SceneHooks; spawned: Array<{ id: string; x: number; y: number; warpIn: boolean }>; hostile: string[] } {
  const spawned: Array<{ id: string; x: number; y: number; warpIn: boolean }> = [];
  const hostile: string[] = [];
  return {
    spawned, hostile,
    hooks: {
      spawn: (id, _k, x, y, warpIn) => { if (spawned.length >= capacity) return false; spawned.push({ id, x, y, warpIn }); return true; },
      markHostileToAll: (id) => { hostile.push(id); },
    },
  };
}

const ticksFor = (ms: number): number => Math.ceil(ms / (1000 / 60));

describe('SceneScriptRunner', () => {
  const script = SceneScriptSchema.parse([
    { atMs: 5000, action: 'spawn', tag: 'raid', kind: 'fighter', count: 40, x: 1000, y: 0, spread: 300, warpIn: true, hostile: true },
    { atMs: 0, action: 'spawn', tag: 'home', kind: 'robot-square', count: 3, x: 0, y: 0 },
    { atMs: 20_000, action: 'end' },
  ]);

  it('does nothing until started, then plays each step when it is due (sorted by time)', () => {
    const h = harness();
    const r = new SceneScriptRunner(script, h.hooks);
    r.tick(100);
    expect(h.spawned).toHaveLength(0);
    r.start(100);
    r.tick(100);
    expect(h.spawned.map((s) => s.id)).toEqual(['scene-home-0', 'scene-home-1', 'scene-home-2']);
    r.tick(100 + ticksFor(5000) - 2);
    expect(h.spawned).toHaveLength(3);
    r.tick(100 + ticksFor(5000));
    expect(h.spawned).toHaveLength(43);
    expect(h.spawned[3]!.warpIn).toBe(true);
    expect(h.hostile).toHaveLength(40);
    expect(r.getStatus().ended).toBe(false);
    r.tick(100 + ticksFor(20_000));
    expect(r.getStatus()).toMatchObject({ ended: true, played: 3, spawned: 43, refused: 0 });
  });

  it('places ships the same way every run, inside the spread', () => {
    const a = harness(), b = harness();
    for (const h of [a, b]) { const r = new SceneScriptRunner(script, h.hooks); r.start(0); r.tick(ticksFor(5000)); }
    expect(a.spawned).toEqual(b.spawned);
    for (const s of a.spawned.slice(3)) expect(Math.hypot(s.x - 1000, s.y)).toBeLessThanOrEqual(300);
  });

  it('counts refused spawns (a full slot pool makes the run invalid)', () => {
    const h = harness(10);
    const r = new SceneScriptRunner(script, h.hooks);
    r.start(0);
    r.tick(ticksFor(5000));
    expect(r.getStatus()).toMatchObject({ spawned: 10, refused: 33 });
  });

  it('start is idempotent (a second pilot does not restart the clock)', () => {
    const h = harness();
    const r = new SceneScriptRunner(script, h.hooks);
    r.start(0);
    r.start(1000);
    r.tick(ticksFor(5000));
    expect(h.spawned).toHaveLength(43);
  });

  it('rejects bad scripts', () => {
    expect(SceneScriptSchema.safeParse([]).success).toBe(false);
    expect(SceneScriptSchema.safeParse([{ atMs: 0, action: 'spawn', tag: 'x', kind: 'nope', count: 1, x: 0, y: 0 }]).success).toBe(false);
    expect(SceneScriptSchema.safeParse([{ atMs: 0, action: 'spawn', tag: 'x', kind: 'fighter', count: 65, x: 0, y: 0 }]).success).toBe(false);
    expect(SceneScriptSchema.safeParse([{ atMs: 0, action: 'spawn', tag: 'Bad Tag', kind: 'fighter', count: 1, x: 0, y: 0 }]).success).toBe(false);
    expect(SceneScriptSchema.safeParse([{ atMs: 0, action: 'end', extra: 1 }]).success).toBe(false);
  });

  it('fleet: hands each owned hull to the hook with its mode, stance and health; no hook ⇒ refused', () => {
    const fleet = SceneScriptSchema.parse([
      { atMs: 0, action: 'fleet', tag: 'wing', kind: 'fighter', count: 3, x: 100, y: 0, spread: 200, mode: 'hunt', stance: 'aggressive', health: 5000 },
    ]);
    const got: Array<{ x: number; mode: string; stance: string; health: number | null }> = [];
    const h = harness();
    const r = new SceneScriptRunner(fleet, { ...h.hooks, ownedHull: (_k, x, _y, o) => { got.push({ x, mode: o.mode, stance: o.stance, health: o.health }); return got.length !== 2; } });
    r.start(0); r.tick(0);
    expect(got).toHaveLength(3);
    expect(got[0]).toMatchObject({ mode: 'hunt', stance: 'aggressive', health: 5000 });
    for (const g of got) expect(Math.abs(g.x - 100)).toBeLessThanOrEqual(200);
    expect(r.getStatus()).toMatchObject({ spawned: 2, refused: 1 });
    expect(h.spawned).toHaveLength(0);

    const bare = new SceneScriptRunner(fleet, harness().hooks);
    bare.start(0); bare.tick(0);
    expect(bare.getStatus()).toMatchObject({ spawned: 0, refused: 3 });
    expect(SceneScriptSchema.safeParse([{ atMs: 0, action: 'fleet', tag: 'w', kind: 'fighter', count: 1, x: 0, y: 0, mode: 'patrol' }]).success).toBe(false);
    expect(SceneScriptSchema.safeParse([{ atMs: 0, action: 'fleet', tag: 'w', kind: 'fighter', count: 1, x: 0, y: 0, shape: 'blob' }]).success).toBe(false);
  });

  it('fleet escort (trailer B1): the step\'s hulls escort the pilot\'s ship as one squad in the step shape (default wedge)', () => {
    const run = (script: unknown): Array<{ ids: string[]; shape: string }> => {
      const squads: Array<{ ids: string[]; shape: string }> = [];
      let n = 0;
      const r = new SceneScriptRunner(SceneScriptSchema.parse(script), {
        ...harness().hooks,
        ownedHull: (_k, _x, _y, o) => { o.ids.push(`ship-${n++}`); return true; },
        escortSquad: (ids, shape) => { squads.push({ ids: [...ids], shape }); return true; },
      });
      r.start(0); r.tick(0);
      return squads;
    };
    expect(run([{ atMs: 0, action: 'fleet', tag: 'v', kind: 'fighter', count: 3, x: 0, y: 0, mode: 'escort', shape: 'lineAbreast' }]))
      .toEqual([{ ids: ['ship-0', 'ship-1', 'ship-2'], shape: 'lineAbreast' }]);
    expect(run([{ atMs: 0, action: 'fleet', tag: 'v', kind: 'fighter', count: 2, x: 0, y: 0, mode: 'escort' }]))
      .toEqual([{ ids: ['ship-0', 'ship-1'], shape: 'wedge' }]);
    expect(run([{ atMs: 0, action: 'fleet', tag: 'd', kind: 'fighter', count: 2, x: 0, y: 0, mode: 'defend' }]), 'defend forms no squad').toEqual([]);
  });

  it('warp (trailer B2): sends scene ship `scene-<tag>-<index>` on a warp at its time; refused counts', () => {
    const warps: Array<{ id: string; x: number; y: number }> = [];
    const r = new SceneScriptRunner(SceneScriptSchema.parse([
      { atMs: 0, action: 'warp', tag: 'line', x: 5000, y: -200 },
      { atMs: 1000, action: 'warp', tag: 'line', index: 2, x: 6000, y: 300 },
      { atMs: 1000, action: 'warp', tag: 'gone', x: 0, y: 0 },
    ]), { ...harness().hooks, warpShip: (id, x, y) => { if (id.startsWith('scene-gone')) return false; warps.push({ id, x, y }); return true; } });
    r.start(0); r.tick(0);
    expect(warps).toEqual([{ id: 'scene-line-0', x: 5000, y: -200 }]);
    r.tick(ticksFor(1000));
    expect(warps[1]).toEqual({ id: 'scene-line-2', x: 6000, y: 300 });
    expect(r.getStatus().spawned).toBe(2);
    expect(r.getStatus().refused).toBe(1);
    expect(SceneScriptSchema.safeParse([{ atMs: 0, action: 'warp', tag: 'x', x: 0, y: 0, speed: 3 }]).success, 'strict').toBe(false);
  });

  it('fleet moveTo: each hull gets the MOVE point (navigation slice 16); absent ⇒ null', () => {
    const moves: Array<{ x: number; y: number } | null> = [];
    const run = (script: unknown): void => {
      const r = new SceneScriptRunner(SceneScriptSchema.parse(script), { ...harness().hooks, ownedHull: (_k, _x, _y, o) => { moves.push(o.moveTo); return true; } });
      r.start(0); r.tick(0);
    };
    run([{ atMs: 0, action: 'fleet', tag: 's', kind: 'fighter', count: 2, x: 0, y: 0, moveTo: { x: 500, y: -700 } }]);
    run([{ atMs: 0, action: 'fleet', tag: 's', kind: 'fighter', count: 1, x: 0, y: 0 }]);
    expect(moves).toEqual([{ x: 500, y: -700 }, { x: 500, y: -700 }, null]);
  });

  it('scenePoint spreads a single ship to the centre', () => {
    const p = { x: 9, y: 9 };
    scenePoint(0, 1, 500, p);
    expect(p).toEqual({ x: 0, y: 0 });
  });

  it('a spawn with formation wedge lays the fleet wedge along heading: tip on the point, lanes a hull width + margin apart', () => {
    // heading -π/2 = forward +x (ship angle convention).
    const script = SceneScriptSchema.parse([
      { atMs: 0, action: 'spawn', tag: 'w', kind: 'missile-frigate', count: 5, x: 1000, y: 0, formation: 'wedge', heading: -Math.PI / 2 },
    ]);
    const h = harness();
    const r = new SceneScriptRunner(script, h.hooks);
    r.start(0);
    r.tick(0);
    expect(h.spawned).toHaveLength(5);
    expect(h.spawned[0]!.x).toBeCloseTo(1000); expect(h.spawned[0]!.y).toBeCloseTo(0);
    const spacing = sceneFormationSpacing('missile-frigate', 'wedge');
    const r0 = getShipKind('missile-frigate').radius;
    expect(spacing * Math.SQRT1_2).toBeGreaterThanOrEqual((2 + LANE_MARGIN_RADII) * r0 - 1e-9);
    for (const s of h.spawned.slice(1)) expect(s.x).toBeLessThan(1000); // behind the tip
    const ys = h.spawned.map((s) => s.y).sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThan(2 * r0);
  });

  it('a repeating spawn plays every repeatEveryMs until repeatUntilMs, each with its own tag', () => {
    const script = SceneScriptSchema.parse([
      { atMs: 0, action: 'spawn', tag: 'blue', kind: 'fighter', count: 2, x: 0, y: 0, repeatEveryMs: 10_000, repeatUntilMs: 30_000 },
      { atMs: 40_000, action: 'end' },
    ]);
    expect(expandRepeats(script).map((s) => [s.atMs, s.action === 'spawn' ? s.tag : 'end'])).toEqual([[0, 'blue'], [10_000, 'blue-r1'], [20_000, 'blue-r2'], [40_000, 'end']]);
    const h = harness();
    const r = new SceneScriptRunner(script, h.hooks);
    r.start(0);
    r.tick(ticksFor(25_000));
    expect(h.spawned.map((s) => s.id)).toEqual(['scene-blue-0', 'scene-blue-1', 'scene-blue-r1-0', 'scene-blue-r1-1', 'scene-blue-r2-0', 'scene-blue-r2-1']);
  });

  it('aggro re-marks the same ships every repeat (same tag, no spawn, nothing refused)', () => {
    const script = SceneScriptSchema.parse([
      { atMs: 0, action: 'spawn', tag: 'red', kind: 'battleship', count: 2, x: 0, y: 0, hostile: true },
      { atMs: 20_000, action: 'aggro', tag: 'red', count: 2, repeatEveryMs: 20_000, repeatUntilMs: 60_000 },
      { atMs: 90_000, action: 'end' },
    ]);
    expect(expandRepeats(script).filter((s) => s.action === 'aggro').map((s) => [s.atMs, s.action === 'aggro' ? s.tag : ''])).toEqual([[20_000, 'red'], [40_000, 'red']]);
    const h = harness();
    const r = new SceneScriptRunner(script, h.hooks);
    r.start(0);
    r.tick(ticksFor(45_000));
    expect(h.spawned).toHaveLength(2);
    expect(h.hostile).toEqual(['scene-red-0', 'scene-red-1', 'scene-red-0', 'scene-red-1', 'scene-red-0', 'scene-red-1']);
    expect(r.getStatus().refused).toBe(0);
  });

  it('the soak scene stays inside the 64-entry seed guard and reinforces for its whole 10 minutes', async () => {
    const { perfSceneById } = await import('../../../shared-types/perf/perfScenes.js');
    const soak = perfSceneById('fleet-fight-soak')!;
    expect(soak.room.sceneScript.length).toBeLessThanOrEqual(64);
    const steps = expandRepeats(SceneScriptSchema.parse(soak.room.sceneScript));
    expect(steps.filter((s) => s.action === 'spawn')).toHaveLength(120);
    expect(soak.soak).toBe(true);
    expect(soak.room['subcapWrecks']).toBe(true);
  });

  it('rock-cut steps: spawn the rocks, then cut each by id; a failed cut is refused', () => {
    const rocks: string[] = [], cut: string[] = [];
    const hooks: SceneHooks = {
      ...harness().hooks,
      spawnRock: (id) => { rocks.push(id); return true; },
      cutRock: (id) => { cut.push(id); return id !== 'scene-r-1'; },
    };
    const r = new SceneScriptRunner(SceneScriptSchema.parse([
      { atMs: 0, action: 'rocks', tag: 'r', count: 3, x: 0, y: 0, spread: 500, radius: 90 },
      { atMs: 2000, action: 'rockCut', tag: 'r', count: 3 },
    ]), hooks);
    r.start(0);
    r.tick(1);
    expect(rocks).toEqual(['scene-r-0', 'scene-r-1', 'scene-r-2']);
    expect(cut).toHaveLength(0);
    r.tick(ticksFor(2000));
    expect(cut).toEqual(rocks);
    expect(r.getStatus()).toMatchObject({ spawned: 5, refused: 1 });
  });
});

describe('SceneScriptRunner — articulation sandbox steps (structure-restyle 2f)', () => {
  it('moves a scene ship and starts rig clips with the asked target source', () => {
    const moves: Array<[string, number, number, number]> = [];
    const clips: Array<[string, string | null, unknown]> = [];
    const r = new SceneScriptRunner(SceneScriptSchema.parse([
      { atMs: 0, action: 'move', tag: 'hauler', x: 0, y: 460, speed: 320 },
      { atMs: 0, action: 'rigClip', structure: 'freight_dock', clip: 'arm-reach', targetShip: 'hauler' },
      { atMs: 0, action: 'rigClip', structure: 'freight_dock', clip: 'arm-hold', keepTarget: true },
      { atMs: 0, action: 'rigClip', structure: 'freight_dock', clip: 'arm-retract', fromTip: true },
      { atMs: 0, action: 'rigClip', structure: 'turret', clip: 'door-open' },
      { atMs: 0, action: 'rigClip', structure: 'turret', clip: 'nope' },
    ]), {
      spawn: () => true, markHostileToAll: () => {},
      moveShip: (id, x, y, s) => { moves.push([id, x, y, s]); return true; },
      rigClip: (k, c, t) => { clips.push([k, c, t]); return c !== 'nope'; },
    });
    r.start(0);
    r.tick(0);
    expect(moves).toEqual([['scene-hauler-0', 0, 460, 320]]);
    expect(clips.map((c) => c[2])).toEqual([
      { from: 'ship', id: 'scene-hauler-0' }, { from: 'keep' }, { from: 'tip' }, { from: 'none' }, { from: 'none' },
    ]);
    expect(r.getStatus().refused).toBe(1);
  });

  it('the filmed sandbox scene parses', async () => {
    const { rigSandboxScene, RIG_SANDBOX_E2E_SCENE } = await import('../scenarioLayouts.js');
    expect(SceneScriptSchema.safeParse(rigSandboxScene(4000)).success).toBe(true);
    expect(SceneScriptSchema.safeParse(RIG_SANDBOX_E2E_SCENE).success).toBe(true);
  });
});
