/**
 * Production on the grid (plan soft-leaping-truffle v3, P2b). Runs once per
 * 1 Hz grid pulse, after power and construction.
 *
 * Each built processor (Smelter, Refinery, Fabricator, …) runs one recipe:
 *  1. Start a cycle by taking the recipe's inputs from its NETWORK's storage
 *     (the same-owner storage in its grid component: Capital bank, Cargo Bays,
 *     Freight Docks). All or nothing: a missing input leaves it "starved".
 *     An idle processor starts only when the grid can take its full draw
 *     (`canDrawFull`); else it holds a steady "unpowered".
 *  2. Advance one step per powered pulse, times the owner throttle
 *     (`structureWorkRate`: 50% takes twice as long, 0% makes no progress).
 *  3. When the cycle completes, put the outputs into network storage. If they
 *     don't fit, it stays "blocked" until there is room.
 * Scarce inputs are shared round-robin in a fixed order, so results are
 * deterministic.
 *
 * **Blueprints** (Living World W2). A recipe with `blueprintRequired` runs only
 * with a matching blueprint in the processor's slot (`rec.blueprint`):
 * `applyBlueprint` trims the inputs (material efficiency), a copy spends one run
 * when a cycle starts (a used-up copy leaves the slot when its last cycle
 * completes; a cycle handed back by `unload` refunds its inputs AND its run,
 * so a copy's runs only ever leave as outputs), output quality gives a chance of
 * one extra unit per output (rolled deterministically per processor and cycle),
 * and a packed structure carries the quality. `onBlueprintSpent` lets the room
 * persist the slot.
 *
 * Storage holds are mutated in place, exactly like mining and construction do
 * with the Capital bank; `StorageService.flushDirty()` persists them on the
 * same pulse. A cycle's inputs are consumed when it starts, so a processor never
 * makes value from nothing.
 *
 * **Rock chunks** (owner 2026-11-17). A recipe with `chunkInput` takes ONE
 * such packed item (by its `uid`) from the network instead of goods and keeps
 * it on the processor (`rec.prodChunk`, persisted). Each cycle pays out up to
 * `CHUNK_REFINE_BATCH` units of the chunk's hidden ore, all or nothing; the
 * chunk stays loaded until it is empty, so a huge chunk drains steadily rather
 * than jamming on a full store.
 *
 * Allocation: the processor and network lists are reused arrays and blueprint
 * effects are cached per slot; steady-state pulses allocate nothing (#14).
 */
import { GOOD_DEFS, GOOD_IDS, type GoodId } from '../../shared-types/goods.js';
import { CHUNK_REFINE_BATCH, RECIPES, blueprintProductFor, type ProcessorKindId, type RecipeId, type RecipeOutput } from '../../shared-types/recipes.js';
import { PROD_STATE, defaultRecipeFor, isProcessorKind } from '../../shared-types/production.js';
import { pickUnpackYard, stepUnpack } from './shipyardUnpack.js';
import { getStructureKind, type StructureKindId } from '../../shared-types/structureKinds.js';
import { applyBlueprint, isBlueprintUsedUp, spendBlueprintRun, type AppliedRecipe } from '../../shared-types/blueprints.js';
import type { BlueprintItem, PackedItem } from '../../shared-types/items.js';
import { addPacked, holdWeight, packedItemWeight, packedWeightOf, takePacked } from '../../core/cargo/hold.js';
import { advanceProgress } from './productionProgress.js';
import { cycleRoll, idHash } from './productionRoll.js';
import { baseEffect, inputsAsOutputs } from './productionEffect.js';
import { holdCapacityOf, isOperationalStorage } from '../cargo/storageHolds.js';
import type { StructureRecord, StructureRegistry } from './StructureRegistry.js';
import { haltAtBuildCount, spendBuildCount } from './productionCount.js';
import { advanceRecipeQueue } from './productionQueue.js';
import { blueprintStockMask, tracksBlueprintStock } from './blueprintStock.js';
import { hullProduct, packedProduct } from './productIds.js';

