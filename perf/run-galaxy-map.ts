/* eslint-disable no-console -- a CLI: it reports on the console. */
/**
 * Perf scene `galaxy-map-250` (galaxy map at scale, step 2 slice 5).
 *
 *   pnpm perf:galaxy-map [--reps 4] [--base origin/main | --base-dir <checkout>]
 *                        [--head-only] [--cpu-rate 2] [--ignore-ports 2567,5173]
 *                        [--stills <dir>]
 *
 * The in-game galaxy map overlay at ~250 sectors on a sideways phone: the
 * server boots with EQX_GALAXY_SECTORS=x12 (12 copies of the 21-sector galaxy,
 * 252 sectors; the Vite dev server bakes the same copies into the client,
 * galaxyCopies.ts). Each run joins sol-prime as a pilot (Pixel 7 landscape,
 * touch, CPU throttled ×`--cpu-rate`, art=machined&fx=new, main-thread
 * renderer), opens the map from the right rail, then measures one window:
 *   hold the opening view 5 s → pan across (touch drags) → zoom fully out →
 *   hold until at least two 10 s galaxy-stat polls landed in the window.
 * The perf:scenes runner is room-and-camera shaped (a server scene script, a
 * camera hold); this scene is a client gesture script, so it has its own
 * small runner on the same pieces: CaptureServers, the client probe
 * (`?perfprobe=1`), the host-load sample and perf/verdict.ts.
 *
 * Metrics: main-thread frame p50/p95/p99, hitches per minute, renderer cost
 * p95, long tasks, display objects (the whole Pixi stage, the world behind the
 * map included). Percentiles and hitches only, never mean FPS. There is no
 * Text-count hook, so no Text count. A run is INVALID if the map never opened,
 * the client map did not get the copies, fewer than two polls landed, or too
 * few frames were drawn.
 *
 * `--stills <dir>`: no A/B; boots the head arm once and writes open.png,
 * mid.png (after a pan and one wheel zoom-out) and out.png (fully out) of the overlay.
 *
 * Ports: EQX_SHOWCASE_PORT_OFFSET as perf:scenes (base 2767+off / 5373+off,
 * head +1). Only this run's servers are started and stopped.
 */
import { chromium, devices, type Browser, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CaptureServers, defaultPorts, portOffset, type ServerPorts } from '../showcase/servers.js';
import { judgeLoad, sampleHostLoad, DEFAULT_LIMITS } from '../showcase/hostLoad.js';
import { compareArms, MIN_DECISIVE_REPS, type RunMetrics } from './verdict.js';
import { armOrder, evenReps } from './order.js';
import { requireHeavyQueue, shellLine } from '../scripts/dev/heavy-queue-guard.mjs';

const ROOT = process.cwd();
const GPU_ARGS = ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
const PHONE = devices['Pixel 7 landscape']!;
const COPIES = 'x12';
const HOLD_OPEN_MS = 5_000;
const HOLD_OUT_MS = 5_000;
const MIN_POLLS = 2;
const POLL_WAIT_MAX_MS = 30_000;

interface Args { reps: number; base: string; baseDir: string | undefined; headOnly: boolean; cpuRate: number; ignorePorts: number[]; stills: string | undefined }

function parseArgs(argv: string[]): Args {
  const get = (k: string): string | undefined => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  return {
    reps: Number(get('--reps') ?? 4),
    base: get('--base') ?? 'origin/main',
    baseDir: get('--base-dir'),
    headOnly: argv.includes('--head-only'),
    cpuRate: Number(get('--cpu-rate') ?? 2),
    ignorePorts: (get('--ignore-ports') ?? '').split(',').filter(Boolean).map(Number),
    stills: get('--stills'),
  };
}

const gitSha = (dir: string): string => execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: dir }).toString().trim();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The parts of the client probe's reading (`window.__eqxPerf.read()`) this scene reports. */
interface ProbeReading {
  elapsedMs: number; longTaskMs: number; heapMb: number | null;
  main: { frames: number; p50: number; p95: number; p99: number; hitches: number };
  render: { render: { p95: number; p99: number }; displayObjects: number } | null;
}

type Transform = { x: number; y: number; scale: number };
const readTransform = (page: Page): Promise<Transform | null> =>
  page.evaluate(() => (globalThis as { __eqxGalaxyTransform?: () => Transform }).__eqxGalaxyTransform?.() ?? null);

