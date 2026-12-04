/**
 * The base growth generator (plan soft-leaping-truffle v3, phase D1). Pure.
 *
 * Turns a `BaseProfile` into real catalogue structures the way a builder would:
 *  1. **Plan** what to build from the base's ROLE and WEALTH: the role's chain
 *     (mining → Miners / Gas Collectors; refinery → Smelters, Refineries …),
 *     storage, a Freight Dock, turrets, and at most one huge kind where the
 *     tier allows. Each purchase costs its catalogue `constructionCost` (plus,
 *     for packed kinds, the pack bill's value), until the wealth runs out or
 *     the tier's structure budget is reached.
 *  2. **Lay out** on the hex deck (`growDeck.ts`): the Capital anchors the
 *     origin plate, each further plate's Connector anchors it, buildings take
 *     deck slots on the plates.
 *  3. **Power** it: Solars until consumption (fence included) is covered, and
 *     batteries for a reserve.
 *  4. **Fence** it (most bases): seam pylons and road gates ring the plates
 *     (`growDeckFence.ts`), guns on bastion plates outside the ring.
 *
 * Every placement passes the real `placementRejection` and every edge the real
 * `canConnect`, checked AS the base is built (a slot that fails is skipped), so
 * the result is buildable by construction; `growBase.test.ts` re-checks it.
 */
import { COASTAL_DEFENCE_KINDS, getStructureKind, isFreightDockKind, type StructureKindId } from '../../shared-types/structureKinds.js';
import { RECIPES, packRecipeFor } from '../../shared-types/recipes.js';
import { BASE_PRICES } from '../../shared-types/economy.js';
import { expectedDraw, summariseGrown, type GrownBase } from './grownSummary.js';
import { deckFencePieces, deckHexesPerPlate, layDeckBase, type GrowBaseOptions } from './growDeck.js';
import { powerShareCost } from './powerShareCost.js';
import { linkEnds } from './transitNetwork.js';
import { roleUnits, type Want } from './roleUnits.js';
import { seededRandom, type BaseProfile, type BaseTier } from './baseProfile.js';
import { isRaiderBand } from '../../shared-types/factions.js';
import type { SectorFeature } from '../galaxy/galaxy.js';
import type { GoodId } from '../../shared-types/goods.js';

export type { GrownPlacement } from './growBuilder.js';
export { EXPECTED_ACTIVE, expectedDraw, type GrownBase } from './grownSummary.js';
export type { GrowBaseOptions } from './growDeck.js';

