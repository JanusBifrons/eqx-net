/**
 * Ship-kind catalogue — schemas and shared templates. Split out from
 * the monolithic `shipKinds.ts` per the god-file refactor plan
 * (`docs/plans/refactor-god-files.md`, commit 4).
 *
 * Living in `src/shared-types/` (pure TS + zod, no runtime behaviour) is what
 * lets server / core / client all read the same definitions without violating
 * the boundary invariants.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Visual shape — a discriminated union (2026-06-13, composite-ships Phase 0).
//
//   - 'polygon'   : a single polygon in entity-local space, Pixi-up convention
//                   (nose at -y, tail at +y). The ONLY variant shipped today;
//                   every catalogue kind stays a polygon and renders/collides
//                   exactly as before this union landed. Same convention as
//                   `buildShipGfx` / `buildDroneGfx` in `PixiRenderer.ts`.
//   - 'composite' : a ship authored from multiple visual components ("parts")
//                   over a single gross collision `hull`. Phase 1 fills in the
//                   renderer + authors the first composite kind; Phase 0 only
//                   makes the union representable (additive — no kind uses it).
// ---------------------------------------------------------------------------

/** Single-polygon ship shape — the legacy (and currently only) variant. The
 *  schema object was historically named `ShipShapeSchema`; the union now wears
 *  that name and this is the polygon member. */
export const ShipPolygonShapeSchema = z
  .object({
    kind: z.literal('polygon'),
    /** Local-space points, [x, y]. Nose typically at (0, -radius). */
    points: z.array(z.tuple([z.number(), z.number()])).min(3),
    /** Fill colour as a 24-bit RGB integer (e.g. `0x00ff88`). */
    color: z.number().int().nonnegative(),
    /** Uniform scale applied to the points at draw time. Default 1. */
    scale: z.number().positive().default(1),
  })
  .strict();
export type ShipPolygonShape = z.infer<typeof ShipPolygonShapeSchema>;

/** One visual component of a composite ship. A part is a polygon in
 *  entity-local space, placed at an offset + optional rotation/scale/mirror,
 *  with its own fill (and optional stroke) colour. Parts are PURELY VISUAL —
 *  per-part live collision is intentionally NOT modelled (the composite's gross
 *  `hull` is the single collider; see `ShipCompositeShapeSchema`). The
 *  optional `role` / `mass` / `canScrap` fields are forward-looking hooks for
 *  a later "ship authored from salvageable components" feature and carry no
 *  Phase 0/1 behaviour. */
export const ShipPartSchema = z
  .object({
    /** Local-space points, [x, y], for this component's polygon (≥ 3). */
    points: z.array(z.tuple([z.number(), z.number()])).min(3),
    /** Fill colour as a 24-bit RGB integer. */
    color: z.number().int().nonnegative(),
    /** Optional outline colour (24-bit RGB). */
    stroke: z.number().int().nonnegative().optional(),
    /** Optional outline width in entity-local units. */
    strokeWidth: z.number().positive().optional(),
    /** Component offset from the ship origin, entity-local X. */
    offsetX: z.number().finite(),
    /** Component offset from the ship origin, entity-local Y. */
    offsetY: z.number().finite(),
    /** Optional rotation of the component about its offset, radians. */
    rotation: z.number().finite().optional(),
    /** Optional per-component uniform scale (multiplies the shape scale). */
    scale: z.number().positive().optional(),
    /** Optional mirror flag (e.g. for a left/right wing pair authored once). */
    mirror: z.boolean().optional(),
    /** Optional semantic role tag (forward-looking; unused in Phase 0/1). */
    role: z.string().optional(),
    /** Optional component mass contribution (forward-looking; unused). */
    mass: z.number().positive().optional(),
    /** Optional "this part can be scrapped/salvaged" flag (forward-looking). */
    canScrap: z.boolean().optional(),
  })
  .strict();
export type ShipPart = z.infer<typeof ShipPartSchema>;

/** Composite ship shape — a ship authored from multiple visual `parts` over a
 *  single gross collision `hull`.
 *
 *  - `hull`  : the GROSS collision outline (Pixi-up convention, like a
 *              polygon shape's `points`). This is the single collider the
 *              physics + hitscan see — per-part live collision is intentionally
 *              NOT modelled.
 *  - `parts` : the visual components, each a polygon placed at an offset. They
 *              drive ONLY rendering; the renderer arm for this variant lands in
 *              Phase 1 (Phase 0 makes it representable but no kind uses it). */
