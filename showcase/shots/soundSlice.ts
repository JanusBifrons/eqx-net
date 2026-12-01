import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CameraCue } from '../../src/core/contracts/cameraScript.js';
import type { Shot, ShotContext } from '../types.js';
import { getShipKind } from '../../src/shared-types/shipKinds.js';
import type { ShipKindId } from '../../src/shared-types/shipKinds.js';
import { artSettled } from './capitals.js';

/**
 * Sound spike (branch spike/sound-slice, never merged): the combat slice with
 * its sound. The harness films frames only, so this shot taps Howler's master
 * gain into a MediaRecorder in the page for the whole run and writes the
 * audio to `EQX_SHOT_AUDIO` (a .webm path); the caller muxes it onto the clip.
 *
 * Same test bed as rail-recut (`battle-railguns-close`), pilot spectating:
 * 1. close on one of our rail battleships while it charges and fires;
 * 2. the most damaged enemy until it dies and breaks up, then its wreck;
 * 3. a few taps on the right rail (UI sounds).
 */

interface SwarmView { kind: number; x: number; y: number; wreckId?: number; shipKind?: string; healthFrac?: number; chargingMask?: number }
interface MirrorView { swarm: Map<number, SwarmView> }
interface Target { id: number; kind: string; x: number; y: number; hp: number; charging?: boolean }

const hold = (x: number, y: number, zoom: number, smoothMs: number): CameraCue => ({ atMs: 0, smoothMs, shot: { kind: 'hold', x, y, zoom } });

/** A rail battleship charging right now (an NPC one: a fleet hull's railgun
 *  has no charge), else the last one that charged, else any. */
async function charger(ctx: ShotContext, last: number | null = null): Promise<Target | null> {
  return ctx.page.evaluate((last) => {
    const m = (globalThis as { __eqxClient?: { mirror: MirrorView } }).__eqxClient?.mirror;
    if (!m) return null;
    let charging: Target | null = null, kept: Target | null = null, any: Target | null = null;
    m.swarm.forEach((e, id) => {
      if (e.kind === 4 || e.shipKind !== 'battleship-rail') return;
      const t = { id, kind: e.shipKind, x: e.x, y: e.y, hp: e.healthFrac ?? 1, charging: !!e.chargingMask };
      if (e.chargingMask) charging = t; else if (id === last) kept = t; else any = any ?? t;
    });
    return charging ?? kept ?? any;
  }, last).catch(() => null);
}

/** The followed ship while alive, else the biggest, most damaged non-rail ship. */
async function weakest(ctx: ShotContext, want: number | null): Promise<Target | null> {
  return ctx.page.evaluate((want) => {
    const m = (globalThis as { __eqxClient?: { mirror: MirrorView } }).__eqxClient?.mirror;
    if (!m) return null;
    let best: Target | null = null, kept: Target | null = null;
    m.swarm.forEach((e, id) => {
      if (e.kind === 4 || e.shipKind === undefined || e.shipKind === 'battleship-rail' || e.healthFrac === undefined) return;
      const t: Target = { id, kind: e.shipKind, x: e.x, y: e.y, hp: e.healthFrac };
      if (id === want) kept = t;
      const rank = e.shipKind === 'heavy-cruiser' ? 0 : e.shipKind === 'destroyer' ? 2 : 1;
      const bRank = best === null ? 9 : (best as Target).kind === 'heavy-cruiser' ? 0 : (best as Target).kind === 'destroyer' ? 2 : 1;
      if (rank < bRank || (rank === bRank && t.hp < (best as Target).hp)) best = t;
    });
    return kept ?? best;
  }, want).catch(() => null);
}