/** Bump on ANY change to the generator's output (NPC bases regenerate from the
 *  seed, so a change moves every base).
 *  9→10 (plan coastal-defences): bases buy a tiered mix of gun batteries
 *  (AA, 5" mounts, coastal guns, region-heart super-guns) from their own
 *  random stream; casemates face outward.
 *  10→11 (structure-restyle 2c++): the freight dock grew to 1000×400, so
 *  every base with a dock lays out wider.
 *  11→12 (structure-restyle): a dock's landing pad (`keepClear`) is kept
 *  clear of other structures, and a dock faces its pad away from its row.
 *  12→13 (structure-restyle main sync): merged main's territory lock into
 *  the stream's generator, so bases saved under the stream's 12 regrow.
 *  13→14 (structure-restyle 3i): the Capital has a crane bay pad on its +y
 *  side; a spine relay that would land on a pad moves just past it.
 *  14→15 (structure-restyle 0d slice 4): link reach is socket to socket, so
 *  the fence sits 50 u closer (`FENCE_MARGIN`) to keep the row-end taps in
 *  reach of the gate posts and pylons.
 *  15→16 (structure-restyle 0d slice 5): a placement may not sit on an
 *  existing link's curved socket-to-socket cable (was the straight centre line).
 *  16→17 (structure-restyle stud audit): sockets sit on the house-look
 *  outline (style c), so cable ends and socket-to-socket reach moved.
 *  17→18: each leaf stands `linkGap` off its connector (`MIN_CABLE_LENGTH`);
 *  a spine relay pushed onto its row line is dropped.
 *  18→19: restyle sizes (Solar 700×300, Reactor/Bank 600×600); power per unit of draw; row gaps fit the leaves facing in.
 *  19→20: landing pads solid to cables, no socket on their side: the spine detours round the Capital's pad up column 1; an unlinkable connector is taken back.
 *  20→21 (restyle F2): wider gate (416), airlock (392) and pylons (120×120); fence pylons 660 apart, each half-side spaced to the gate end (no pylon on a gate).
 *  21→22: one cable per connector socket (max 6): leaf gaps fit the face turned at the leaf; a bastion steps off a fence post on its line.
 *  22→23: cables a body width apart (fan-outs too), min cable 67 u box edge to edge; relays a cable length clear.
 *  23→24 (base platforms 23): growth option `deck` lays the base on plates (`growDeck.ts`); without it the output is unchanged.
 *  24→25 (base platforms 24): a deck plate holds buildings on at most `DECK_HEXES_PER_PLATE` (3) outer hexes, every other hex first (mostly empty deck); rows unchanged.
 *  25→26 (base platforms 25): growth option `dense` (a base in an asteroid-field clearing) fills all 6 outer hexes (`DECK_HEXES_PER_PLATE_DENSE`); sparse decks and rows unchanged.
 *  26→27 (base platforms 26): a fenced deck base rings its plates with seam pylons + road gates (`growDeckFence.ts`), guns on bastion plates outside; unfenced decks and rows unchanged.
 *  27→28 (base platforms 32): a fenced deck base joins its gate roads into one road network inside the ring (`growDeckRoads.ts`).
 *  28→29 (base platforms 34): roads take no cable (no anchor link); placements unchanged.
 *  29→30 (base platforms 36): every gate road joins the one road network (re-layouts lay the reserved roads' plates, keep gate hexes, up to 2 more inside plates; re-plan at lay time; an unjoinable gate is not laid).
 *  30→31 (structure-shapes S9): the Capital has no crane bay pad (hover drop), so the spine runs straight up from it (no column-1 detour); leaves try a connector's -y side first.
 *  31→32 (structure-shapes S4): rows space and sort leaves by their real footprint box (`structureHalfExtents`), not the catalogue box; a live B kind (the Miner) no longer overlaps its connector in every slot.
 *  32→33 (structure shapes Capital): the Capital ring fortress is live and anchors the origin plate itself (no Connector under it, `isPlateAnchorKind`); it fills that plate; a fenced deck lays inside plates until it has 2 gates (`growDeckFence.ts`).
 *  33→34 (deck only 10): the row layout is gone; every base grows on the deck (no `deck` option), so a call without options now gives the deck base.
 *  34→35 (deck only 10b): a gun that fires through an arc tries the hex turn facing away from the Capital first (it faced in at rotation 0); a fence seam whose wall line a placed box or pad crosses widens the deck as a blocked corner does.
 *  35→36 (structure shapes A-solar): the Solar takes its option-B parts (1000×880 spine, arms and glass wings), so every base with a Solar lays out differently.
 *  36→37 (structure shapes A-shipyard): the Shipyard's corner wedges are pulled in to the yard and its sockets sit on its parts' outer hull, so every deck base with a Shipyard lays out differently.
 *  37→38 (structure shapes A-power): the reactor, battery bank, battery and connector take their option-B footprints.
 *  38→39 (structure shapes A-heavy): the miner and reclaimer shrink to 0.89 (deck margin); the assembly plant and deep core rig grow wider.
 *  39→40 (structure shapes S6): the turrets + defence kinds take their option-B footprints, so every base with a gun lays out differently.
 *  40→41 (structure shapes A-freight): the freight dock takes its option-B parts (island, tubs, crane bases), so every base with a dock lays out differently.
 *  41→42 (structure shapes A-teleporter): the teleporter's and transit pad's walls end at their corner towers (their parts change, their footprint box does not), so bases with one re-grow.
 *  42→43 (structure shapes S7b): the Large Teleporter becomes the plate chamber (2120×2120 → 3347×3638), so bases with one re-grow.
 *  43→44 (structure shapes S3): the storage + light production kinds take their option-B footprints (first keyed 35, then 39, re-keyed onto p10).
 *  44→45 (teleporter roles R4): a transit link's pad is a Large Teleporter laying its own plate at the deck's edge (was a small pad in a hex slot), so every base ending a link re-grows.
 *  45→46 (F3 S3): a military base adds its garrison Shipyard LAST (on a bastion when fenced), outside the wealth budget and the power balance, so nothing laid before it moves; a saved pre-S3 base gains it in place (`adoptGarrisonYards`).
 *  46→47 (F6 R3): a raider band's hideout also adds its raid Shipyard, laid after the garrison yard (outside the wealth budget and the power balance), so nothing laid before it moves; a saved pre-R3 hideout gains it in place (`adoptBaseYards`). */