/** What one cycle of a recipe actually uses and makes. */
export interface EffectiveRecipe {
  inputs: Readonly<Partial<Record<GoodId, number>>>;
  outputs: readonly RecipeOutput[];
  cyclePulses: number;
  /** Chance of one extra unit of each goods output (blueprint quality). */
  yieldBonus: number;
  /** Quality stamped onto a packed output. */
  quality: number;
}

export interface ProductionDeps {
  registry: StructureRegistry;
  /** Battery-backed power for a structure's component. */
  powered(id: string): boolean;
  /** Can the grid take `rec`'s step up to its FULL draw now (`canTakeFullDraw`)?
   *  An idle processor starts only if so; else it holds "unpowered" rather
   *  than start, black the grid out, stop and restart every pulse. */
  canDrawFull?(rec: StructureRecord): boolean;
  /** Ids in the same grid component as `id` (including `id`). */
  componentOf(id: string): readonly string[];
  /** A processor's blueprint changed (a run was spent, or a used-up copy left
   *  the slot): persist the slot. */
  onBlueprintSpent?(rec: StructureRecord): void;
  /** Active power: full draw while running, the idle trickle otherwise. */
  setActive?(rec: StructureRecord, active: boolean): void;
  /** D3 — a habitation module finished a cycle: pay its owner `n` credits (taxes).
   *  The room pays a player's wallet; an NPC owner has none. */
  payCredits?(rec: StructureRecord, n: number): void;
  /** A Shipyard finished a 'hull:<kind>': park it as a live ship owned by the
   *  yard's owner. False = it could not; the packed crate goes to storage. */
  launchHull?(rec: StructureRecord, kind: string, quality: number): boolean;
  /** A queue head needs a blueprint the slot doesn't hold: swap one in from
   *  network storage (`swapBlueprintFor`, the one swap set_recipe uses too). */
  swapBlueprint?(rec: StructureRecord, recipe: RecipeId): void;
}

interface AppliedCache {
  bp: BlueprintItem;
  recipe: RecipeId;
  material: number;
  output: number;
  eff: EffectiveRecipe;
}

export class ProductionSubsystem {
  private readonly procs: StructureRecord[] = [];
  private readonly net: StructureRecord[] = [];
  private readonly free: number[] = [];
  private readonly bank: number[] = [];
  /** The network last collected (component array + owner): processors in the
   *  same component reuse it, so a pulse scans each component once. Reset by
   *  `pulse()` (storage may have been built or removed since). */
  private netComponent: readonly string[] | null = null;
  private netOwner = '';
  private pulses = 0;
  private readonly applied = new Map<string, AppliedCache>();
  private readonly idHash = new Map<string, number>();
  /** Outputs completed over the subsystem's life (tests, diagnostics). */
  cyclesCompleted = 0;

  constructor(private readonly d: ProductionDeps) {}

  /** The recipe a processor runs (its selection, else the kind's default). */
  recipeOf(rec: StructureRecord): RecipeId {
    const kind = rec.kind as StructureKindId;
    if (!isProcessorKind(kind)) throw new Error(`not a processor: ${kind}`);
    const r = rec.recipe;
    return r !== undefined && RECIPES[r].processors.includes(kind) ? r : defaultRecipeFor(kind);
  }

  /** Loop 3L — how far `rec`'s loaded cycle is, 0..1 (0 when nothing is
   *  loaded); the row's `prodFrac` (the Shipyard build animation). */
  cycleFraction(rec: StructureRecord): number {
    if (rec.prodLoaded !== true || !isProcessorKind(rec.kind)) return 0;
    const id = this.recipeOf(rec);
    const pulses = (this.effective(rec, id, true) ?? baseEffect(id)).cyclePulses;
    return pulses > 0 ? Math.min(1, (rec.prodProgress ?? 0) / pulses) : 0;
  }