export const ShipCompositeShapeSchema = z
  .object({
    kind: z.literal('composite'),
    /** Uniform scale applied to the hull + parts at draw time. Default 1. */
    scale: z.number().positive().default(1),
    /** Gross collision outline (Pixi-up), [x, y] points (≥ 3). */
    hull: z.array(z.tuple([z.number(), z.number()])).min(3),
    /** Visual components (≥ 1). Purely visual; no per-part collision. */
    parts: z.array(ShipPartSchema).min(1),
  })
  .strict();
export type ShipCompositeShape = z.infer<typeof ShipCompositeShapeSchema>;

/** Visual shape of a ship — a discriminated union over `kind`. Polygon is the
 *  only variant shipped today; composite is additive (Phase 0). */
export const ShipShapeSchema = z.discriminatedUnion('kind', [
  ShipPolygonShapeSchema,
  ShipCompositeShapeSchema,
]);
export type ShipShape = z.infer<typeof ShipShapeSchema>;

// ---------------------------------------------------------------------------
// Weapon mounts + slots — multi-mount/turret refactor (Phase 1, 2026-05-11).
//
// A `WeaponMount` is a physical hardpoint on the ship: local offset from the
// ship's centre, a resting (base) angle, an arc of permissible rotation, a
// rotation speed (zero = fixed mount), and a weapon (catalogue id).
//
// A `WeaponSlot` is a logical grouping of mounts. The pilot selects an
// "active slot"; only mounts in the active slot run target-pick AI, rotate
// to aim, and fire. Slots are how a ship with both a forward cannon and a
// rear turret lets the pilot choose which set is hot. The fire trigger fans
// out to every mount in the active slot in one frame (intentional misses
// included for arc-limited mounts).
//
// `WeaponId` is duplicated as a local zod enum to keep `src/shared-types/`
// self-contained. Parity with the runtime catalogue at
// `src/core/combat/WeaponCatalogue.ts` is asserted in
// `tests/unit/shipKinds.test.ts` — adding a weapon means extending both
// places, and the test fails until they agree.
// ---------------------------------------------------------------------------

/** Catalogue-id of the weapon installed in a mount. Must match a
 *  `WeaponId` from `src/core/combat/WeaponCatalogue.ts`. */
export const MountWeaponIdSchema = z.enum(['hitscan', 'laser', 'heat-seeker', 'pulse-orb', 'charge-laser', 'autocannon', 'naval_s', 'naval_m', 'naval_l', 'naval_xl', 'naval_xxl', 'naval_siege', 'railgun', 'heavy_beam', 'mining_laser', 'tractor', 'aa_bolt', 'pdc', 'cruise-missile', 'torpedo']);

export const WeaponMountSchema = z
  .object({
    /** Unique within the ship-kind, e.g. 'forward', 'wing-l', 'rear'. */
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    /** Ship-relative offset of the mount, in entity-local units (Pixi-up:
     *  forward = -y, right = +x). The visual turret sprite is drawn here. */
    localX: z.number().finite(),
    localY: z.number().finite(),
    /** Resting angle of the barrel, ship-relative, in radians. 0 = barrel
     *  points down-+y axis (i.e. forward) by Pixi convention; π for a
     *  rear-facing mount. Final world fire direction is
     *  `ship.angle + baseAngle + currentMountAngle`. */
    baseAngle: z.number().finite(),
    /** Lower bound on rotation from `baseAngle`, radians. Equal min=max ⇒
     *  fixed mount. The legacy single-forward-mount ships set both to 0. */
    arcMin: z.number().finite(),
    /** Upper bound on rotation from `baseAngle`, radians. Must be ≥ arcMin. */
    arcMax: z.number().finite(),
    /** Maximum rotation rate, rad/s. 0 ⇒ no rotation (fixed). The TurretAi
     *  uses this to limit per-tick angle delta when slewing toward target. */
    rotationSpeed: z.number().min(0),
    /** Catalogue id of the weapon in this mount. Data-driven so a future
     *  loadout UI can swap weapons without touching ship-kind definitions. */
    weaponId: MountWeaponIdSchema,
    /** Mount size (ship scale infrastructure): scales the weapon's reach,
     *  projectile radius and splash via `MOUNT_SIZE_TUNING`. Absent ⇒ the
     *  ship's size-class default (`S` for today's ships). */
    size: z.enum(['AA', 'S', 'M', 'L', 'XL']).optional(),
    /** Capital naval turrets: barrels per gunhouse (1 single, 2 twin, 3
     *  triple) and a scale on the calibre-class geometry (destroyer 5" mounts
     *  are relatively larger on a narrow beam). Visual + muzzle geometry
     *  only; a mount still fires one shot. */
    barrels: z.number().int().min(1).max(4).optional(),
    turretScale: z.number().positive().optional(),
  })
  .strict()
  .refine((m) => m.arcMax >= m.arcMin, {
    message: 'arcMax must be ≥ arcMin',
    path: ['arcMax'],
  });