export const BASE_GROWTH_VERSION = 47;

/** F3 S3 — a military base's garrison Shipyard: it builds its patrol's
 *  interceptors in Pack mode from the base's minerals. Not bought from the
 *  wealth budget (every garrison has one) and left out of the power balance:
 *  it draws full power only while it builds, from the grid's surplus and
 *  batteries. */
export const GARRISON_YARD: Want = { kind: 'shipyard', recipe: 'build_interceptor' };

/** F6 R3 — a raider band's hideout also keeps a raid Shipyard: it packs the
 *  gunships its raid parties fly (armed, and they carry loot), from goods the
 *  hideout buys in by convoy. Like the garrison yard, outside the wealth
 *  budget and the power balance. */
export const RAID_YARD: Want = { kind: 'shipyard', recipe: 'build_gunship' };

/** Is `p` a hideout's raid Shipyard? */
export function isRaidYard(p: { kind: string; recipe?: string }): boolean {
  return p.kind === RAID_YARD.kind && p.recipe === RAID_YARD.recipe;
}

/** A base's own Shipyard (garrison or raid): laid last, packs its hulls, left out of the power balance. */
export function isBaseYard(p: { kind: string; recipe?: string }): boolean {
  return isGarrisonYard(p) || isRaidYard(p);
}

/** Is `p` the garrison Shipyard? */
export function isGarrisonYard(p: { kind: string; recipe?: string }): boolean {
  return p.kind === GARRISON_YARD.kind && p.recipe === GARRISON_YARD.recipe;
}

/**
 * Most structures a base of each tier may have (fence included). Measured
 * 2026-11-01 with Reactors powering the fence (a Shield Pylon draws 20, a
 * Reactor makes 240): fenced outpost ~43, settlement ~60, stronghold ~116,
 * citadel ~123. Before the Reactor a fenced outpost needed ~78.
 */
export const TIER_MAX_STRUCTURES: Readonly<Record<BaseTier, number>> = Object.freeze({
  outpost: 50,
  settlement: 80,
  stronghold: 160,
  citadel: 260,
});


/** What a structure costs a generated base (minerals-equivalent). */
export function generatedCost(kind: StructureKindId): number {
  const base = getStructureKind(kind).constructionCost;
  const pack = packRecipeFor(kind);
  if (pack === null) return base;
  let v = 0;
  for (const [g, n] of Object.entries(RECIPES[pack].inputs)) v += BASE_PRICES[g as GoodId] * (n ?? 0);
  return base + v;
}

const HUGE: ReadonlySet<StructureKindId> = new Set(['deep_core_rig', 'ore_processing_complex', 'assembly_plant']);

/** Weapons that fire SHOTS. A fence blocks every shot, its owner's own
 *  included (user ruling 2026-11-02), so a fenced base puts these OUTSIDE its
 *  fence, on bastion plates (`growDeckFence.ts`). */
export const TURRET_KINDS: ReadonlySet<StructureKindId> = new Set<StructureKindId>([
  'turret', 'laser_bolt_turret', 'missile_turret', 'autocannon_turret', ...COASTAL_DEFENCE_KINDS,
]);

/** Random stream for the defence mix, apart from the role/level stream so
 *  picking guns never shifts what else a base builds. */
const DEFENCE_STREAM = 0x3c6ef372;

/**
 * Coastal defences — the guns a base buys for its tier (plan coastal-defences),
 * in buy order: the cheap screen first, the big guns last (wealth runs out on
 * the biggest). Light energy turrets keep the old role; the quad AA screens
 * fighters, the 5" mounts take gunships, the coastal guns take capitals.
 */