  pulse(): void {
    this.burnFuel();
    const procs = this.procs;
    procs.length = 0;
    for (const rec of this.d.registry.all()) if (isProcessorKind(rec.kind)) procs.push(rec);
    const n = procs.length;
    if (n === 0) return;
    const start = this.pulses++ % n;
    this.netComponent = null;
    for (let k = 0; k < n; k++) {
      const rec = procs[(start + k) % n]!;
      this.step(rec);
      // B7: blueprints in this network (the row's bpAvail; blueprintStock.ts).
      if (tracksBlueprintStock(rec.kind)) { this.collectNetwork(rec); rec.bpAvail = blueprintStockMask(rec.kind as ProcessorKindId, this.net); }
      this.d.setActive?.(rec, rec.prodState === PROD_STATE.running);
    }
  }

  /**
   * D1 — each built Reactor burns ONE unit of fuel from its network every
   * `fuelEveryPulses` pulses; without fuel it stops producing power. A change
   * in fuelled state marks the grid topology dirty so power is recomputed.
   */
  private burnFuel(): void {
    for (const rec of this.d.registry.all()) {
      const every = getStructureKind(rec.kind).fuelEveryPulses;
      if (every == null || !rec.isConstructed) continue;
      const before = rec.fueled === true;
      const t = (rec.fuelTimer ?? 0) - 1;
      if (t > 0) {
        rec.fuelTimer = t;
        continue;
      }
      const ok = this.takeGoods(rec, ONE_FUEL);
      rec.fueled = ok;
      rec.fuelTimer = ok ? every : 0;
      if (ok !== before) this.d.registry.topologyDirty = true;
    }
  }

  /**
   * The owner picks a recipe. A cycle already loaded under the old recipe
   * hands its inputs back to the network first; if they don't fit, the change
   * is refused (returns false) so nothing is lost. `count` (job 2E) caps the
   * outputs (absent ⇒ repeat forever); setting it again resets it. It also
   * clears the recipe queue (`productionQueue.ts`).
   */
  setRecipe(rec: StructureRecord, recipe: RecipeId, count?: number): boolean {
    const kind = rec.kind as StructureKindId;
    if (!isProcessorKind(kind) || !RECIPES[recipe].processors.includes(kind)) return false;
    if (this.recipeOf(rec) !== recipe && rec.prodLoaded === true && !this.unload(rec)) return false;
    rec.recipe = recipe;
    rec.prodCount = count;
    rec.prodQueue = undefined;
    return true;
  }

  /** F3 S2: the owner's Shipyard in `from`'s network to unpack at (`pickUnpackYard`). */
  unpackYardFor(from: StructureRecord): StructureRecord | null { return pickUnpackYard(from, this.d.registry, this.d.componentOf); }

  /** Hand a loaded cycle's inputs back to the network (before the recipe or the
   *  blueprint changes). Returns false, changing nothing, if they don't fit. */
  unload(rec: StructureRecord): boolean {
    if (rec.prodLoaded !== true) return true;
    this.netComponent = null;
    this.collectNetwork(rec);
    const id = this.recipeOf(rec);
    if (rec.prodChunk !== undefined) {
      if (!this.putItem(rec.prodChunk)) return false;
      rec.prodChunk = undefined;
      rec.prodLoaded = false;
      rec.prodProgress = 0;
      return true;
    }
    const eff = this.effective(rec, id, true) ?? baseEffect(id);
    if (!this.put(inputsAsOutputs(eff), 0, 0)) return false;
    rec.prodLoaded = false;
    rec.prodProgress = 0;
    // The run spent at cycle start goes back (a used-up copy stays until its cycle completes).
    const bp = rec.blueprint;
    if (RECIPES[id].blueprintRequired && bp !== undefined && bp.kind === 'bpc' && bp.product === blueprintProductFor(id)) {
      bp.runs = (bp.runs ?? 0) + 1;
      this.d.onBlueprintSpent?.(rec);
    }
    return true;
  }

