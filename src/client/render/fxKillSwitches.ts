/**
 * FX kill-switch URL params for heap-bisect measurements
 * (plan: melodic-engelbart, Step 2).
 *
 * Used by perf heap-bisect investigations (the `tests/perf/` combat-heap
 * specs and manual `?nofilters=1` / `?noparticles=1` A/B runs) to A/B/C the
 * FX subsystem against the pre-existing heap leak surfaced in capture
 * `wb1al4` (heap 50→95 MB across 5 min, RAF cascade at ~120 s).
 *
 * - `?nofilters=1` skips every GPU filter attach (LaserGlow / ShieldAura /
 *   DestructionFx).
 *   Particles still spawn.
 * - `?noparticles=1` bypasses all particle spawn paths (EngineEmitter,
 *   ImpactSparks, DestructionFx particles). Filters still attach.
 *
 * Sibling escape hatches:
 * - `?effects=0` bypasses the entire EffectsService (per
 *   src/client/CLAUDE.md "Effects subsystem" — falls back to legacy
 *   inline starburst). Stays the all-or-nothing switch.
 * - `?worker=0` forces main-thread renderer (touch default).
 * - `?art=classic` draws today's flat vector look instead of the Machined art
 *   (`render/art/artMode.ts`; automated browsers default to classic).
 * - `?fx=classic` keeps today's weapon effects, shields, fences and starfield
 *   with the Machined art (`resolveFxMode`; on by default for players, off
 *   for automated browsers; `?fx=new` asks for it).
 */

export interface FxKillSwitches {
  filtersDisabled: boolean;
  particlesDisabled: boolean;
  /** `?nobeams=1` — skip beam (live + remote) Graphics draws. Used by
   *  the phone-stall thermal-isolation A/B to attribute GPU heat. */
  beamsDisabled: boolean;
  /** `?nodmgnumbers=1` — skip damage-number Text rendering. */
  dmgNumbersDisabled: boolean;
  /** `?nohealthbars=1` — skip health-bar Graphics draws. */
  healthBarsDisabled: boolean;
  /** `?noselfdmg=1` — skip damage numbers over the LOCAL ship only (target
   *  numbers still show). Showcase capture: an invulnerable test pilot
   *  (huge `initialHull`) would otherwise accumulate absurd totals. */
  selfDmgNumbersDisabled: boolean;
  /** `?cleanworld=1` — hide debug-flavoured world overlays for showcase
   *  footage: the background spatial grid, the turret aim-guide lines and the
   *  NPC callsign labels (`AI 00F`) and the server-position ghost. Gameplay
   *  visuals are untouched. */
  cleanWorld: boolean;
  /** `?tactical=1` — dev preview of the tactical overlay (range rings, ticks,
   *  swing wedges) round the local ship, until its toggle lands. */
  tacticalDev: boolean;
}

export function readFxKillSwitches(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): FxKillSwitches {
  // Touch devices auto-disable filters (2026-06-01 isolation
  // evidence: LaserGlow + ShieldAura GPU shader passes are 92 % of
  // raf_stutter under 35-drone hostile combat — raf_stutter 93 → 7,
  // GPU Δ +30°C → +11°C, no thermal throttling). `?nofilters=0`
  // explicit URL param opts a touch device BACK IN to filters; the
  // explicit `?nofilters=1` keeps working as before. Desktop /
  // non-touch contexts (jsdom tests, dev) are unaffected — filters
  // stay opt-in via `?nofilters=1`.
  const urlExplicitOff = /\bnofilters=1\b/.test(search);
  const urlExplicitOn = /\bnofilters=0\b/.test(search);
  const isTouch =
    typeof navigator !== 'undefined' &&
    ((navigator as { maxTouchPoints?: number }).maxTouchPoints ?? 0) > 0;
  const filtersDisabled = urlExplicitOff || (isTouch && !urlExplicitOn);
  return {
    filtersDisabled,
    particlesDisabled: /\bnoparticles=1\b/.test(search),
    beamsDisabled: /\bnobeams=1\b/.test(search),
    dmgNumbersDisabled: /\bnodmgnumbers=1\b/.test(search),
    healthBarsDisabled: /\bnohealthbars=1\b/.test(search),
    // The HUD shows your own hull/shield, so incoming damage totals over your
    // ship only hid it (hostile review 2026-11-08): off by default. Read from
    // the URL so the worker renderer sees it too; `noselfdmg=0` turns them on.
    selfDmgNumbersDisabled: !/\bnoselfdmg=0\b/.test(search),
    cleanWorld: /\bcleanworld=1\b/.test(search),
    tacticalDev: /\btactical=1\b/.test(search),
  };
}
