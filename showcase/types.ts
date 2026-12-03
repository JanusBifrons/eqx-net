/**
 * Showcase pipeline — shot contract (docs/architecture/showcase-pipeline.md).
 *
 * A shot is DATA plus small async hooks. The recorder drives it in a real
 * browser against an isolated server; the compositor turns the frames into a
 * captioned clip. Adding a feature to the video = adding one file in `shots/`.
 */
import type { Page } from '@playwright/test';
import type { CameraCue } from '../src/core/contracts/cameraScript.js';
import type { LoadSample } from './hostLoad.js';

/** Which server boot a shot needs. Shots are recorded grouped by profile. */
export type ServerProfile =
  /** Living world OFF — engineering/showcase rooms. Fastest, most stable. */
  | 'lean'
  /** Living world ON — galaxy sectors with roaming squads. */
  | 'living'
  /** Living world ON + the wave E2E base (`EQX_E2E_WAVE=1`, fast bot spool). */
  | 'wave'
  /** Living world OFF + 4x sector space: 10x capital hulls need the room
   *  (main's default sector scale is 1 until the solar-system phase). The
   *  page must ask for the same scale (`sectorScale: '4'` in its params). */
  | 'capitals'
  /** The `capitals` boot at REAL naval ranges (`EQX_NAVAL_RANGE=real`, a
   *  16" reaches 38.7 km). The page must ask too (`navalRange: 'real'`). */
  | 'naval'
  /** Solar-system sectors (Phase 4, `EQX_SOLAR_SECTORS=1`), only Sol Prime
   *  booted, living world off. The page must ask too (`solar: '1'`). */
  | 'solar';

/** The order the runner records server profiles in. A shot whose profile is
 *  missing here is never recorded (2026-11-06: the capital shots, profile
 *  `capitals`, were silently skipped). Lock: tests/unit/showcaseProfiles.test.ts. */
export const PROFILE_ORDER: readonly ServerProfile[] = ['lean', 'living', 'wave', 'capitals', 'naval', 'solar'];

export type HudMode = 'full' | 'clean' | 'minimal' | 'none';

export type Section = 'opener' | 'mechanics' | 'tech' | 'trailer';

/** `desktop` = the `--capture` size; `phone` = Pixel 5 portrait;
 *  `phone-landscape` = a touch phone held sideways (844×390 CSS px, 2× DPR). */
export type ShotViewport = 'desktop' | 'phone' | 'phone-landscape';

/** `corner`: a small box at the top right, under the game's top-right buttons,
 *  for a take whose action and bottom HUD fill the lower half. */
export type CaptionLayout = 'lower-third' | 'side' | 'top' | 'corner' | 'none';

export interface ShotTarget {
  /** Engineering/showcase room name (`?room=`). */
  room?: string;
  /** Galaxy sector key (`?galaxy=`). */
  galaxy?: string;
  /** The galaxy landing page (no room). */
  landing?: boolean;
  /** Extra URL params (shipKind, startHostile, initialHull, zoom, ...). */
  params?: Record<string, string | number>;
}

/** Everything a shot hook can use. */
export interface ShotContext {
  page: Page;
  /** Vite origin, e.g. http://localhost:5373 */
  baseUrl: string;
  /** Colyseus HTTP origin, e.g. http://127.0.0.1:2767 */
  serverUrl: string;
  /** Unique per take — isolates `filterBy(['testId'])` rooms. */
  testId: string;
  log(msg: string): void;
  sleep(ms: number): Promise<void>;
  /** Browser viewport the take renders at (capture resolution). */
  viewport: { width: number; height: number };
  /** Map a point authored against a 1920×1080 frame onto this viewport. */
  px(x: number, y: number): { x: number; y: number };
  /** Hold keys down for `ms` (e.g. ['w', 'a']). */
  hold(keys: string[], ms: number): Promise<void>;
  /** Switch to spectator mode as a player does (the Pilot / Spectate toggle).
   *  The pilot's ship parks in the world; the camera becomes the free-roam one. */
  spectate(): Promise<void>;
  cinema: {
    /** Play a camera script. Refused (throws) unless the pilot is spectating:
     *  while flying a ship, a take films the game's follow camera. */
    play(cues: CameraCue[]): Promise<void>;
    stop(): Promise<void>;
    hud(mode: HudMode): Promise<void>;
  };
  /** Restart the server with the same DB (persistence shot). */
  restartServer(): Promise<void>;
  /** Navigate to a target and wait until in-game (or landing ready). */
  enter(target: ShotTarget): Promise<void>;
}