export type WeaponMount = z.infer<typeof WeaponMountSchema>;

export const WeaponSlotSchema = z
  .object({
    /** Unique within the ship-kind, e.g. 'primary', 'secondary'. */
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    displayName: z.string().min(1),
    /** Ordered list of mount ids that belong to this slot. Each mount must
     *  exist on the same ship-kind, and each mount can belong to at most one
     *  slot — both invariants are enforced by `ShipKindSchema`'s top-level
     *  refinement. The ordering is the canonical fire-order (mount 0 fires
     *  first, etc.) for any future serial-fire effects; today all mounts in
     *  a slot fire on the same tick so the order is presentation-only. */
    mountIds: z.array(z.string()).min(1),
    /** Optional override for the energy drained per trigger of THIS slot.
     *  When absent, the slot cost defaults to the MAX `energyCost` of its
     *  mounts' weapons (see `resolveSlotEnergyCost`). Present only where a
     *  kind wants a per-chassis tweak — e.g. the gunship's two-barrel slot
     *  costs slightly more than a single-barrel bolt ship. (plan §3.3) */
    energyCost: z.number().nonnegative().optional(),
    /** How many targets this weapon group can hold locked (exp/fire-control).
     *  Absent ⇒ 1 for sub-capitals, 3 for capitals (`lockCapacityFor`). */
    lockCapacity: z.number().int().min(1).max(8).optional(),
    /** Starting fire mode for the group: 'auto' fires at its lock whenever it
     *  can; 'manual' only while the pilot holds the group. Absent ⇒ 'auto'. */
    defaultMode: z.enum(['auto', 'manual']).optional(),
    /** Index into the HUD's group colour palette (what's shooting what). */
    colour: z.number().int().min(0).max(7).optional(),
  })
  .strict();
export type WeaponSlot = z.infer<typeof WeaponSlotSchema>;

// ---------------------------------------------------------------------------
// AI role — the tactical archetype an NPC of this kind flies as.
// ---------------------------------------------------------------------------

export const AI_ROLES = [
  'scout', 'interceptor', 'fighter', 'gunship', 'missileBoat', 'capital', 'robot', 'civilian',
] as const;
export const AiRoleSchema = z.enum(AI_ROLES);
export type AiRole = z.infer<typeof AiRoleSchema>;

// ---------------------------------------------------------------------------
// ShipKind — the absolute (not multiplicative) tuning record. Adding a new
// kind never requires diffing against a base — every value is final.
// ---------------------------------------------------------------------------