/** Touch drag from (x0,y0) by (dx,dy) over `steps` moves (CDP: real touch → pointer events). */
async function touchDrag(page: Page, x0: number, y0: number, dx: number, dy: number, steps = 12): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 1 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (dx * i) / steps, y: y0 + (dy * i) / steps, id: 1 }] });
    await sleep(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Wheel out until the map's scale stops shrinking (the zoom-out floor). */
async function zoomFullyOut(page: Page, cx: number, cy: number): Promise<Transform | null> {
  let prev = await readTransform(page);
  for (let i = 0; i < 20; i++) {
    await wheelOut(page, cx, cy);
    const t = await readTransform(page);
    if (!t || !prev || t.scale > prev.scale * 0.99) return t;
    prev = t;
  }
  return prev;
}

/** One zoom-out step: wheel ticks at (cx,cy), then let the eased zoom land. */
async function wheelOut(page: Page, cx: number, cy: number): Promise<void> {
  await page.mouse.move(cx, cy);
  for (let k = 0; k < 4; k++) { await page.mouse.wheel(0, 150); await sleep(30); }
  await sleep(400);
}

/** Join sol-prime as a pilot on the phone and open the map overlay from the right rail. */
async function openMap(browser: Browser, baseUrl: string, cpuRate: number): Promise<{ page: Page; polls: () => number; resetPolls: () => void; how: string }> {
  const ctx = await browser.newContext({ ...PHONE });
  const page = await ctx.newPage();
  if (cpuRate > 1) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
  let polls = 0;
  page.on('requestfinished', (r) => { if (r.url().includes('/galaxy/snapshot')) polls++; });
  page.on('request', (r) => { if (GALAXY_MODULE.test(r.url())) galaxyModuleUrl.set(page, r.url()); });
  const p = new URLSearchParams({ galaxy: 'sol-prime', startMode: 'fly', testId: randomUUID(), art: 'machined', fx: 'new', diag: '0', perfprobe: '1' });
  await page.goto(`${baseUrl}/?${p}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => !!(globalThis as { __eqxPerf?: unknown }).__eqxPerf, null, { timeout: 180_000 });
  await page.waitForSelector('[data-testid="warp-screen"][data-warp-visible="0"]', { state: 'attached', timeout: 180_000 });
  await page.locator('[data-testid="hud-sector"]').waitFor({ timeout: 60_000 });
  let how = 'right rail';
  try {
    await page.locator('[data-testid="right-rail-galaxy"]').tap({ timeout: 5_000 });
    await page.locator('[data-testid="galaxy-open-map"]').tap({ timeout: 5_000 });
  } catch {
    how = 'M key (rail entry not found)';
    await page.keyboard.press('m');
  }
  await page.locator('[data-testid="galaxy-map-screen"]').waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForFunction(() => typeof (globalThis as { __eqxGalaxyTransform?: unknown }).__eqxGalaxyTransform === 'function', null, { timeout: 15_000 });
  await sleep(1_500); // the opening glide settles
  return { page, polls: () => polls, resetPolls: () => { polls = 0; }, how };
}

/** The galaxy module URL the page loaded (Vite dev serves it under /@fs/). */
const GALAXY_MODULE = /\/core\/galaxy\/galaxy\.ts(\?|$)/;
const galaxyModuleUrl = new WeakMap<Page, string>();

/** Did the CLIENT get the copies? Imports the very galaxy module the page
 *  loaded (same Vite URL, so the same instance) and counts its sectors and
 *  copy keys. Badges cannot tell: an empty copy sector shows no badges. */
async function clientHasCopies(page: Page): Promise<{ sectors: number; copyKeys: number }> {
  return page.evaluate(async (url) => {
    if (!url) return { sectors: -1, copyKeys: -1 };
    const mod = (await import(/* @vite-ignore */ url)) as { GALAXY_SECTORS: readonly { key: string }[] };
    return { sectors: mod.GALAXY_SECTORS.length, copyKeys: mod.GALAXY_SECTORS.filter((x) => /-x\d+$/.test(x.key)).length };
  }, galaxyModuleUrl.get(page) ?? null);
}

async function measureOnce(browser: Browser, baseUrl: string, cpuRate: number, log: (m: string) => void): Promise<RunMetrics> {
  const { page, polls, resetPolls, how } = await openMap(browser, baseUrl, cpuRate);
  try {
    const vp = page.viewportSize()!;
    const cx = vp.width / 2, cy = vp.height / 2;
    const t0 = await readTransform(page);
    await page.evaluate(() => (globalThis as unknown as { __eqxPerf: { reset(): Promise<void> } }).__eqxPerf.reset());
    resetPolls();
    const start = Date.now();
    await sleep(HOLD_OPEN_MS);
    // Pan across: three sweeps right-to-left, then one back up.
    for (let i = 0; i < 3; i++) await touchDrag(page, vp.width * 0.8, cy, -vp.width * 0.6, 0);
    await touchDrag(page, cx, vp.height * 0.3, 0, vp.height * 0.4);
    const tOut = await zoomFullyOut(page, cx, cy);
    await sleep(HOLD_OUT_MS);
    while (polls() < MIN_POLLS && Date.now() - start < POLL_WAIT_MAX_MS) await sleep(250);
    const client = await page.evaluate(() => (globalThis as unknown as { __eqxPerf: { read(): Promise<ProbeReading> } }).__eqxPerf.read());
    const copies = await clientHasCopies(page);
    const minutes = Math.max(1e-3, client.elapsedMs / 60_000);
    const noCopies = copies.sectors < 200;
    const reasons: string[] = [];
    if (polls() < MIN_POLLS) reasons.push(`only ${polls()} galaxy-stat polls in the window`);
    if (noCopies) reasons.push(`client galaxy has ${copies.sectors} sectors, ${copies.copyKeys} copies (want 252)`);
    if (client.main.frames <= 30) reasons.push(`frames ${client.main.frames}`);
    if (!t0 || !tOut || tOut.scale >= t0.scale) reasons.push(`zoom-out did not shrink the map (${t0?.scale} → ${tOut?.scale})`);
    const m: RunMetrics = {
      valid: reasons.length === 0,
      ...(reasons.length ? { invalidReason: reasons.join('; ') } : {}),
      timing: {
        clientFrameP50: client.main.p50, clientFrameP95: client.main.p95, clientFrameP99: client.main.p99,
        clientHitchesPerMin: client.main.hitches / minutes,
        renderP95: client.render?.render.p95 ?? 0, renderP99: client.render?.render.p99 ?? 0,
        longTaskMsPerMin: client.longTaskMs / minutes,
      },
      counts: {
        displayObjects: client.render?.displayObjects ?? 0,
        polls: polls(),
        heapMb: client.heapMb ?? 0,
        scaleOpen: t0?.scale ?? 0,
        scaleOut: tOut?.scale ?? 0,
      },
      raw: { client, copies, openedBy: how },
    };
    log(`    frame p50/p95/p99 ${client.main.p50}/${client.main.p95}/${client.main.p99} ms · hitches ${m.timing['clientHitchesPerMin']!.toFixed(1)}/min · render p95 ${m.timing['renderP95']} ms · objects ${m.counts['displayObjects']} · polls ${polls()} · scale ${t0?.scale.toFixed(3)} → ${tOut?.scale.toFixed(3)} · opened by ${how}${m.valid ? '' : ` · INVALID: ${m.invalidReason}`}`);
    return m;
  } finally {
    await page.context().close();
  }
}

async function stills(browser: Browser, baseUrl: string, cpuRate: number, dir: string, log: (m: string) => void): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const { page, how } = await openMap(browser, baseUrl, cpuRate);
  const vp = page.viewportSize()!;
  const cx = vp.width / 2, cy = vp.height / 2;
  const shot = async (name: string): Promise<void> => {
    await sleep(1_200);
    await page.screenshot({ path: path.join(dir, `${name}.png`) });
    log(`  ${name}.png · transform ${JSON.stringify(await readTransform(page))} · client galaxy ${JSON.stringify(await clientHasCopies(page))}`);
  };
  log(`  map opened by ${how} · browser has process: ${await page.evaluate(() => typeof (globalThis as { process?: unknown }).process)}`);
  await shot('open');
  await touchDrag(page, vp.width * 0.8, cy, -vp.width * 0.5, 0);
  await wheelOut(page, cx, cy);
  await shot('mid');
  await zoomFullyOut(page, cx, cy);
  await shot('out');
  await page.context().close();
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.stills) requireHeavyQueue({ kind: 'perf', command: `pnpm perf:galaxy-map ${shellLine(process.argv.slice(2))}`.trim() });
  const log = (m: string): void => { console.log(m); };
  // Server AND Vite read it: the server boots 252 sectors, Vite bakes the copies into the client.
  process.env['EQX_GALAXY_SECTORS'] = COPIES;
  const serverEnv = { EQX_GALAXY_SECTORS: COPIES };
  const runDir = path.join(ROOT, 'perf', '.run', `galaxy-map-${process.pid}`);
  const basePorts: ServerPorts = defaultPorts();
  const headPorts: ServerPorts = { server: basePorts.server + 1, vite: basePorts.vite + 1 };
  type Arm = { name: 'base' | 'head'; dir: string; sha: string; servers: CaptureServers };
  const mk = (name: Arm['name'], dir: string, ports: ServerPorts): Arm => {
    const rd = path.join(runDir, name); mkdirSync(rd, { recursive: true });
    return { name, dir, sha: gitSha(dir), servers: new CaptureServers(dir, rd, ports, serverEnv) };
  };
  const head = mk('head', ROOT, headPorts);
  const arms: Arm[] = [];
  if (!args.headOnly && !args.stills) {
    if (!args.baseDir) throw new Error('--base-dir <checkout of the base> is required for an A/B (it must carry the galaxy-copies client hook)');
    arms.push(mk('base', path.resolve(args.baseDir), basePorts));
  }
  arms.push(head);

  const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
  const results: Record<Arm['name'], RunMetrics[]> = { base: [], head: [] };
  try {
    if (args.stills) {
      log(`stills: head@${head.sha} · ${COPIES} · Pixel 7 landscape · CPU ×${args.cpuRate}`);
      await head.servers.ensure('living');
      await stills(browser, head.servers.baseUrl, args.cpuRate, args.stills, log);
      return;
    }
    const reps = args.headOnly ? Math.max(1, args.reps) : evenReps(args.reps);
    if (!args.headOnly && reps < MIN_DECISIVE_REPS) log(`note: ${reps} reps per arm can never reach p < 0.05`);
    log(`galaxy-map-250: ${COPIES} · reps ${reps} · arms ${arms.map((a) => `${a.name}@${a.sha}`).join(' vs ')} · Pixel 7 landscape · CPU ×${args.cpuRate}`);
    const loadOpts = { ignorePorts: args.ignorePorts, portOffsets: [portOffset()] };
    for (let rep = 0; rep < reps; rep++) {
      for (const a of armOrder(arms, rep)) {
        for (const o of arms) if (o !== a) o.servers.stop();
        // CPU is judged BEFORE this arm's 252-sector server boots (that server is the scene).
        const before = await sampleHostLoad(loadOpts);
        const pre = judgeLoad(before, { gateCpu: true, limits: DEFAULT_LIMITS });
        log(`rep ${rep + 1}/${reps}: ${a.name} (host CPU ${before.cpuPct}% · free ${before.freeMemMb} MB)`);
        await a.servers.ensure('living');
        let m: RunMetrics;
        try { m = await measureOnce(browser, a.servers.baseUrl, args.cpuRate, log); } catch (e) {
          m = { valid: false, invalidReason: `failed: ${(e as Error).message.split('\n')[0]}`, timing: {}, counts: {}, raw: null };
          log(`    FAILED ${m.invalidReason}`);
        }
        if (pre.length) { m.valid = false; m.invalidReason = [m.invalidReason, `busy host: ${pre.join(', ')}`].filter(Boolean).join('; '); log(`    INVALID busy host: ${pre.join(', ')}`); }
        m.load = { before, after: null };
        results[a.name].push(m);
        a.servers.stop();
      }
    }
  } finally {
    await browser.close();
    for (const a of arms) a.servers.stop();
  }
  const verdict = args.headOnly ? null : compareArms(results.base, results.head);
  mkdirSync(path.join(ROOT, 'perf', 'ledger'), { recursive: true });
  const file = path.join(ROOT, 'perf', 'ledger', `${new Date().toISOString().replace(/[:.]/g, '-')}-${head.sha}-galaxy-map-250.json`);
  writeFileSync(file, JSON.stringify({
    when: new Date().toISOString(), scene: 'galaxy-map-250', copies: COPIES, device: 'Pixel 7 landscape (emulated)', cpuRate: args.cpuRate,
    host: { cpuModel: os.cpus()[0]?.model.trim(), threads: os.cpus().length, totalMemMb: Math.round(os.totalmem() / 2 ** 20) },
    arms: arms.map((a) => ({ name: a.name, sha: a.sha })), verdict, base: results.base, head: results.head,
  }, null, 2));
  log(`\nledger: ${path.relative(ROOT, file)}`);
  if (verdict) {
    log(`\ngalaxy-map-250: ${verdict.status}${verdict.reason ? ` (${verdict.reason})` : ''}`);
    for (const r of verdict.rows) log(`  ${r.status.padEnd(12)} ${r.metric.padEnd(20)} base ${r.base} · head ${r.head} · ×${r.ratio} · p=${r.p}${r.note ? ` · ${r.note}` : ''}`);
    process.exit(verdict.status === 'GREEN' ? 0 : verdict.status === 'INCONCLUSIVE' ? 3 : 1);
  }
}

void main().catch((e) => { console.error(e); process.exit(2); });