  /**
   * P2c — put `n` of a good into `rec`'s owner network storage (extractors:
   * ice and crystal from Miners, gas from Gas Collectors). All or nothing;
   * returns what was stored.
   */
  deposit(rec: StructureRecord, good: GoodId, n: number): number {
    if (n <= 0) return 0;
    this.netComponent = null;
    this.collectNetwork(rec);
    const out = this.depositScratch;
    out.good = good;
    out.n = n;
    return this.put(this.depositList, 0, 0) ? n : 0;
  }
  /** P2d — take exactly `inputs` from `rec`'s owner network storage (all
   *  or nothing). Turrets use it for munitions. */
  takeGoods(rec: StructureRecord, inputs: Readonly<Partial<Record<GoodId, number>>>): boolean {
    this.netComponent = null;
    this.collectNetwork(rec);
    if (this.firstMissing(inputs) !== undefined) return false;
    this.take(inputs);
    return true;
  }

  /** Would ALL of `goods` fit in `rec`'s owner network storage (checked
   *  together, in GOOD_IDS order, the order the caller then deposits in)?
   *  Plans only; changes nothing. Alloc-free. */
  canDeposit(rec: StructureRecord, goods: Readonly<Partial<Record<GoodId, number>>>): boolean {
    this.netComponent = null;
    this.collectNetwork(rec);
    const list = this.multiList;
    list.length = 0;
    for (let i = 0; i < GOOD_IDS.length; i++) {
      const n = goods[GOOD_IDS[i]!] ?? 0;
      if (n <= 0) continue;
      const o = this.multiScratch[i]!;
      o.n = n;
      list.push(o);
    }
    return list.length === 0 || this.placeAll(list, 0, false, 0);
  }
  private readonly multiScratch: Array<{ good: GoodId; n: number }> = GOOD_IDS.map((good) => ({ good, n: 0 }));
  private readonly multiList: Array<{ good: GoodId; n: number }> = [];

  private readonly depositScratch: { good: GoodId; n: number } = { good: 'minerals', n: 0 };
  private readonly depositList: readonly RecipeOutput[] = [this.depositScratch];

  private step(rec: StructureRecord): void {
    if (!rec.isConstructed) {
      rec.prodState = PROD_STATE.none;
      return;
    }
    // F3 S2: a hull handed in to unpack goes before the next build cycle loads.
    if (rec.unpacking !== undefined && rec.prodLoaded !== true) return stepUnpack(rec, this.d);
    const id = this.recipeOf(rec);
    const loaded = rec.prodLoaded === true;
    if (haltAtBuildCount(rec, loaded, id)) return;
    // A loaded cycle keeps running on what it captured at its start, even if
    // the copy that started it is now used up.
    if (!loaded) this.dropUsedUp(rec);
    let eff = loaded ? this.effective(rec, id, true) ?? baseEffect(id) : this.effective(rec, id);
    // A recipe queue's head moved to another hull: swap the blueprint (never
    // mid-cycle: a loaded cycle has an eff). Retried each pulse while it holds,
    // for queue heads only.
    if (eff === null && rec.prodQueue !== undefined && this.d.swapBlueprint !== undefined) {
      this.d.swapBlueprint(rec, id);
      eff = this.effective(rec, id);
    }
    if (eff === null) {
      rec.prodState = PROD_STATE.needsBlueprint;
      return;
    }
    // Already drawing full, its draw is in the grid's net (`powered` covers it).
    if (!this.d.powered(rec.id) || (rec.drawFull !== true && this.d.canDrawFull?.(rec) === false)) {
      rec.prodState = PROD_STATE.unpowered;
      return;
    }
    this.collectNetwork(rec);
    const chunkKey = RECIPES[id].chunkInput;
    if (chunkKey !== undefined) {
      this.stepChunk(rec, chunkKey, eff.cyclePulses);
      return;
    }
    if (!loaded) {
      const missing = this.firstMissing(eff.inputs);
      if (missing !== undefined) {
        rec.prodState = PROD_STATE.starved;
        rec.prodMissing = missing;
        return;
      }
      this.take(eff.inputs);
      rec.prodLoaded = true;
      rec.prodProgress = 0;
      rec.prodQuality = eff.quality;
      rec.prodYield = eff.yieldBonus;
      // A copy spends its run now (`unload` refunds it; used up, it leaves on completion).
      if (RECIPES[id].blueprintRequired && rec.blueprint !== undefined) {
        spendBlueprintRun(rec.blueprint);
        this.d.onBlueprintSpent?.(rec);
      }
    }
    rec.prodMissing = undefined;
    if (advanceProgress(rec, eff.cyclePulses)) {
      const cycle = rec.prodCycles ?? 0;
      const extra = (rec.prodYield ?? 0) > 0 && this.roll(rec.id, cycle) < (rec.prodYield ?? 0) ? 1 : 0;
      if (!this.put(eff.outputs, extra, rec.prodQuality ?? 0, rec)) {
        rec.prodState = PROD_STATE.blocked;
        return;
      }
      rec.prodLoaded = false;
      rec.prodProgress = 0;
      rec.prodCycles = cycle + 1;
      spendBuildCount(rec);
      advanceRecipeQueue(rec, id);
      this.cyclesCompleted++;
      this.dropUsedUp(rec);
      // D3 — taxes go to the owner's wallet, never into a hold.
      for (const o of eff.outputs) if ('credits' in o) this.d.payCredits?.(rec, o.credits);
    }
    rec.prodState = PROD_STATE.running;
  }