export const soundSlice: Shot = {
  id: 'sound-slice',
  section: 'mechanics',
  title: 'Sound spike',
  caption: 'Sound spike: railgun charge and fire, break-ups, hits, engines and UI taps.',
  features: ['CAP'],
  docs: ['battle-scenarios'],
  reel: false,
  server: 'lean',
  viewport: 'phone-landscape',
  captionLayout: 'none',
  target: { room: 'battle-railguns-close', params: { shipKind: 'battleship-rail', art: 'machined', fx: 'new', touchviz: 1, sfxrec: 1 } },
  hud: 'full',
  durationMs: 110_000,
  endsWithRun: true,
  async startWhen(ctx) {
    await artSettled(ctx);
    await ctx.spectate();
    const c = await charger(ctx);
    const vw = ctx.page.viewportSize()!.width;
    if (c) await ctx.cinema.play([hold(c.x, c.y, vw / (getShipKind('battleship-rail' as ShipKindId).radius * 5), 0)]);
    // Start the audio tap now: it needs the page's Howler (window.Howler).
    await ctx.page.evaluate(() => {
      const g = globalThis as unknown as { Howler?: { ctx: AudioContext; masterGain: GainNode }; __sfxRec?: { rec: MediaRecorder; chunks: Blob[] } };
      const H = g.Howler;
      if (!H?.ctx || !H.masterGain) throw new Error('no Howler web-audio context');
      void H.ctx.resume();
      const dest = H.ctx.createMediaStreamDestination();
      H.masterGain.connect(dest);
      const chunks: Blob[] = [];
      const rec = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128_000 });
      rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      g.__sfxRec = { rec, chunks };
    });
  },
  async run(ctx) {
    const t0 = Date.now();
    const mark = (s: string): void => ctx.log(`  [sound-slice ${((Date.now() - t0) / 1000).toFixed(1)} s] ${s}`);
    await ctx.page.evaluate(() => {
      const r = (globalThis as unknown as { __sfxRec: { rec: MediaRecorder; t0: number } }).__sfxRec;
      r.rec.start(1000); r.t0 = performance.now();
    });
    mark('audio tap recording');
    const vw = ctx.page.viewportSize()!.width;
    const zoomFor = (kind: string, k = 4): number => vw / (getShipKind(kind as ShipKindId).radius * k);

    // 1. An enemy rail battleship charging and firing: until two charges have
    //    ended (fired), at least 20 s, at most 55 s.
    let chargeSeen = 0, last: number | null = null, wasCharging = false, chargesDone = 0;
    while (Date.now() - t0 < 55_000 && (chargesDone < 2 || Date.now() - t0 < 20_000)) {
      const c = await charger(ctx, last);
      if (c?.charging) { chargeSeen++; last = c.id; }
      if (wasCharging && !c?.charging) { chargesDone++; mark(`charge ${chargesDone} ended`); }
      wasCharging = !!c?.charging;
      if (c) await ctx.cinema.play([hold(c.x, c.y, zoomFor(c.kind, 5), 600)]);
      await ctx.sleep(250);
    }
    mark(`to the enemy line (a charging rail battleship seen on ${chargeSeen} polls)`);

    // 2. Most damaged enemy until two die, then their wrecks (~70 s cap).
    let ship: Target | null = null, kills = 0, wreckUntil = 0;
    while (Date.now() - t0 < 96_000 && kills < 2) {
      if (Date.now() < wreckUntil) { await ctx.sleep(250); continue; }
      const t = await weakest(ctx, ship?.id ?? null);
      if (ship !== null && (t === null || t.id !== ship.id)) {
        kills++;
        mark(`the ${ship.kind} died; holding on its wreck`);
        wreckUntil = Date.now() + 9000;
        ship = null;
        continue;
      }
      if (t !== null) {
        if (ship === null) mark(`following the ${t.kind} at ${(t.hp * 100).toFixed(0)} % hull`);
        ship = t;
        await ctx.cinema.play([hold(t.x, t.y, zoomFor(t.kind), ship ? 400 : 900)]);
      } else {
        await ctx.cinema.play([hold(0, 0, vw / 30_000, 900)]);
      }
      await ctx.sleep(150);
    }

    // 3. UI taps on the right rail (open and close two panels).
    mark('UI taps');
    const items = ctx.page.locator('[data-testid="right-rail"] button');
    const n = await items.count().catch(() => 0);
    for (const i of [0, 0, 1, 1]) {
      if (i < n) await items.nth(i).tap({ timeout: 2000 }).catch((e: unknown) => mark(`tap ${i} failed: ${String(e)}`));
      await ctx.sleep(900);
    }
    await ctx.sleep(1500);

    // Stop the tap and hand the audio out.
    const b64 = await ctx.page.evaluate(async () => {
      const r = (globalThis as unknown as { __sfxRec: { rec: MediaRecorder; chunks: Blob[] } }).__sfxRec;
      await new Promise<void>((res) => { r.rec.onstop = () => res(); r.rec.stop(); });
      const buf = new Uint8Array(await new Blob(r.chunks, { type: 'audio/webm' }).arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.prototype.slice.call(buf, i, i + 0x8000) as number[]);
      return btoa(s);
    });
    const out = process.env.EQX_SHOT_AUDIO ?? 'showcase-out/sound-slice.webm';
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, Buffer.from(b64, 'base64'));
    const counts = await ctx.page.evaluate(() => {
      const e = (globalThis as unknown as { __eqxSfx?: { counts: Map<string, number> } }).__eqxSfx;
      return e ? [...e.counts].map(([k, v]) => `${k}=${v}`).join(' ') : 'no engine';
    });
    mark(`sounds started: ${counts}`);
    // The railgun cues with their time in the audio (s): the timing review reads these.
    const cues = await ctx.page.evaluate(() => {
      const g = globalThis as unknown as { __eqxSfx?: { log: Array<[number, string]> }; __sfxRec: { t0: number } };
      const t0 = g.__sfxRec.t0;
      return (g.__eqxSfx?.log ?? []).filter(([, w]) => /rail|release|capital_split|explosion/.test(w)).map(([t, w]) => `${((t - t0) / 1000).toFixed(3)} ${w}`).join('\n');
    });
    writeFileSync(`${out}.cues.txt`, cues);
    mark(`railgun cues -> ${out}.cues.txt (${cues.split('\n').length} lines)`);
    // The battle tape (every engine call, same clock as the audio): the sound lab replays it.
    const tape = await ctx.page.evaluate(() => {
      const g = globalThis as unknown as { __eqxSfx?: { tape: { toJson(from?: number): unknown } | null }; __sfxRec: { t0: number } };
      return JSON.stringify(g.__eqxSfx?.tape?.toJson(g.__sfxRec.t0) ?? null);
    });
    writeFileSync(`${out}.tape.json`, tape);
    mark(`battle tape -> ${out}.tape.json (${(tape.length / 1024).toFixed(0)} KB)`);
    mark(`audio ${(b64.length * 0.75 / 1024).toFixed(0)} KB -> ${out}; ${kills} kills`);
  },
};