function defenceMix(profile: BaseProfile, drnd: () => number): StructureKindId[] {
  const energy = (): StructureKindId => (drnd() < 0.5 ? 'turret' : 'laser_bolt_turret');
  const out: StructureKindId[] = [...(profile.superGuns ?? [])];
  switch (profile.tier) {
    case 'outpost':
      out.push(energy());
      if (drnd() < 0.5) out.push('aa_quad_40mm');
      break;
    case 'settlement':
      out.push(energy(), 'aa_quad_40mm', 'dp_mount_5in');
      if (drnd() < 0.5) out.push('dp_mount_5in');
      break;
    case 'stronghold':
      out.push(energy(), energy(), 'aa_quad_40mm', 'dp_mount_5in', 'dp_mount_5in');
      out.push(drnd() < 0.65 ? 'coastal_casemate_8in' : 'coastal_turret_11in');
      break;
    case 'citadel':
      out.push(energy(), energy(), 'aa_quad_40mm', 'aa_quad_40mm', 'dp_mount_5in', 'dp_mount_5in');
      out.push(drnd() < 0.5 ? 'coastal_casemate_8in' : 'coastal_turret_11in', 'coastal_barbette_16in');
      if (drnd() < 0.5) out.push('coastal_lindemann');
      break;
  }
  return out;
}

/** The build list: what the base buys, within its wealth and tier budget. */
function planBuild(profile: BaseProfile, features: readonly SectorFeature[], rnd: () => number, drnd: () => number): { wants: Want[]; spent: number } {
  const wants: Want[] = [];
  let budget = profile.wealth;
  let spent = 0;
  const cap = Math.floor(TIER_MAX_STRUCTURES[profile.tier] * 0.6); // leave room for connectors, power, fence
  const unitCap = { outpost: 2, settlement: 5, stronghold: 10, citadel: 16 }[profile.tier];
  const storageCap = { outpost: 2, settlement: 4, stronghold: 8, citadel: 14 }[profile.tier] * (profile.role === 'trade' ? 2 : 1);
  const counts = new Map<StructureKindId, number>();
  const buy = (w: Want): boolean => {
    const n = counts.get(w.kind) ?? 0;
    const storage = w.kind === 'cargo_bay' || isFreightDockKind(w.kind);
    if (n >= (storage ? storageCap : unitCap)) return false;
    // A purchase includes its share of the Solars that power it (per unit of draw).
    const c = generatedCost(w.kind) + powerShareCost(expectedDraw(w.kind));
    if (c > budget || wants.length >= cap) return false;
    counts.set(w.kind, n + 1);
    budget -= c;
    spent += c;
    wants.push(w);
    return true;
  };
  // Every trading base has a dock and some storage; defence scales with tier.
  // (A military base trades nothing: its cargo bay holds munitions and fuel.)
  if (profile.role !== 'military') buy({ kind: 'freight_dock' });
  buy({ kind: 'cargo_bay' });
  // Coastal defences: a tiered mix of gun batteries (super-guns first).
  for (const kind of defenceMix(profile, drnd)) buy({ kind });
  // Big bases mine their approaches.
  const mineLayers = { outpost: 0, settlement: 0, stronghold: 1, citadel: 2 }[profile.tier] + (profile.role === 'military' ? 1 : 0);
  for (let t = 0; t < mineLayers; t++) buy({ kind: 'mine_layer' });
  // The role's chain, repeated (huge kinds once) while wealth lasts.
  const units = roleUnits(profile, features, rnd);
  let hugeBought = false;
  for (let round = 0; round < 200; round++) {
    let any = false;
    for (const u of units) {
      if (HUGE.has(u.kind)) {
        if (hugeBought) continue;
        if (buy(u)) { hugeBought = true; any = true; }
        continue;
      }
      if (buy(u)) any = true;
    }
    // Trade hubs and every 3rd round: more storage.
    if (profile.role === 'trade' || round % 3 === 2) {
      if (buy({ kind: profile.role === 'trade' && round % 4 === 3 ? 'freight_dock' : 'cargo_bay' })) any = true;
    }
    if (!any) break;
  }
  return { wants, spent };
}

/**
 * Grow a base. `features` are the sector's (refinery recipes, gas). Pure and
 * deterministic per (profile, seed).
 */
export function growBase(profile: BaseProfile, seed: number, features: readonly SectorFeature[] = [], opts: GrowBaseOptions = {}): GrownBase {
  // Lay out, measure the real draw (the fence size depends on the layout),
  // then lay out again with enough Solars. Converges in a few passes.
  // A base that comes out over its tier's budget spends less and regrows.
  let p = profile;
  // Outer hexes per plate (dense field bases use all 6).
  const deck = deckHexesPerPlate(opts);
  let out = balanced(p, seed, features, deck);
  // A deck fence is left out of the count (slice 26, `deckFencePieces`).
  const counted = (b: GrownBase): number => b.placements.length - deckFencePieces(b.placements);
  for (let pass = 0; pass < 8 && counted(out) > TIER_MAX_STRUCTURES[profile.tier]; pass++) {
    p = { ...p, wealth: Math.floor(p.wealth * 0.85) };
    out = balanced(p, seed, features, deck);
  }
  return out;
}