  /**
   * A chunk recipe's pulse: load one chunk (by uid) from the network, then
   * pay out its ore one batch per completed cycle until it is empty. A batch
   * that doesn't fit leaves the processor blocked, nothing lost.
   */
  private stepChunk(rec: StructureRecord, key: string, cyclePulses: number): void {
    if (rec.prodLoaded !== true || rec.prodChunk === undefined) {
      const item = this.takeItem(key);
      if (item === null) {
        rec.prodLoaded = false;
        rec.prodState = PROD_STATE.starved;
        rec.prodMissing = undefined;
        return;
      }
      rec.prodChunk = item;
      rec.prodLoaded = true;
      rec.prodProgress = 0;
    }
    rec.prodMissing = undefined;
    if (advanceProgress(rec, cyclePulses)) {
      const ore = (rec.prodChunk.ore ??= {});
      const batch = this.chunkBatch(ore);
      if (!this.put(batch, 0, 0)) {
        rec.prodState = PROD_STATE.blocked;
        return;
      }
      for (const o of batch) {
        if (!('good' in o)) continue;
        const left = (ore[o.good] ?? 0) - o.n;
        if (left > 0) ore[o.good] = left;
        else delete ore[o.good];
      }
      rec.prodProgress = 0;
      rec.prodCycles = (rec.prodCycles ?? 0) + 1;
      spendBuildCount(rec);
      this.cyclesCompleted++;
      if (!this.hasOre(ore)) {
        rec.prodChunk = undefined;
        rec.prodLoaded = false;
      }
    }
    rec.prodState = PROD_STATE.running;
  }

  /** Up to `CHUNK_REFINE_BATCH` units of `ore`, goods in `GOOD_IDS` order
   *  (reused scratch; unknown keys are ignored). */
  private chunkBatch(ore: Record<string, number>): readonly RecipeOutput[] {
    const list = this.multiList;
    list.length = 0;
    let room = CHUNK_REFINE_BATCH;
    for (let i = 0; i < GOOD_IDS.length && room > 0; i++) {
      const have = Math.floor(ore[GOOD_IDS[i]!] ?? 0);
      if (have <= 0) continue;
      const o = this.multiScratch[i]!;
      o.n = Math.min(have, room);
      room -= o.n;
      list.push(o);
    }
    return list;
  }

  private hasOre(ore: Record<string, number>): boolean {
    for (const g of GOOD_IDS) if ((ore[g] ?? 0) >= 1) return true;
    return false;
  }

