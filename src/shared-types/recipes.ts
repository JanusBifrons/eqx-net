/**
 * Production recipes (plan soft-leaping-truffle v3, phase P1) — the data
 * behind the production chain. Pure; the processor pass that runs them lands
 * in P2 (`StructureGridSubsystem`).
 *
 * The chain: raw goods (stage 0) are dug or scavenged, refined (1), made into
 * components (2), then assembled into end products (3). Robot Cores are an
 * exotic loot-only input. See docs/architecture/production-chains.md.
 *
 * **Append-only.** `RECIPE_IDS` order is the `recipe` byte on a structure's
 * room-state row, so a recipe is appended, never reordered or removed (the same
 * contract as invariant #11).
 *
 * **Balance is locked by `recipes.test.ts`, not by this file:** every recipe
 * returns 1.2–1.6× the value of its inputs at `BASE_PRICES`, and value per unit
 * of weight rises by stage.
 */
import type { GoodId } from './goods.js';
import { getStructureKind, type StructureKindId } from './structureKinds.js';
import { BASE_PRICES } from './economy.js';
import { getShipKind, type ShipKindId } from './shipKinds.js';
import { ROCK_CHUNK_PRODUCT } from './items.js';

export const RECIPE_IDS = [
  'smelt_alloy',
  'reclaim_salvage',
  'refine_ice_fuel',
  'refine_gas',
  'make_silicon',
  'grow_provisions',
  'fab_components',
  'fab_electronics',
  'make_munitions',
  'assemble_machinery',
  'assemble_consumer_goods',
  'opc_alloy',
  'opc_silicon',
  // Packed structures (P2b): one per non-starter structure kind.
  'pack_laser_bolt_turret',
  'pack_missile_turret',
  'pack_shield_airlock',
  'pack_gas_collector',
  'pack_reclaimer',
  'pack_smelter',
  'pack_refinery',
  'pack_silicon_works',
  'pack_hydroponics',
  'pack_fabricator',
  'pack_munitions_works',
  'pack_freight_dock',
  'pack_deep_core_rig',
  'pack_ore_processing_complex',
  'pack_assembly_plant',
  // Living World W3 kind (appended after assembly_plant).
  'pack_research_lab',
  'pack_autocannon_turret',
  'pack_reactor',
  'pack_battery_bank',
  'pack_storage_vault',
  // Economy v2 W5b (Living World) — the Shipyard + the ships it builds.
  'pack_shipyard',
  'build_interceptor',
  'build_gunship',
  'build_heavy',
  'build_missile_frigate',
  // D3 — habitation: upkeep (consumes goods, pays taxes) and its packed modules.
  'habitat_upkeep',
  'tower_upkeep',
  'pack_habitat_module',
  'pack_tower_module',
  'pack_mine_layer',
  // v4 T1 — teleporters.
  'pack_teleporter',
  'pack_teleporter_large',
  // Coastal defences — the static gun catalogue.
  'pack_aa_quad_40mm',
  'pack_dp_mount_5in',
  'pack_coastal_casemate_8in',
  'pack_coastal_turret_11in',
  'pack_coastal_barbette_16in',
  'pack_coastal_lindemann',
  'pack_siege_gun_80cm',
  // Salvage stream — the mining barge (an owned ship: the Shipyard builds it).
  'build_barge',
  // Cargo pods stream (owner 2026-11-17) — a refinery breaks a rock chunk into its ore.
  'refine_rock_chunk',
  // Playable base loop (2026-11-20) — the mining skiff (an owned ship: the Shipyard builds it).
  'build_mining_skiff',
  // Freight dock D6 — the large Freight Terminal (six small docks' bill and more).
  'pack_freight_terminal',
  // Missiles, torpedoes + PD (plan ordnance 3c) — the torpedo bomber.
  'build_torpedo_bomber',
] as const;
export type RecipeId = (typeof RECIPE_IDS)[number];

/** Structure kinds that run recipes (catalogue kinds since P2a; locked by
 *  recipes.test.ts). */