export const ShipKindSchema = z
  .object({
    /** Stable, lowercase identifier. Wire and persistence safe. */
    id: z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/),
    displayName: z.string().min(1),
    description: z.string().default(''),

    // -- Player physics ----------------------------------------------------
    /** Per-tick forward impulse applied while the player holds W / Up. */
    thrustImpulse: z.number().positive(),
    /** Multiplier on `thrustImpulse` while reverse (S / Down) is held.
     *  0 disables reverse, 1 = same magnitude as forward thrust. */
    reverseFactor: z.number().min(0).max(1),
    /** Multiplier on forward thrust impulse while Shift is also held.
     *  Steady-state boosted speed = `thrustImpulse * boostMultiplier /
     *  (1 - e^(-linearDamping/60))`. */
    boostMultiplier: z.number().min(1),
    /** Yaw rate in rad/s while a turn key is held. The controller writes
     *  `body.setAngvel(±maxAngvel)` directly — there is no eased ramp-up.
     *  When the key is released, `angularDamping` decays the angvel. */
    maxAngvel: z.number().positive(),
    /** Capital ships: per-tick torque impulse while a turn is held. The
     *  body's inertia and `angularDamping` then set how fast it starts
     *  turning and its top rate (WW2 research: big hulls are slow to
     *  respond). Absent ⇒ the turn snaps to `maxAngvel` (every legacy kind). */
    turnTorque: z.number().positive().optional(),
    /** Hard ceiling on linear velocity magnitude. Per-tick clamp keeps the
     *  ship from running away from the camera. */
    maxSpeed: z.number().positive(),
    /** Rapier `setLinearDamping` value. High = car-like coast-to-stop. */
    linearDamping: z.number().nonnegative(),
    /** Rapier `setAngularDamping` value. */
    angularDamping: z.number().nonnegative(),
    /** Strength of the per-tick lateral-velocity bleed. The lateral-velocity
     *  half-life is `ln(2) / -ln(1 - grip)` ticks at 60 Hz, so:
     *    0     = ice (sideways drift forever; pure space-feel)
     *    0.012 = ≈ 1 s half-life (heavy slide)
     *    0.025 = ≈ 460 ms half-life (clear drift)
     *    0.05  = ≈ 230 ms half-life (quick drift)
     *    0.25  = ≈ 40 ms half-life (instant snap — too grippy for arcade)
     *    1     = on-rails (cancels lateral every tick)
     *  Lower = more drifty. */
    lateralGrip: z.number().min(0).max(1),
    /** Collider radius. Also drives sprite scale. Authored at 1×; the
     *  catalogue scales it (see `shipScale/tuning.ts`). */
    radius: z.number().positive(),
    /** Size class (ship scale infrastructure): picks the class row of
     *  `CLASS_TUNING`. Absent ⇒ from the unscaled radius. */
    sizeClass: z.enum(['fighter', 'frigate', 'cruiser', 'capital']).optional(),
    /** Thrusters (ship scale infrastructure — motion model): how many main
     *  engines and their nozzle radius at 1× (world units). Thrust comes from
     *  total nozzle area, so more or bigger engines push a heavy hull harder.
     *  Absent ⇒ one nozzle of the default size for its radius.
     *  Art only (the forge and engine FX; physics reads count and size):
     *  `bell` draws round bell nozzles (rim, dark throat, hot core) instead of
     *  the default block nozzle; `plume` is the full-thrust flame length as a
     *  fraction of the hull length (absent ⇒ the forge's default for its class). */
    thrusters: z.object({
      count: z.number().int().min(1), size: z.number().positive(),
      bell: z.boolean().optional(), plume: z.number().positive().max(1).optional(),
    }).strict().optional(),
    /** Per-kind scale on top of the global ship scale (tuning one hull). */
    sizeScale: z.number().positive().optional(),
    /** Set by the catalogue: the total factor this kind was scaled by. Never
     *  author it. */
    appliedScale: z.number().positive().optional(),
    /** Set by the catalogue: the motion model's mass multiplier, applied to
     *  each side's EFFECTIVE mass (`massOf`), so a kind with no authored
     *  mass keeps its side's fallback. Never author it. */
    massScale: z.number().positive().optional(),
    /** Optional translational mass override. Default 1 (the historical
     *  pinned value — every legacy kind sat at mass 1 for "arcade-feel
     *  parity"). Bumping this scales how much the body resists pushes
     *  and ramming impulses; angular inertia is auto-scaled to the disc
     *  formula `0.5 * mass * radius²` so heavier ships also pivot
     *  proportionally slower under torque. Used by ships that are
     *  semantically heavy (e.g. the huge T-shaped Crossguard variant
     *  spawned in the engineering shield-test room). */
    mass: z.number().positive().optional(),
    /** Engineering-only test fixture (e.g. the scale-10 `crossguard` and
     *  `el` chassis used by smoke-test rooms). Excluded from the galaxy
     *  spawn pool — `GAMEPLAY_SHIP_KINDS_LIST` filters these out and
     *  `pickRandomShipKind` / `HunterBotPool.seed` consume that filtered
     *  list. Player ships and `JoinOption.shipKind`-driven spawns can
     *  still pick them explicitly; this only gates the *random* picker
     *  used by ambient drone seeding + Living World hunter bots.
     *  Default `false`. Added 2026-05-28 (capture ilhqk6) — engineering
     *  kinds were leaking into Sol Prime as hunter bots, producing the
     *  "square ship bigger than its shield" smoke report. */
    engineeringOnly: z.boolean().optional(),
    /** Allegiance (plan peppy-jumping-pinwheel P0) — which NPC side a swarm
     *  entity of this kind fights for. Absent ⇒ `'drones'` (every pre-P0 kind).
     *  Derived from the kind so it costs zero wire bytes (the client already
     *  has the kind from the swarm record). See `src/shared-types/allegiances.ts`. */
    allegiance: z.enum(['drones', 'robots', 'traders']).optional(),
    /** NPC-only kind (robots, haulers, loot pods). Excluded from
     *  `GAMEPLAY_SHIP_KINDS_LIST` (random drone pickers) AND rejected as a
     *  PLAYER ship kind server-side (`isPlayableShipKindId`). Default `false`. */
    npcOnly: z.boolean().optional(),
    /** `false` ⇒ never picked by the RANDOM spawn pools
     *  (`GAMEPLAY_SHIP_KINDS_LIST` → `HunterBotPool`, `SwarmSpawner`) while
     *  staying player-pilotable (unlike `npcOnly`). For kinds that only exist
     *  because an owner bought / built them (e.g. a future mining barge).
     *  Absent ⇒ eligible (every existing kind). */
    randomSpawn: z.literal(false).optional(),
    /** Cargo capacity (weight units) override. Absent ⇒ derived from hull
     *  toughness — `cargoCapacityForMaxHealth` (shared-types/goods.ts) is the
     *  one place this is read, on server and client alike (#15). */
    cargoCapacity: z.number().int().positive().optional(),
    /** An NPC (swarm kind-1) entity of this kind scoops loot pods into its own
     *  hold through the player pickup path (`LootCollectors.fill`),
     *  with capacity from `cargoCapacityForMaxHealth`. Default `false`. */
    collectsLoot: z.boolean().optional(),
    /** Immune to `LoadShedder` eviction (haulers, nexi, elites — entities whose
     *  silent removal would destroy value or break a world state machine).
     *  Default `false`. */
    shedImmune: z.boolean().optional(),
    /** Initial (and `ShipState.maxHealth`) health value. */
    maxHealth: z.number().positive(),

    // -- Shield (Halo-style outer layer, 2026-05-16) -----------------------
    /** Full shield pool. Covers the whole hull and absorbs damage; the
     *  final hit before it drops is FULLY absorbed (no spillover -- a 1 HP
     *  shield eats an arbitrarily large single hit, then is 0). Shield > 0
     *  => cheap circle collision; shield 0 => exact rendered polygon.
     *  Transient: always (re)spawns full, never persisted (only hull
     *  persists), so it is exempt from the catalogue-version hull-drift
     *  clamp despite being a numeric stat. 0 => no shield at all (every
     *  capital): the ship is always hit and collides on its hull. */
    shieldMax: z.number().nonnegative(),
    /** Ticks of zero damage (shield OR hull) before regen begins. 60 Hz,
     *  so 300 ~= 5 s (Halo-classic). Any hit resets the timer. */
    shieldRegenDelayTicks: z.number().int().positive(),
    /** Shield HP restored per tick once regen is active. Authored as
     *  shieldMax / 120 so a fully-broken shield refills in ~2 s at 60 Hz.
     *  0 for a kind with no shield. */
    shieldRegenRate: z.number().nonnegative(),

    // -- Energy (weapons/energy/AI overhaul, 2026-06-01) -------------------
    /** Full energy pool. ALL weapon slot triggers AND boosting drain from
     *  this single pool; it regenerates at a steady rate every tick (no
     *  post-spend delay, unlike shield — so the bar feels alive). Like
     *  shield, energy is TRANSIENT: always (re)spawns full, never persisted,
     *  so it is exempt from the catalogue-version hull-drift clamp despite
     *  being a numeric stat. Optional in the schema for backward-compat with
     *  any external snapshot that pre-dates the energy system; every kind
     *  shipped in `SHIP_KINDS` carries it. See
     *  `docs/plans/weapons-energy-ai-overhaul.md` §3. */
    energyMax: z.number().positive().optional(),
    /** Energy restored per tick (60 Hz). Authored per-kind to hit the
     *  continuous-fire-duration targets in plan §3.3 (beams 5-10 s, bolts
     *  10-20 s on a full pool; regen extends real-world sustain). */
    energyRegenRate: z.number().positive().optional(),

    // -- AI tuning (for drones spawning AS this kind) -----------------------
    ai: z
      .object({
        /** Per-tick forward impulse the drone applies via `applyImpulse`. */
        thrust: z.number().positive(),
      })
      .strict(),
    /** Tactical role an NPC flying this kind plays (AI overhaul slice 3). Keys
     *  `roleProfile(role)` in `src/core/ai/tactics/roleProfiles.ts` (sensor
     *  range, range band, aggression, manoeuvre + morale weights). Data only;
     *  not on any wire. */
    aiRole: AiRoleSchema,

    shape: ShipShapeSchema,

    // -- Multi-mount/turret catalogue (Phase 1, 2026-05-11) -----------------
    /** Physical weapon mounts (hardpoints) on the ship. Optional in the
     *  schema for backward compat with any external snapshot that pre-dates
     *  the multi-mount refactor, but every kind shipped in
     *  `SHIP_KINDS` carries this field — the legacy fighter/scout/heavy
     *  define a single `'forward'` mount at the origin with zero arc and
     *  zero rotation speed (behaviour-equivalent to pre-refactor combat). */
    mounts: z.array(WeaponMountSchema).optional(),
    /** Logical groupings of mounts the pilot selects between. Every mount
     *  must belong to exactly one slot. Legacy ships have a single
     *  `'primary'` slot containing their single forward mount. */
    slots: z.array(WeaponSlotSchema).optional(),
    /** Dynamic weapon mounts (Phase 4 WS-B3, plan: effervescent-umbrella).
     *  LATENT hardpoints — candidate mount positions + arcs that are
     *  INACTIVE by default. A ship-level upgrade `activate_mount` activates
     *  one (the player picks the weapon for it), persisted per ship instance
     *  in the roster `mounts` JSON. The `weaponId` on a latent mount is the
     *  catalogue DEFAULT for that hardpoint; the player's chosen weapon
     *  overrides it on activation. The full per-instance mount list is
     *  `[...mounts, ...activated latentMounts]` — base mounts keep their
     *  catalogue indices, activated latent mounts append, so `mountAngles[]`
     *  (already variable-length on the wire) carries the extra slots without
     *  a wire bump. Geometry for an activated slot is looked up CLIENT-SIDE
     *  by `(shipKind, slotId)` from this list — never on the wire (same trick
     *  as scrap colliders). Append-only field addition (invariant #11): the
     *  `SHIP_KINDS_LIST` indices are unchanged; the record SHAPE changed, so
     *  `SHIP_KIND_CATALOGUE_VERSION` is bumped in the same PR. Each latent id
     *  must be unique within the kind AND distinct from every base mount id
     *  (enforced by `ShipKindSchema`'s refinement) so the per-instance index
     *  space never collides. */
    latentMounts: z.array(WeaponMountSchema).optional(),
  })
  .strict()
  .superRefine((kind, ctx) => {
    // Mount + slot structural integrity. Optional-but-correlated: either
    // both fields present or both absent.
    const mounts = kind.mounts;
    const slots = kind.slots;
    if ((mounts === undefined) !== (slots === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [mounts === undefined ? 'mounts' : 'slots'],
        message: 'mounts and slots must both be present or both absent',
      });
      return;
    }
    if (mounts === undefined || slots === undefined) return;

    // Mount ids are unique within the ship-kind.
    const mountIds = new Set<string>();
    for (const m of mounts) {
      if (mountIds.has(m.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['mounts'],
          message: `duplicate mount id: '${m.id}'`,
        });
        return;
      }
      mountIds.add(m.id);
    }

    // Slot ids are unique within the ship-kind.
    const slotIds = new Set<string>();
    for (const s of slots) {
      if (slotIds.has(s.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['slots'],
          message: `duplicate slot id: '${s.id}'`,
        });
        return;
      }
      slotIds.add(s.id);
    }

    // Every slot.mountIds entry references a known mount; every mount
    // belongs to exactly one slot.
    const mountSlotOwner = new Map<string, string>();
    for (const s of slots) {
      for (const mid of s.mountIds) {
        if (!mountIds.has(mid)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['slots'],
            message: `slot '${s.id}' references unknown mount '${mid}'`,
          });
          return;
        }
        const prior = mountSlotOwner.get(mid);
        if (prior !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['slots'],
            message: `mount '${mid}' belongs to both '${prior}' and '${s.id}'`,
          });
          return;
        }
        mountSlotOwner.set(mid, s.id);
      }
    }
    for (const m of mounts) {
      if (!mountSlotOwner.has(m.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['slots'],
          message: `mount '${m.id}' is not assigned to any slot`,
        });
        return;
      }
    }

    // Latent mount ids (Phase 4 WS-B3) — unique within the kind AND distinct
    // from every base mount id, so the per-instance index space
    // `[...mounts, ...activated latentMounts]` never collides.
    const latent = kind.latentMounts;
    if (latent !== undefined) {
      const latentIds = new Set<string>();
      for (const lm of latent) {
        if (mountIds.has(lm.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['latentMounts'],
            message: `latent mount id '${lm.id}' collides with a base mount id`,
          });
          return;
        }
        if (latentIds.has(lm.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['latentMounts'],
            message: `duplicate latent mount id: '${lm.id}'`,
          });
          return;
        }
        latentIds.add(lm.id);
      }
    }
  });