  /** Take the first one-of-a-kind packed item of `product` from the network
   *  (by its uid); null when there is none. */
  private takeItem(product: string): PackedItem | null {
    for (const s of this.net) {
      const list = s.hold?.packed;
      if (!list) continue;
      for (const p of list) {
        if (p.product === product && p.uid !== undefined) return takePacked(s.hold!, p.uid);
      }
    }
    return null;
  }

  /** Put one packed item back into the network whole (by weight); false,
   *  changing nothing, if no storage has room. */
  private putItem(item: PackedItem): boolean {
    const w = packedItemWeight(item);
    for (const s of this.net) {
      if (holdCapacityOf(s) - holdWeight(s.hold ?? EMPTY) + 1e-9 < w) continue;
      ((s.hold ??= { goods: {}, blueprints: [] }).packed ??= []).push(item);
      return true;
    }
    return false;
  }

  /** A used-up copy leaves the slot once no cycle it started is loaded. */
  private dropUsedUp(rec: StructureRecord): void {
    if (rec.blueprint === undefined || !isBlueprintUsedUp(rec.blueprint)) return;
    rec.blueprint = undefined;
    this.applied.delete(rec.id);
    this.d.onBlueprintSpent?.(rec);
  }

  /** Base effect, or the slot blueprint's (cached); null when a needed
   *  blueprint is missing, for another product, or used up (`loaded`: the
   *  cycle its last run started still applies it). */
  private effective(rec: StructureRecord, id: RecipeId, loaded = false): EffectiveRecipe | null {
    const def = RECIPES[id];
    if (!def.blueprintRequired) return baseEffect(id);
    const bp = rec.blueprint;
    if (bp === undefined || (!loaded && isBlueprintUsedUp(bp)) || bp.product !== blueprintProductFor(id)) return null;
    const c = this.applied.get(rec.id);
    if (c !== undefined && c.bp === bp && c.recipe === id && c.material === bp.material && c.output === bp.output) return c.eff;
    const a: AppliedRecipe<readonly RecipeOutput[]> = applyBlueprint(def, bp);
    const eff: EffectiveRecipe = { inputs: a.inputs, outputs: a.outputs, cyclePulses: a.cyclePulses, yieldBonus: a.yieldBonus, quality: a.quality };
    this.applied.set(rec.id, { bp, recipe: id, material: bp.material, output: bp.output, eff });
    return eff;
  }

  /** A deterministic roll in [0, 1) per processor and cycle (the yield bonus). */
  private roll(id: string, cycle: number): number {
    let h = this.idHash.get(id);
    if (h === undefined) { h = idHash(id); this.idHash.set(id, h); }
    return cycleRoll(h, cycle);
  }

  /** Same-owner operational storage in the processor's grid component. */
  private collectNetwork(rec: StructureRecord): void {
    const comp = this.d.componentOf(rec.id);
    if (comp === this.netComponent && rec.owner === this.netOwner) return;
    this.netComponent = comp;
    this.netOwner = rec.owner;
    const net = this.net;
    net.length = 0;
    for (const id of comp) {
      const s = this.d.registry.get(id);
      if (s && s.owner === rec.owner && isOperationalStorage(s)) net.push(s);
    }
  }

  private available(g: GoodId): number {
    let n = 0;
    for (const s of this.net) {
      n += s.hold?.goods[g] ?? 0;
      if (g === 'minerals') n += s.minerals;
    }
    return n;
  }

  private firstMissing(inputs: Readonly<Partial<Record<GoodId, number>>>): GoodId | undefined {
    for (const g of GOOD_IDS) {
      const need = inputs[g] ?? 0;
      if (need > 0 && this.available(g) < need) return g;
    }
    return undefined;
  }