export const PROCESSOR_KIND_IDS = [
  'reclaimer',
  'smelter',
  'refinery',
  'silicon_works',
  'hydroponics',
  'fabricator',
  'munitions_works',
  'assembly_plant',
  'ore_processing_complex',
  'shipyard',
  // D3 — habitation modules "run" their residents' upkeep.
  'habitat_module',
  'tower_module',
] as const satisfies readonly StructureKindId[];
export type ProcessorKindId = (typeof PROCESSOR_KIND_IDS)[number];

/** What a recipe makes: goods, or (once Living World's W2 lands) a PACKED
 *  structure that is placed later at no cost but time. */
export type RecipeOutput =
  | { readonly good: GoodId; readonly n: number }
  | { readonly packed: StructureKindId }
  /** A packed HULL (Living World W5: the Shipyard builds ships that are
   *  unpacked into the roster). Lands in storage as `hull:<kind>`. */
  | { readonly hull: ShipKindId }
  /** D3 — taxes: credits paid into the OWNER's wallet when the cycle ends
   *  (an NPC base has no wallet, so its habitat station just consumes). Never stored in
   *  a hold. */
  | { readonly credits: number };

export interface RecipeDef {
  readonly id: RecipeId;
  readonly displayName: string;
  /** Goods consumed per cycle. */
  readonly inputs: Readonly<Partial<Record<GoodId, number>>>;
  /** What one cycle makes. */
  readonly outputs: readonly RecipeOutput[];
  /** Grid pulses (1 Hz) per cycle at blueprint efficiency 100 %. */
  readonly cyclePulses: number;
  /** Structure kinds that can run it. */
  readonly processors: readonly ProcessorKindId[];
  /** A blueprint must be loaded in the processor to run it (Living World owns
   *  the blueprint model; \`applyBlueprint\` scales inputs, outputs and time).
   *  Extraction and simple refining are free; components and up need one. */
  readonly blueprintRequired: boolean;
  /** A one-of-a-kind packed item this recipe breaks down (a rock chunk,
   *  `ROCK_CHUNK_PRODUCT`) instead of goods: a run takes ONE such item from
   *  the network and its outputs are the item's own hidden `ore`, paid out
   *  `CHUNK_REFINE_BATCH` units per cycle until it is empty. `inputs` and
   *  `outputs` stay empty. */
  readonly chunkInput?: string;
}

/** Ore units one cycle of a chunk recipe pays out (a big chunk takes many
 *  cycles; each batch is all-or-nothing like any output). */
export const CHUNK_REFINE_BATCH = 5_000;

function r(def: RecipeDef): RecipeDef {
  return def;
}

function packName(kind: StructureKindId): string {
  return `Pack ${getStructureKind(kind).displayName}`;
}

function buildName(kind: ShipKindId): string {
  return `Build ${getShipKind(kind).displayName}`;
}