export interface Shot {
  /** Stable id — file name, clip name, `--shot <id>`. */
  id: string;
  section: Section;
  /** Card / lower-third title. */
  title: string;
  /** One-line caption burned into the clip. */
  caption: string;
  /** Feature-inventory ids this shot demonstrates (M1, U4, T2, ...). */
  features: string[];
  /** Feature/architecture doc basenames this shot covers (coverage lock). */
  docs: string[];
  /** In the ~3 min reel, or catalogue-only. */
  reel: boolean;
  server: ServerProfile;
  target: ShotTarget;
  /** HUD while recording (default 'minimal'). */
  hud?: HudMode;
  /** Browser the take renders in (default desktop). Phone takes are framed
   *  in a device bezel on the 1920×1080 output (`compositor.deviceLayout`). */
  viewport?: ShotViewport;
  /** Where the caption sits. Default: `side` for phone, `top` for
   *  phone-landscape, `lower-third` for desktop. `none` = no caption. */
  captionLayout?: CaptionLayout;
  /** Cap the clip's video bitrate (kbit/s) for clips shared on their own
   *  that must stay small. Default: quality-only (CRF 18). */
  maxBitrateKbps?: number;
  /** Show the caption only for the first N ms of the clip (it fades out
   *  then), for a take whose action needs the whole frame. Default: the
   *  whole clip. */
  captionHoldMs?: number;
  /** Log in with the dev test-token account first (default true). */
  auth?: boolean;
  /** Seed localStorage before load (e.g. the wave base owner id). */
  storage?: Record<string, string>;
  /** Runs after entering, before recording starts (unrecorded). */
  prepare?(ctx: ShotContext): Promise<void>;
  /** Resolve to start recording (event-driven takes). Default: start now. */
  startWhen?(ctx: ShotContext): Promise<void>;
  /** Recorded length. */
  durationMs: number;
  /** Camera script, started when recording starts. Needs the pilot in
   *  spectator mode by then (`ctx.spectate()` in prepare/startWhen). */
  camera?: CameraCue[];
  /** Actions during recording; must finish within `durationMs`. */
  run?(ctx: ShotContext): Promise<void>;
  /** The take ends when `run()` resolves (`durationMs` becomes the cap): for
   *  a take whose subject can end early in the game itself (a fight that is
   *  over), so the clip doesn't idle after it. `run()` decides when the
   *  moment is over by reading game state, never by changing play. */
  endsWithRun?: boolean;
  /** Cut these windows out in the edit (e.g. the 30 s warp spool). */
  cuts?: Array<{ fromMs: number; toMs: number; label: string }>;
}

/** Per-clip record written to `showcase-out/manifest.json`. */
export interface ClipRecord {
  id: string;
  sha: string;
  recordedAt: string;
  frames: number;
  durationMs: number;
  deliveredFps: number;
  /** DIFFERENT captured frames per second (repeats of an unchanged page count once). */
  uniqueFps?: number;
  /** Longest run of identical captured frames. */
  longestRepeat?: number;
  /** DIFFERENT frames per second that reached the encoded clip (NaN when unmeasured). */
  encodedUniqueFps?: number;
  /** Where the world froze mid-motion in the encoded clip (`cadence.worldStalls`). */
  worldStalls?: { stalls: number; longest: number; motionPairs: number };
  gapP95Ms: number;
  gapMaxMs: number;
  /** QA verdict; failed clips are flagged for a re-take, never silently used. */
  qa: { ok: boolean; problems: string[] };
  /** Host load around the kept take (record only; `flags` say why it may be untrustworthy). */
  hostLoad?: TakeHostLoad;
  /** Top edge (output px) of the game's bottom HUD during the take, null when
   *  none showed; the lower-third caption sits above it (`captionPlacement`). */
  bottomHudTop?: number | null;
}

export interface TakeHostLoad {
  before: LoadSample;
  after: LoadSample;
  flags: string[];
}
