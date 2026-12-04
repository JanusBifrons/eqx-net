/**
 * Cargo access messages (plan soft-leaping-truffle v3, C1).
 *
 * A pilot flies up to a storage structure and opens its cargo. The server
 * decides whether it opens (`relationOf` → `cargoOpensFor`, range, a live ship)
 * and replies with `cargo_state`. Both panes (the structure and the pilot's
 * ship) are rebuilt from `cargo_state` replies ONLY (#16), so they always
 * agree. Every move replies with a fresh `cargo_state` carrying a
 * player-facing `message`.
 */
import { DEAL_AUDIENCES, DealPilotsSchema } from '../dealAudience.js';
import { z } from 'zod';
import { GOOD_IDS, HoldSchema } from '../goods.js';

const entityId = z.number().int().nonnegative();
const uid = z.string().min(1).max(80);
const product = z.string().min(1).max(80);

/** Fly within this distance of a structure's footprint to open its cargo. */
export const CARGO_ACCESS_RANGE = 400;

/** The items to move: goods by count, blueprints by uid, packed items by
 *  product or by uid for a rock chunk (one entry per item). Mirrors
 *  `core/cargo/hold.ts` `CargoRequest`. */
export const CargoItemsSchema = z
  .object({
    goods: z.partialRecord(z.enum(GOOD_IDS), z.number().int().positive().max(1_000_000)).optional(),
    blueprints: z.array(uid).max(64).optional(),
    packed: z.array(product).max(1024).optional(),
  })
  .strict();
export type CargoItems = z.infer<typeof CargoItemsSchema>;

// Client messages carry their `type` (tradeClient's send() adds it).
/** T4b — a standing order on a player's own Freight Dock. NPC convoys fill
 *  it from real NPC stock: `import` keeps the base's network stocked up to
 *  `level` (delivered when it falls below half), `export` sells anything
 *  above `level`. Paid at the trade board's regional price. */
export const MAX_FREIGHT_ORDERS = 6;
/** Contracts C1 — a supply contract's longest and default run (game hours). */
export const SUPPLY_MAX_HOURS = 168;
export const SUPPLY_DEFAULT_HOURS = 24;
/** Contracts C1 — an order with a `price` is a supply contract: buy `level`
 *  units at `price` each from any pilot who delivers here, the credits locked
 *  when posted; `hours` until unused credits come back. */
export const FreightOrderSchema = z
  .object({
    good: z.enum(GOOD_IDS),
    mode: z.enum(['import', 'export']),
    level: z.number().int().min(1).max(100_000),
    /** Deals D1: 0 is allowed (e.g. a free delivery deal for allies). */
    price: z.number().int().min(0).max(1_000_000).optional(),
    hours: z.number().int().min(1).max(SUPPLY_MAX_HOURS).optional(),
    /** Deals D1 — who a contract is open to (absent = everyone not hostile). */
    audience: z.enum(DEAL_AUDIENCES).optional(),
    pilots: DealPilotsSchema.optional(),
  })
  .strict();
export type FreightOrder = z.infer<typeof FreightOrderSchema>;

export const SetFreightOrdersSchema = z
  .object({ type: z.literal('set_freight_orders'), entityId, orders: z.array(FreightOrderSchema).max(MAX_FREIGHT_ORDERS) })
  .strict();
export type SetFreightOrders = z.infer<typeof SetFreightOrdersSchema>;

/** Cargo pods 14c — auto-unload, configurable on both ends (owner
 *  2026-11-17): `ship` = your active ship unloads at your storage or not;
 *  `storage` = your storage `entityId` accepts auto-unload or not. Owner-gated;
 *  anything else is a silent no-op. */
export const SetAutoUnloadSchema = z
  .object({ type: z.literal('set_auto_unload'), side: z.enum(['ship', 'storage']), on: z.boolean(), entityId: entityId.optional() })
  .strict()
  .refine((m) => (m.side === 'storage') === (m.entityId !== undefined), { message: 'entityId with side storage only' });
export type SetAutoUnload = z.infer<typeof SetAutoUnloadSchema>;

/** C3 — a cargo target: a swarm `entityId` (a structure, or an NPC ship) OR
 *  `ship` (another player's ship by playerId, or a parked hull by its
 *  shipInstanceId). Exactly one. */
const ship = z.string().min(1).max(64);
const oneTarget = (m: { entityId?: number; ship?: string }): boolean => (m.entityId === undefined) !== (m.ship === undefined);
const ONE_TARGET = { message: 'exactly one of entityId / ship' };