export type ShipKind = z.infer<typeof ShipKindSchema>;
export type ShipKindId = ShipKind['id'];

// ---------------------------------------------------------------------------
// Legacy single-mount/single-slot template — used by fighter / scout / heavy
// (the pre-multi-mount kinds). The catalogue-version refactor (Phase 1)
// pushed every kind to declare mounts explicitly; these constants are the
// shared "single forward gun" baseline.
// ---------------------------------------------------------------------------

/** Legacy single-mount/single-slot template — behaviour-equivalent to the
 *  pre-multi-mount-refactor combat (one fixed forward weapon firing from the
 *  ship centre). Fighter, scout, and heavy all use this shape; new
 *  multi-mount kinds (Phase 3) supply their own.
 *
 *  Each ship-kind clones this so the consumer reads a per-kind catalogue
 *  entry rather than a shared singleton — `World.spawnShip`, `MountAngleRing`,
 *  etc. allocate per-ship state by mount index, so sharing the array literal
 *  is fine, but cloning keeps the option open. */
export const LEGACY_FORWARD_MOUNT: WeaponMount = Object.freeze({
  id: 'forward',
  localX: 0,
  localY: 0,
  baseAngle: 0,
  arcMin: 0,
  arcMax: 0,
  rotationSpeed: 0,
  weaponId: 'hitscan',
}) as WeaponMount;