export const RECIPES: Readonly<Record<RecipeId, RecipeDef>> = Object.freeze({
  smelt_alloy: r({
    id: 'smelt_alloy', displayName: 'Smelt alloy',
    inputs: { minerals: 10 }, outputs: [{ good: 'alloy', n: 1 }],
    cyclePulses: 6, processors: ['smelter'], blueprintRequired: false,
  }),
  reclaim_salvage: r({
    id: 'reclaim_salvage', displayName: 'Reclaim salvage',
    inputs: { salvage: 5 }, outputs: [{ good: 'minerals', n: 6 }, { good: 'alloy', n: 1 }],
    cyclePulses: 4, processors: ['reclaimer'], blueprintRequired: false,
  }),
  refine_ice_fuel: r({
    id: 'refine_ice_fuel', displayName: 'Refine ice into fuel',
    inputs: { ice: 2 }, outputs: [{ good: 'fuel', n: 1 }],
    cyclePulses: 5, processors: ['refinery'], blueprintRequired: false,
  }),
  refine_gas: r({
    id: 'refine_gas', displayName: 'Crack gas',
    inputs: { gas: 4 }, outputs: [{ good: 'fuel', n: 1 }, { good: 'polymer', n: 1 }],
    cyclePulses: 6, processors: ['refinery'], blueprintRequired: false,
  }),
  make_silicon: r({
    id: 'make_silicon', displayName: 'Grow silicon',
    inputs: { crystal: 1, minerals: 2 }, outputs: [{ good: 'silicon', n: 1 }],
    cyclePulses: 8, processors: ['silicon_works'], blueprintRequired: false,
  }),
  grow_provisions: r({
    id: 'grow_provisions', displayName: 'Grow provisions',
    inputs: { ice: 2 }, outputs: [{ good: 'provisions', n: 1 }],
    cyclePulses: 6, processors: ['hydroponics'], blueprintRequired: false,
  }),
  fab_components: r({
    id: 'fab_components', displayName: 'Fabricate components',
    inputs: { alloy: 2, polymer: 1 }, outputs: [{ good: 'components', n: 1 }],
    cyclePulses: 10, processors: ['fabricator'], blueprintRequired: true,
  }),
  fab_electronics: r({
    id: 'fab_electronics', displayName: 'Fabricate electronics',
    inputs: { silicon: 2, alloy: 1 }, outputs: [{ good: 'electronics', n: 1 }],
    cyclePulses: 12, processors: ['fabricator'], blueprintRequired: true,
  }),
  make_munitions: r({
    id: 'make_munitions', displayName: 'Make munitions',
    inputs: { alloy: 1, fuel: 2 }, outputs: [{ good: 'munitions', n: 1 }],
    cyclePulses: 8, processors: ['munitions_works'], blueprintRequired: true,
  }),
  assemble_machinery: r({
    id: 'assemble_machinery', displayName: 'Assemble machinery',
    inputs: { components: 2, electronics: 1 }, outputs: [{ good: 'machinery', n: 1 }],
    cyclePulses: 20, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  assemble_consumer_goods: r({
    id: 'assemble_consumer_goods', displayName: 'Assemble consumer goods',
    inputs: { electronics: 1, polymer: 2 }, outputs: [{ good: 'consumer_goods', n: 1 }],
    cyclePulses: 16, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  // The Ore Processing Complex: the consolidated refinery. Better yields and a
  // faster cycle than the standard units it replaces.
  opc_alloy: r({
    id: 'opc_alloy', displayName: 'Smelt alloy (bulk)',
    inputs: { minerals: 8 }, outputs: [{ good: 'alloy', n: 1 }],
    cyclePulses: 4, processors: ['ore_processing_complex'], blueprintRequired: false,
  }),
  opc_silicon: r({
    id: 'opc_silicon', displayName: 'Grow silicon (bulk)',
    inputs: { crystal: 4, minerals: 6 }, outputs: [{ good: 'silicon', n: 4 }],
    cyclePulses: 16, processors: ['ore_processing_complex'], blueprintRequired: false,
  }),
  // ── Packed structures (P2b; user ruling: NPC factions make them, players
  // mostly buy them). The blueprint is the structure's own (`structure:<kind>`).
  pack_laser_bolt_turret: r({
    id: 'pack_laser_bolt_turret', displayName: packName('laser_bolt_turret'),
    inputs: { alloy: 6, components: 2 }, outputs: [{ packed: 'laser_bolt_turret' }],
    cyclePulses: 12, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_missile_turret: r({
    id: 'pack_missile_turret', displayName: packName('missile_turret'),
    inputs: { alloy: 8, components: 3, electronics: 2 }, outputs: [{ packed: 'missile_turret' }],
    cyclePulses: 16, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_shield_airlock: r({
    id: 'pack_shield_airlock', displayName: packName('shield_airlock'),
    inputs: { alloy: 14, components: 4, electronics: 2 }, outputs: [{ packed: 'shield_airlock' }],
    cyclePulses: 20, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_gas_collector: r({
    id: 'pack_gas_collector', displayName: packName('gas_collector'),
    inputs: { alloy: 8, components: 2 }, outputs: [{ packed: 'gas_collector' }],
    cyclePulses: 12, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_reclaimer: r({
    id: 'pack_reclaimer', displayName: packName('reclaimer'),
    inputs: { alloy: 6, components: 1 }, outputs: [{ packed: 'reclaimer' }],
    cyclePulses: 8, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_smelter: r({
    id: 'pack_smelter', displayName: packName('smelter'),
    inputs: { alloy: 8, components: 2 }, outputs: [{ packed: 'smelter' }],
    cyclePulses: 10, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_refinery: r({
    id: 'pack_refinery', displayName: packName('refinery'),
    inputs: { alloy: 10, components: 2, polymer: 4 }, outputs: [{ packed: 'refinery' }],
    cyclePulses: 12, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_silicon_works: r({
    id: 'pack_silicon_works', displayName: packName('silicon_works'),
    inputs: { alloy: 8, components: 3, electronics: 1 }, outputs: [{ packed: 'silicon_works' }],
    cyclePulses: 14, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_hydroponics: r({
    id: 'pack_hydroponics', displayName: packName('hydroponics'),
    inputs: { alloy: 6, polymer: 6, components: 1 }, outputs: [{ packed: 'hydroponics' }],
    cyclePulses: 10, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_fabricator: r({
    id: 'pack_fabricator', displayName: packName('fabricator'),
    inputs: { alloy: 12, components: 4, electronics: 2 }, outputs: [{ packed: 'fabricator' }],
    cyclePulses: 18, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_munitions_works: r({
    id: 'pack_munitions_works', displayName: packName('munitions_works'),
    inputs: { alloy: 12, components: 3, electronics: 1 }, outputs: [{ packed: 'munitions_works' }],
    cyclePulses: 16, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_freight_dock: r({
    id: 'pack_freight_dock', displayName: packName('freight_dock'),
    inputs: { alloy: 14, components: 3 }, outputs: [{ packed: 'freight_dock' }],
    cyclePulses: 14, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_deep_core_rig: r({
    id: 'pack_deep_core_rig', displayName: packName('deep_core_rig'),
    inputs: { alloy: 40, components: 12, machinery: 4, core: 2 }, outputs: [{ packed: 'deep_core_rig' }],
    cyclePulses: 60, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  pack_ore_processing_complex: r({
    id: 'pack_ore_processing_complex', displayName: packName('ore_processing_complex'),
    inputs: { alloy: 40, components: 14, machinery: 5, electronics: 4, core: 2 }, outputs: [{ packed: 'ore_processing_complex' }],
    cyclePulses: 60, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  pack_research_lab: r({
    id: 'pack_research_lab', displayName: packName('research_lab'),
    inputs: { alloy: 10, components: 3, electronics: 4 }, outputs: [{ packed: 'research_lab' }],
    cyclePulses: 20, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_autocannon_turret: r({
    id: 'pack_autocannon_turret', displayName: packName('autocannon_turret'),
    inputs: { alloy: 8, components: 2 }, outputs: [{ packed: 'autocannon_turret' }],
    cyclePulses: 12, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_reactor: r({
    id: 'pack_reactor', displayName: packName('reactor'),
    inputs: { alloy: 20, components: 6, electronics: 4, machinery: 1 }, outputs: [{ packed: 'reactor' }],
    cyclePulses: 40, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  pack_battery_bank: r({
    id: 'pack_battery_bank', displayName: packName('battery_bank'),
    inputs: { alloy: 20, components: 4, electronics: 6 }, outputs: [{ packed: 'battery_bank' }],
    cyclePulses: 30, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_storage_vault: r({
    id: 'pack_storage_vault', displayName: packName('storage_vault'),
    inputs: { alloy: 30, components: 4 }, outputs: [{ packed: 'storage_vault' }],
    cyclePulses: 24, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_assembly_plant: r({
    id: 'pack_assembly_plant', displayName: packName('assembly_plant'),
    inputs: { alloy: 50, components: 16, electronics: 8, machinery: 6, core: 3 }, outputs: [{ packed: 'assembly_plant' }],
    cyclePulses: 80, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  // Economy v2 W5b — the Shipyard, and the packed hulls it builds (each needs
  // that ship's blueprint). Bills scale with the hull.
  pack_shipyard: r({
    id: 'pack_shipyard', displayName: packName('shipyard'),
    inputs: { alloy: 50, components: 14, electronics: 6, machinery: 6, core: 3 }, outputs: [{ packed: 'shipyard' }],
    cyclePulses: 80, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  build_interceptor: r({
    id: 'build_interceptor', displayName: buildName('interceptor'),
    // PLAYTEST (owner 2026-11-20): minerals only, so a base with a refinery and a
    // shipyard can build it. Was alloy 12, components 4, electronics 3.
    inputs: { minerals: 400 }, outputs: [{ hull: 'interceptor' }],
    cyclePulses: 40, processors: ['shipyard'], blueprintRequired: true,
  }),
  build_gunship: r({
    id: 'build_gunship', displayName: buildName('gunship'),
    inputs: { alloy: 18, components: 6, electronics: 3, machinery: 1 }, outputs: [{ hull: 'gunship' }],
    cyclePulses: 50, processors: ['shipyard'], blueprintRequired: true,
  }),
  build_heavy: r({
    id: 'build_heavy', displayName: buildName('heavy'),
    inputs: { alloy: 24, components: 6, machinery: 2 }, outputs: [{ hull: 'heavy' }],
    cyclePulses: 55, processors: ['shipyard'], blueprintRequired: true,
  }),
  build_missile_frigate: r({
    id: 'build_missile_frigate', displayName: buildName('missile-frigate'),
    inputs: { alloy: 40, components: 10, electronics: 6, machinery: 4, core: 2 }, outputs: [{ hull: 'missile-frigate' }],
    cyclePulses: 80, processors: ['shipyard'], blueprintRequired: true,
  }),
  // ── D3 habitation: the chain's consumers. A cycle is about a minute of residents
  // living; without the goods the module is starved and pays nothing.
  habitat_upkeep: r({
    id: 'habitat_upkeep', displayName: 'Residents (taxes)',
    inputs: { provisions: 4, consumer_goods: 1 }, outputs: [{ credits: 300 }],
    cyclePulses: 60, processors: ['habitat_module'], blueprintRequired: false,
  }),
  tower_upkeep: r({
    id: 'tower_upkeep', displayName: 'Wealthy residents (taxes)',
    inputs: { provisions: 2, consumer_goods: 3 }, outputs: [{ credits: 800 }],
    cyclePulses: 90, processors: ['tower_module'], blueprintRequired: false,
  }),
  pack_habitat_module: r({
    id: 'pack_habitat_module', displayName: packName('habitat_module'),
    inputs: { alloy: 10, polymer: 6, components: 2 }, outputs: [{ packed: 'habitat_module' }],
    cyclePulses: 20, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_mine_layer: r({
    id: 'pack_mine_layer', displayName: packName('mine_layer'),
    inputs: { alloy: 8, components: 2, electronics: 1 }, outputs: [{ packed: 'mine_layer' }],
    cyclePulses: 16, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_teleporter: r({
    id: 'pack_teleporter', displayName: packName('teleporter'),
    inputs: { alloy: 24, components: 6, electronics: 6 }, outputs: [{ packed: 'teleporter' }],
    cyclePulses: 40, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_teleporter_large: r({
    id: 'pack_teleporter_large', displayName: packName('teleporter_large'),
    inputs: { alloy: 80, components: 20, electronics: 20, machinery: 4 }, outputs: [{ packed: 'teleporter_large' }],
    cyclePulses: 90, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  // Coastal defences: light mounts at a Fabricator, the heavy guns at an
  // Assembly Plant; the bill grows with calibre.
  pack_aa_quad_40mm: r({
    id: 'pack_aa_quad_40mm', displayName: packName('aa_quad_40mm'),
    inputs: { alloy: 10, components: 3, electronics: 1 }, outputs: [{ packed: 'aa_quad_40mm' }],
    cyclePulses: 14, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_dp_mount_5in: r({
    id: 'pack_dp_mount_5in', displayName: packName('dp_mount_5in'),
    inputs: { alloy: 16, components: 4, electronics: 2 }, outputs: [{ packed: 'dp_mount_5in' }],
    cyclePulses: 20, processors: ['fabricator'], blueprintRequired: true,
  }),
  pack_coastal_casemate_8in: r({
    id: 'pack_coastal_casemate_8in', displayName: packName('coastal_casemate_8in'),
    inputs: { alloy: 40, components: 8, machinery: 2 }, outputs: [{ packed: 'coastal_casemate_8in' }],
    cyclePulses: 40, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  pack_coastal_turret_11in: r({
    id: 'pack_coastal_turret_11in', displayName: packName('coastal_turret_11in'),
    inputs: { alloy: 60, components: 12, machinery: 4, electronics: 2 }, outputs: [{ packed: 'coastal_turret_11in' }],
    cyclePulses: 60, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  pack_coastal_barbette_16in: r({
    id: 'pack_coastal_barbette_16in', displayName: packName('coastal_barbette_16in'),
    inputs: { alloy: 90, components: 16, machinery: 6, electronics: 4 }, outputs: [{ packed: 'coastal_barbette_16in' }],
    cyclePulses: 80, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  pack_coastal_lindemann: r({
    id: 'pack_coastal_lindemann', displayName: packName('coastal_lindemann'),
    inputs: { alloy: 140, components: 24, machinery: 10, electronics: 6 }, outputs: [{ packed: 'coastal_lindemann' }],
    cyclePulses: 110, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  pack_siege_gun_80cm: r({
    id: 'pack_siege_gun_80cm', displayName: packName('siege_gun_80cm'),
    inputs: { alloy: 200, components: 30, machinery: 14, electronics: 6, core: 2 }, outputs: [{ packed: 'siege_gun_80cm' }],
    cyclePulses: 150, processors: ['assembly_plant'], blueprintRequired: true,
  }),
  pack_tower_module: r({
    id: 'pack_tower_module', displayName: packName('tower_module'),
    inputs: { alloy: 20, polymer: 8, components: 4, electronics: 2 }, outputs: [{ packed: 'tower_module' }],
    cyclePulses: 30, processors: ['fabricator'], blueprintRequired: true,
  }),
  // A capital hull: the bill of a dozen frigates, built over many minutes.
  build_barge: r({
    id: 'build_barge', displayName: buildName('barge'),
    inputs: { alloy: 400, components: 80, electronics: 40, machinery: 40, core: 12 }, outputs: [{ hull: 'barge' }],
    cyclePulses: 600, processors: ['shipyard'], blueprintRequired: true,
  }),
  // Owner 2026-11-17: a mined rock chunk stays a chunk in the hold; a
  // refinery breaks it into the ore it hides (OreDraw.chunkYield).
  refine_rock_chunk: r({
    id: 'refine_rock_chunk', displayName: 'Break down rock chunks',
    inputs: {}, outputs: [], chunkInput: ROCK_CHUNK_PRODUCT,
    cyclePulses: 10, processors: ['refinery'], blueprintRequired: false,
  }),
  // The mining skiff: a small owned miner the Shipyard builds from its blueprint.
  // PLAYTEST (owner 2026-11-20): minerals only, the same bill and time as the
  // playtest interceptor, so a base with a refinery and a Shipyard can build it.
  build_mining_skiff: r({
    id: 'build_mining_skiff', displayName: buildName('mining-skiff'),
    inputs: { minerals: 400 }, outputs: [{ hull: 'mining-skiff' }],
    cyclePulses: 40, processors: ['shipyard'], blueprintRequired: true,
  }),
  // The torpedo bomber (plan ordnance 3c): between the heavy and the frigate.
  build_torpedo_bomber: r({
    id: 'build_torpedo_bomber', displayName: buildName('torpedo-bomber'),
    inputs: { alloy: 32, components: 8, electronics: 5, machinery: 3, core: 1 }, outputs: [{ hull: 'torpedo-bomber' }],
    cyclePulses: 70, processors: ['shipyard'], blueprintRequired: true,
  }),
  // Freight dock D6: six bays on a 7-hex plate, built like a heavy rig.
  pack_freight_terminal: r({
    id: 'pack_freight_terminal', displayName: packName('freight_terminal'),
    inputs: { alloy: 84, components: 18, machinery: 4 }, outputs: [{ packed: 'freight_terminal' }],
    cyclePulses: 60, processors: ['assembly_plant'], blueprintRequired: true,
  }),
});

/** D3 — the credits (taxes) one cycle of a recipe pays its owner (0 for a
 *  goods recipe). */
export function recipeCredits(recipe: RecipeId): number {
  let n = 0;
  for (const o of RECIPES[recipe].outputs) if ('credits' in o) n += o.credits;
  return n;
}

export function isRecipeId(s: string): s is RecipeId {
  return (RECIPE_IDS as readonly string[]).includes(s);
}

export function recipeIndex(id: RecipeId): number {
  return RECIPE_IDS.indexOf(id);
}

export function recipeFromIndex(i: number): RecipeId | null {
  return RECIPE_IDS[i] ?? null;
}

/** Recipes a processor kind can run, in catalogue order. */
export function recipesFor(kind: ProcessorKindId): RecipeId[] {
  return RECIPE_IDS.filter((id) => RECIPES[id].processors.includes(kind));
}

/**
 * Where each good comes from OUTSIDE recipes (extraction or loot), and what
 * consumes it OUTSIDE recipes. Together with `RECIPES` this proves no good is
 * an orphan (`recipes.test.ts`); the named sources and sinks land in P2–D3.
 */
export const GOOD_SOURCES: Readonly<Partial<Record<GoodId, readonly string[]>>> = Object.freeze({
  minerals: ['miner: rock and crystal-veined asteroids', 'deep core rig'],
  salvage: ['loot', 'wrecks'],
  ice: ['miner: ice asteroids'],
  gas: ['gas collector (nebula sectors)'],
  crystal: ['miner: crystal-veined asteroids', 'deep core rig'],
  core: ['robot loot'],
});

export const GOOD_SINKS: Readonly<Partial<Record<GoodId, readonly string[]>>> = Object.freeze({
  fuel: ['reactor (burns it for power)'],
  provisions: ['habitat modules and residential spires (station residents)'],
  consumer_goods: ['habitat modules and residential spires (station residents)'],
  munitions: ['missile turrets, autocannons and mine layers (ammo)'],
  alloy: ['structure upgrades to level 3+'],
  components: ['structure upgrades to level 4+', 'packed structures'],
  electronics: ['packed structures'],
  machinery: ['structure upgrades to level 5', 'packed huge structures'],
  core: ['packed huge structures'],
  minerals: ['construction of starter structures'],
});

/** The pack recipe that makes a structure kind, or null for a starter kind
 *  (those build from minerals and are never packed). */
export function packRecipeFor(kind: StructureKindId): RecipeId | null {
  const id = `pack_${kind}`;
  return (RECIPE_IDS as readonly string[]).includes(id) ? (id as RecipeId) : null;
}

/** The structure a recipe packs, or null for a goods recipe. */
export function packedKindOf(recipe: RecipeId): StructureKindId | null {
  const o = RECIPES[recipe].outputs[0];
  return o !== undefined && 'packed' in o ? o.packed : null;
}

/**
 * The goods value of a packed structure's bill at `BASE_PRICES`: the basis for
 * what traders charge for it (Living World W4 adds the markup). 0 for a
 * starter kind.
 */
export function packBillValue(kind: StructureKindId): number {
  const id = packRecipeFor(kind);
  if (id === null) return 0;
  let v = 0;
  for (const [g, n] of Object.entries(RECIPES[id].inputs)) v += BASE_PRICES[g as GoodId] * (n ?? 0);
  return v;
}

/** Economy v2 W5b — the ship a recipe builds (a packed hull), or null. */
export function hullKindOf(recipe: RecipeId): ShipKindId | null {
  const o = RECIPES[recipe].outputs[0];
  return o !== undefined && 'hull' in o ? o.hull : null;
}

/** The Shipyard recipe that builds a ship kind, or null (starter hulls are
 *  free and never built). */
export function buildRecipeFor(kind: ShipKindId): RecipeId | null {
  for (const id of RECIPE_IDS) if (hullKindOf(id) === kind) return id;
  return null;
}

/** The goods value of a packed hull's bill at `BASE_PRICES` (traders price
 *  packed hulls from it, like `packBillValue`). 0 when no recipe builds it. */
export function hullBillValue(kind: ShipKindId): number {
  const id = buildRecipeFor(kind);
  if (id === null) return 0;
  let v = 0;
  for (const [g, n] of Object.entries(RECIPES[id].inputs)) v += BASE_PRICES[g as GoodId] * (n ?? 0);
  return v;
}

/** The blueprint product a recipe needs (Living World's namespaced ids). */
export function blueprintProductFor(recipe: RecipeId): string {
  const kind = packedKindOf(recipe);
  if (kind !== null) return `structure:${kind}`;
  const hull = hullKindOf(recipe);
  return hull !== null ? `hull:${hull}` : `recipe:${recipe}`;
}