function balanced(profile: BaseProfile, seed: number, features: readonly SectorFeature[], deck: number): GrownBase {
  let extra = 0;
  let out = growOnce(profile, seed, features, extra, deck);
  for (let pass = 0; pass < 6 && out.netPower < 0; pass++) {
    extra += Math.ceil(-out.netPower / getStructureKind('solar').powerOutput) + 1;
    out = growOnce(profile, seed, features, extra, deck);
  }
  return out;
}

/** The pad kind that ends transit link `id` (teleporter roles R4, the reach
 *  rule): large across sectors, small when both ends share one sector. */
export function linkPadKind(id: string): 'teleporter' | 'teleporter_large' {
  const ends = linkEnds(id);
  return ends !== null && ends[0].sector === ends[1].sector ? 'teleporter' : 'teleporter_large';
}

function growOnce(profile: BaseProfile, seed: number, features: readonly SectorFeature[], extraSolars: number, deck: number): GrownBase {
  const rnd = seededRandom(seed ^ 0x5bd1e995);
  const { wants, spent } = planBuild(profile, features, rnd, seededRandom(seed ^ DEFENCE_STREAM));
  // v4 H — one teleporter per transit link this base ends (outside the budget:
  // the network needs both ends). Teleporter roles R4: a link that crosses
  // sectors is a Large Teleporter on a plate of its own (`layAnchorPlate`);
  // one whose ends share a sector (the hub showcase room) is a small pad.
  for (const id of profile.links ?? []) wants.push({ kind: linkPadKind(id), link: id });
  // Sector control — a heart garrison's Territory Lock (outside the budget too).
  if (profile.territoryLock === true) wants.push({ kind: 'territory_lock' });
  const huge = wants.filter((w) => HUGE.has(w.kind));
  // A fenced base's turrets go on bastions outside the fence (placed after it).
  const posts = profile.fenced ? wants.filter((w) => TURRET_KINDS.has(w.kind)) : [];
  const normal = wants.filter((w) => !HUGE.has(w.kind) && !(profile.fenced && TURRET_KINDS.has(w.kind)));
  // Power: role consumption + an estimate for the fence; Solars to cover it,
  // a battery per ~4 consumers for a reserve.
  let consumption = 0;
  for (const w of wants) consumption += expectedDraw(w.kind);
  // The fence's draw is measured after layout (see growBase); start with none.
  const fenceDraw = 0;
  const capOut = getStructureKind('capital').powerOutput;
  const solar = getStructureKind('solar').powerOutput;
  // Power the deficit with Reactors (fuel-burning, ~8 Solars each) and the
  // remainder with Solars. A bigger base banks its reserve in a Battery Bank.
  const reactorOut = getStructureKind('reactor').powerOutput;
  const deficit = Math.max(0, consumption + fenceDraw - capOut) + extraSolars * solar;
  const reactors = Math.floor(deficit / reactorOut);
  const solars = Math.max(0, Math.ceil((deficit - reactors * reactorOut) / solar));
  for (let r = 0; r < reactors; r++) normal.push({ kind: 'reactor' });
  for (let s = 0; s < solars; s++) normal.push({ kind: 'solar' });
  // Batteries are a real strategy (user): a fence under fire drains the grid's
  // surplus and then its batteries, so fenced bases bank extra reserve.
  const batteries = Math.max(1, Math.round(wants.length / 6)) + (profile.fenced ? 2 : 0);
  if (batteries >= 5) normal.push({ kind: 'battery_bank' });
  else for (let b = 0; b < batteries; b++) normal.push({ kind: 'battery' });
  // Base platforms: the base stands on plates; a fenced one rings its deck and puts its guns outside.
  const last = profile.role === 'military' ? (isRaiderBand(profile.ownerFaction) ? [GARRISON_YARD, RAID_YARD] : [GARRISON_YARD]) : [];
  const d = layDeckBase([...normal, ...huge], deck, profile.fenced ? posts : null, { last });
  // The base's own yards are left out of the power balance (see GARRISON_YARD).
  return summariseGrown(d.B, profile, rnd, spent, d.fencePylons, d.fenceGates, isBaseYard);
}