/** Half-arc of a nose turret (owner 2026-11-14, "make them real turrets",
 *  then "don't retune anything except giving them a small arc"): ±20°, one
 *  value for every kind. 20° (0.349 rad) is just wider than the ±0.3 rad a
 *  fixed gun counted as covering for locks (`FIXED_GUN_HALF_ARC`,
 *  `LockSubsystem` `FIXED_BEAR`), so no target a fixed gun could lock falls
 *  outside the turret's arc. */
export const NOSE_TURRET_HALF_ARC = Math.PI / 9;

/** Slew rates reused from the existing turret kinds (no new tuning): a
 *  fighter-sized hull (radius ≤ 15) slews like the interceptor's wing
 *  turrets and the fighter's latent wings (4 rad/s); a heavier hull like
 *  the gunship's turrets (3 rad/s). */
export const NOSE_TURRET_SLEW_LIGHT = 4;
export const NOSE_TURRET_SLEW_HEAVY = 3;

/** A nose turret: the legacy forward mount (same spot, same chin-gun art and
 *  muzzle) that trains ±`NOSE_TURRET_HALF_ARC` at `rotationSpeed`. Used by
 *  fighter, scout, heavy, robot-square, robot-circle, robot-hexagon — for
 *  every pilot of the kind, players included. */
export function noseTurretMount(weaponId: WeaponMount['weaponId'], rotationSpeed: number): WeaponMount {
  return {
    ...LEGACY_FORWARD_MOUNT,
    weaponId,
    arcMin: -NOSE_TURRET_HALF_ARC,
    arcMax: NOSE_TURRET_HALF_ARC,
    rotationSpeed,
  };
}

export const LEGACY_PRIMARY_SLOT: WeaponSlot = Object.freeze({
  id: 'primary',
  displayName: 'Primary',
  mountIds: Object.freeze(['forward']) as unknown as ReadonlyArray<string>,
}) as WeaponSlot;