  /** Take exactly `inputs` (checked available first): holds, then the bank. */
  private take(inputs: Readonly<Partial<Record<GoodId, number>>>): void {
    for (const g of GOOD_IDS) {
      let need = inputs[g] ?? 0;
      if (need <= 0) continue;
      for (const s of this.net) {
        if (need <= 0) break;
        const have = s.hold?.goods[g] ?? 0;
        if (have > 0) {
          const t = Math.min(have, need);
          if (have - t > 0) s.hold!.goods[g] = have - t;
          else delete s.hold!.goods[g];
          need -= t;
        }
        if (g === 'minerals' && need > 0 && s.minerals > 0) {
          const t = Math.min(s.minerals, need);
          s.minerals -= t;
          need -= t;
        }
      }
    }
  }

  /**
   * Put exactly `outputs` (+`extra` units of each goods output) into the
   * network, or nothing. Minerals fill a Capital bank first; goods and packed
   * structures fill holds by weight. Placement is planned before anything is
   * written, so a partial fit changes nothing. Storages are weighed lazily.
   */
  private put(outputs: readonly RecipeOutput[], extra: number, quality: number, maker?: StructureRecord): boolean {
    if (!this.placeAll(outputs, extra, false, quality)) return false;
    this.placeAll(outputs, extra, true, quality, maker);
    return true;
  }

  private placeAll(outputs: readonly RecipeOutput[], extra: number, apply: boolean, quality: number, maker?: StructureRecord): boolean {
    const net = this.net;
    const free = this.free;
    const bank = this.bank;
    free.length = net.length;
    bank.length = net.length;
    for (let i = 0; i < net.length; i++) {
      free[i] = NaN; // weighed lazily
      bank[i] = NaN;
    }
    for (const o of outputs) {
      if ('credits' in o) continue; // D3 taxes: paid to the wallet, take no space
      // A finished hull launches as a ship; the crate's room was still checked in planning (the fallback).
      // F3 S1: a Shipyard set to Pack skips the launch and stores the hull packed.
      if (apply && maker !== undefined && 'hull' in o && maker.packOutput !== true && this.d.launchHull?.(maker, o.hull, quality) === true) continue;
      if ('packed' in o || 'hull' in o) {
        // A packed structure, or a packed hull (W5 Shipyard): one discrete item.
        const product = 'packed' in o ? packedProduct(o.packed) : hullProduct(o.hull);
        const w = packedWeightOf(product);
        let placed = false;
        for (let i = 0; i < net.length && !placed; i++) {
          if (Number.isNaN(free[i]!)) free[i] = holdCapacityOf(net[i]!) - holdWeight(net[i]!.hold ?? EMPTY);
          if (free[i]! + 1e-9 < w) continue;
          free[i]! -= w;
          placed = true;
          if (apply) addPacked((net[i]!.hold ??= { goods: {}, blueprints: [] }), product, quality);
        }
        if (!placed) return false;
        continue;
      }
      let n = o.n + extra;
      if (o.good === 'minerals') {
        for (let i = 0; i < net.length && n > 0; i++) {
          const s = net[i]!;
          if (Number.isNaN(bank[i]!)) bank[i] = Math.max(0, getStructureKind(s.kind).storageCapacity - s.minerals);
          const b = Math.min(n, bank[i]!);
          bank[i]! -= b;
          if (apply) s.minerals += b;
          n -= b;
        }
      }
      const w = GOOD_DEFS[o.good].weight;
      for (let i = 0; i < net.length && n > 0; i++) {
        const s = net[i]!;
        if (Number.isNaN(free[i]!)) free[i] = holdCapacityOf(s) - holdWeight(s.hold ?? EMPTY);
        const fit = Math.min(n, Math.floor((free[i]! + 1e-9) / w));
        if (fit <= 0) continue;
        if (apply) {
          s.hold ??= { goods: {}, blueprints: [] };
          s.hold.goods[o.good] = (s.hold.goods[o.good] ?? 0) + fit;
        }
        free[i]! -= fit * w;
        n -= fit;
      }
      if (n > 0) return false;
    }
    return true;
  }
}

const EMPTY = { goods: {}, blueprints: [] };
const ONE_FUEL: Readonly<Partial<Record<GoodId, number>>> = Object.freeze({ fuel: 1 });
