/**
 * Sound spike: the HDR mix. A window rides the loudest sound; anything
 * HDR_RANGE dB under it is not played; one-shots in a frame are judged
 * together; voice limits per type.
 */
import { describe, expect, it } from 'vitest';
import type { Howl } from 'howler';
import { GROUP_CAP, HDR_FLOOR, HDR_RANGE, HDR_RELEASE, SfxEngine, type SfxDef } from './SfxEngine.js';

interface FakeVoice { vol: number; stopped: boolean }
function fakeHowl(log: FakeVoice[]): Howl {
  const voices = new Map<number, FakeVoice>();
  let next = 1;
  const h = {
    play: () => { const id = next++; const v = { vol: 1, stopped: false }; voices.set(id, v); log.push(v); return id; },
    // Howler: one numeric arg that names a voice reads that voice's volume.
    volume: (g?: number, id?: number) => { if (id === undefined && g !== undefined && voices.has(g)) return voices.get(g)!.vol; voices.get(id!)!.vol = g!; return h; },
    fade: (_a: number, to: number, _ms: number, id: number) => { voices.get(id)!.vol = to; return h; },
    once: (ev: string, fn: () => void) => { if (ev === 'fade') fn(); return h; },
    stop: (id: number) => { voices.get(id)!.stopped = true; return h; },
    rate: () => h, stereo: () => h, seek: () => h, duration: () => 6, unload: () => {},
  };
  return h as unknown as Howl;
}

const def = (d: Partial<SfxDef>): SfxDef => ({ files: ['f'], jitter: 0, radius: 3, cap: 4, trim: 1, ...d });

function rig() {
  let t = 0;
  const e = new SfxEngine(() => t);
  const heard: Record<string, FakeVoice[]> = {};
  const add = (id: string, d: Partial<SfxDef>): void => { heard[id] = []; e.addSound(id, def(d), [fakeHowl(heard[id]!)]); };
  add('shot', { db: 140, group: 'heavy', cap: 3, sustain: 0.8, decay: 15 });
  add('laser', { db: 95, group: 'light', sustain: 0.1, decay: 40 });
  add('boom', { db: 122, group: 'medium' });
  add('crack', { db: 130, group: 'medium', sustain: 0, decay: 200 });
  e.setListener(0, 0, 1000);
  return { e, heard, at: (ms: number) => { t = ms; } };
}
const live = (v: FakeVoice[]): FakeVoice[] => v.filter((x) => !x.stopped);

describe('HDR mix', () => {
  it('a railgun shot mutes a laser queued before it in the same frame', () => {
    const { e, heard } = rig();
    e.play('laser', 10, 0);
    e.play('shot', 0, 0);
    e.endFrame();
    expect(e.top).toBe(140);
    expect(live(heard.shot!)).toHaveLength(1);
    expect(live(heard.shot!)[0]!.vol).toBe(1);
    expect(heard.laser).toHaveLength(0); // 95 < 140 - 30: never started
  });

  it('a laser alone plays; a shot then fades the ringing laser out', () => {
    const { e, heard, at } = rig();
    e.play('laser', 0, 0); e.endFrame();
    expect(live(heard.laser!)).toHaveLength(1);
    at(16); e.play('shot', 0, 0); e.endFrame();
    expect(live(heard.laser!)).toHaveLength(0);
  });

  it('a quieter sound inside the window plays under the loudest by the difference', () => {
    const { e, heard } = rig();
    e.play('shot', 0, 0); e.play('boom', 0, 0); e.endFrame();
    expect(live(heard.boom!)[0]!.vol).toBeCloseTo(Math.pow(10, (122 - 140) / 20), 5);
  });

  it('the window falls back no faster than its release, then lets the battle back in', () => {
    const { e, heard, at } = rig();
    e.play('shot', 0, 0); e.endFrame();
    at(1000); e.endFrame(); // envelope 140 - 0.2*15 = 137, release floor 140 - 20 = 120
    expect(e.top).toBeCloseTo(137, 5);
    at(9000); e.endFrame();
    expect(e.top).toBe(HDR_FLOOR);
    e.play('laser', 0, 0); e.endFrame();
    expect(live(heard.laser!)).toHaveLength(1);
    expect(HDR_FLOOR - HDR_RANGE).toBeLessThan(95);
  });

  it('a sound that dies fast lets the window fall only at its release rate', () => {
    const { e, at } = rig();
    e.play('crack', 0, 0); e.endFrame();
    at(500); e.endFrame(); // envelope 130 - 0.5*200 = 30; release stops it at 130 - 10
    expect(e.top).toBeCloseTo(130 - 0.5 * HDR_RELEASE, 5);
  });

  it('a type holds at most its limit; a quieter newcomer is refused', () => {
    const { e, heard, at } = rig();
    for (let i = 0; i < GROUP_CAP.heavy; i++) e.play('shot', i * 1200, 0);
    e.endFrame();
    expect(live(heard.shot!)).toHaveLength(GROUP_CAP.heavy);
    at(16); e.play('shot', 2500, 0, 0.5); e.endFrame();
    expect(live(heard.shot!)).toHaveLength(GROUP_CAP.heavy);
  });

  it('off screen a sound is quieter; on screen it is at full loudness', () => {
    const { e, heard } = rig();
    e.play('boom', 500, 0); e.play('boom', 2000, 0); e.endFrame();
    const v = heard.boom!.map((x) => x.vol);
    expect(v[0]).toBe(1);
    expect(v[1]!).toBeLessThan(1);
  });
});