/** C2 — start / stop breaking into cargo that doesn't open for you. */
export const BreakInSchema = z.object({ type: z.literal('break_in'), entityId: entityId.optional(), ship: ship.optional() }).strict().refine(oneTarget, ONE_TARGET);
export const BreakInCancelSchema = z.object({ type: z.literal('break_in_cancel') }).strict();
/** C2 — server → client: an alarm (to the owner) or a result (to the actor).
 *  Accelerator only: the truth is `cargo_state` and the BREACH flag (#16). */
export const BreakInNoticeSchema = z
  .object({ type: z.literal('break_in_notice'), tone: z.enum(['good', 'danger']), message: z.string().max(200) })
  .strict();
export type BreakInNotice = z.infer<typeof BreakInNoticeSchema>;

export const CargoQuerySchema = z.object({ type: z.literal('cargo_query'), entityId: entityId.optional(), ship: ship.optional() }).strict().refine(oneTarget, ONE_TARGET);
export type CargoQuery = z.infer<typeof CargoQuerySchema>;

/** `take` = structure → your ship; `put` = your ship → structure. */
export const CargoMoveSchema = z
  .object({ type: z.literal('cargo_move'), entityId: entityId.optional(), ship: ship.optional(), dir: z.enum(['take', 'put']), items: CargoItemsSchema })
  .strict()
  .refine(oneTarget, ONE_TARGET);
export type CargoMove = z.infer<typeof CargoMoveSchema>;

export const CargoStateSchema = z
  .object({
    type: z.literal('cargo_state'),
    /** The target this answers: a swarm entityId, or (C3) `targetShip`. */
    entityId: entityId.optional(),
    targetShip: ship.optional(),
    /** Is the cargo open to this pilot right now? */
    open: z.boolean(),
    /** The structure's contents (incl. a Capital's mineral bank), when open. */
    hold: HoldSchema.nullable(),
    /** Goods-hold weight used / capacity (the bank is extra). */
    used: z.number().nonnegative(),
    capacity: z.number().nonnegative(),
    /** The pilot's ship hold and its capacity, when open. */
    ship: HoldSchema.nullable(),
    shipCapacity: z.number().nonnegative(),
    /** C2 — locked cargo you may break into: your progress (0..1, null =
     *  not started) and how long it takes. */
    breakIn: z.object({ pct: z.number().min(0).max(1).nullable(), durationMs: z.number().int().positive() }).strict().optional(),
    /** T4b — your own Freight Dock's standing orders (absent otherwise). */
    orders: z.array(FreightOrderSchema).max(MAX_FREIGHT_ORDERS).optional(),
    /** T4 — an NPC Freight Dock: a market, not free access. `hold` is the
     *  base's stock; per-unit prices: `buy` = you pay, `sell` = you get. */
    market: z
      .object({
        buy: z.partialRecord(z.enum(GOOD_IDS), z.number().nonnegative()),
        sell: z.partialRecord(z.enum(GOOD_IDS), z.number().nonnegative()),
        /** Packed items for sale here, by product (a Capital crate). */
        packed: z.record(z.string().min(1).max(64), z.number().nonnegative()).optional(),
        /** Contracts C5 — a player's dock buying under supply contracts: `hold`
         *  is what it still wants; the sector holder takes `cutPct` of your pay. */
        contract: z.object({ cutPct: z.number().min(0).max(100) }).strict().optional(),
      })
      .strict()
      .optional(),
    /** The verdict of the action this replies to, or why it's locked. */
    message: z.string().max(200).optional(),
    /** Loot window search (cargo-pods slice 12): `hold` carries only the
     *  stacks found so far; `hidden` more are still "?" tiles, the next shows
     *  in `revealInMs` of searching (ask again then). Absent = all shown. */
    hidden: z.number().int().nonnegative().max(1024).optional(),
    /** Slice 13: false = a peek (a living stranger's cargo): `open` to look
     *  while close, never to move. Absent = takeable. */
    takeable: z.boolean().optional(),
    /** Slice 19: your own ship's hold ("your hold" from the HUD cargo chip):
     *  `hold` is your ship's, all visible; `ship` is null. */
    own: z.boolean().optional(),
    revealInMs: z.number().int().nonnegative().max(60_000).optional(),
    /** 14c — your own storage open: does your ship auto-unload here, and
     *  does this storage accept auto-unload? */
    autoUnload: z.boolean().optional(),
    acceptAutoUnload: z.boolean().optional(),
    ok: z.boolean().optional(),
  })
  .strict();
export type CargoState = z.infer<typeof CargoStateSchema>;
