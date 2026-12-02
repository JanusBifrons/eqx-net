/**
 * Per-weapon missile looks (plan ordnance, cruise slice 3). The classic
 * missile sprite (`buildMissileGfx()` with no look) is the heat-seeker's and
 * the fallback for any weapon id not in the table, so it stays pixel-identical.
 *
 * Keyed by the weapon id STRING the missile mirror carries
 * (`MissileRenderState.weaponId`), not `WeaponId`, so this compiles before
 * the sibling PR adds `'cruise-missile'` to the WeaponId union.
 */

/** A non-default missile look. Lengths are world units, drawn pointing up (-y). */
export interface MissileLook {
  /** Table key; stamped on the sprite's `label` so a reused sprite knows its look. */
  readonly key: string;
  /** Nose tip to the body's rear corners (the heat-seeker's is 12: -8..+4). */
  readonly bodyLen: number;
  /** Rear-corner span across (the heat-seeker's is 6). */
  readonly bodyWidth: number;
  readonly bodyColor: number;
  readonly strokeColor: number;
  readonly strokeWidth: number;
  /** Exhaust plume length behind the body (the heat-seeker's tail glow is ~5). */
  readonly plumeLen: number;
  readonly plumeWidth: number;
  readonly plumeColor: number;
  readonly plumeCoreColor: number;
  /** Fades out by `lifePct` near end of life. False: no flight-time limit,
   *  only detonation/despawn ends it. */
  readonly fadesWithLife: boolean;
  /** Fewest CSS px the whole missile (nose to plume tail) is drawn long,
   *  via `minScreenSizeMul` (the projectiles' floor helper). */
  readonly minScreenPx: number;
}

/** The look key of the classic (heat-seeker / unknown) sprite. */
export const DEFAULT_MISSILE_LOOK_KEY = 'missile';

/** The heat-seeker's classic body: 12 u long (nose -8, rear +4), 6 u wide,
 *  with a ~5 u tail glow (circle r 2.5 at +4). */
export const HEAT_SEEKER_BODY_LEN = 12;
export const HEAT_SEEKER_PLUME_LEN = 5;

/** Cruise missile: a capital-killer you can spot coming in. ~1.6x the body,
 *  thicker, in the plan's missile orange, with a ~3x exhaust plume. */
export const CRUISE_MISSILE_LOOK: MissileLook = {
  key: 'cruise-missile',
  bodyLen: HEAT_SEEKER_BODY_LEN * 1.6, // 19.2
  bodyWidth: 6 * 1.5, // 9
  bodyColor: 0xff7a1a,
  strokeColor: 0xffcc55,
  strokeWidth: 1.5,
  plumeLen: HEAT_SEEKER_PLUME_LEN * 3, // 15
  plumeWidth: 6,
  plumeColor: 0xff5500,
  plumeCoreColor: 0xffee88,
  fadesWithLife: false,
  minScreenPx: 10,
};

/** Torpedo (plan ordnance 3b): fat and teal, crawling in on a thick wake,
 *  so a capital crew sees it coming long before it lands. 2x the body,
 *  ~2.3x as wide; it has a flight-time limit, so it fades at end of life. */
export const TORPEDO_LOOK: MissileLook = {
  key: 'torpedo',
  bodyLen: HEAT_SEEKER_BODY_LEN * 2, // 24
  bodyWidth: 14,
  bodyColor: 0x1fc8b4,
  strokeColor: 0x9ff5e8,
  strokeWidth: 2,
  plumeLen: HEAT_SEEKER_PLUME_LEN * 6, // 30
  plumeWidth: 12,
  plumeColor: 0x0f8f88,
  plumeCoreColor: 0xc8fff6,
  fadesWithLife: true,
  minScreenPx: 14,
};

/** Looks by weapon id. `'cruise-missile'` is the sibling ordnance PR's id
 *  (not yet in the WeaponId union). Absent id = the classic sprite. */
export const MISSILE_LOOKS: Partial<Record<string, MissileLook>> = {
  'cruise-missile': CRUISE_MISSILE_LOOK,
  torpedo: TORPEDO_LOOK,
};

/** The look for a missile's weapon id; null = the classic heat-seeker sprite. */
export function missileLookFor(weaponId: string | undefined): MissileLook | null {
  if (weaponId === undefined) return null;
  return Object.prototype.hasOwnProperty.call(MISSILE_LOOKS, weaponId) ? MISSILE_LOOKS[weaponId] ?? null : null;
}

/** Nose tip to plume tail, world units: what the min-size floor measures. */
export function missileLookTotalLen(look: MissileLook): number {
  return look.bodyLen + look.plumeLen;
}
