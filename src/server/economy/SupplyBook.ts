/**
 * Supply contracts (contracts plan C1) — a priced, money-backed standing
 * order on a player's own Freight Dock: "I'll buy `qty` of `good` at `price`
 * each, delivered here". Posting locks `qty × price` credits from the poster's
 * wallet (the escrow); cancelling or running out of time returns what is left.
 * The poster pays exactly what they posted; cuts come out of the seller's pay.
 *
 * Same "locked money, saved with its record" pattern as `BountyBoard`: the
 * book is ONE persisted record (`economy_state` key `supply_contracts`), always
 * written in the SAME atomic group as the wallet move. One contract per good
 * per dock (a dock's standing orders are one per good). Docks are keyed by
 * their stable `uid` (entity ids are re-minted on restore).
 */
import type { IPersistenceSink, PersistOp } from '../../core/contracts/IPersistenceSink.js';
import type { GoodId } from '../../shared-types/goods.js';
import { SUPPLY_MAX_HOURS, type FreightOrder } from '../../shared-types/messages/cargoMessages.js';
import { auditEvent } from '../audit/GameplayAuditLog.js';
import { paysRealCredits } from '../rooms/sealedSectors.js';
import { gameClearTimer, gameNow, gameSetInterval, type GameTimer } from '../time/gameTime.js';
import type { Wallet } from './Wallet.js';

export const SUPPLY_STATE_KEY = 'supply_contracts';
const HOUR_MS = 3_600_000;

export interface SupplyContract {
  poster: string;
  sectorKey: string;
  dockUid: string;
  good: GoodId;
  /** Units still wanted; the escrow left is `qty × price`. */
  qty: number;
  /** Credits per unit, paid from the escrow. */
  price: number;
  /** Game-time ms when unused escrow goes back to the poster. */
  expiresAt: number;
}

export interface SupplyVerdict { ok: boolean; message: string }

export function supplyId(dockUid: string, good: GoodId): string {
  return `${dockUid}|${good}`;
}

export class SupplyBook {
  private readonly records = new Map<string, SupplyContract>();
  private timer: GameTimer | null = null;

  constructor(
    private readonly wallet: Pick<Wallet, 'debitDeferred' | 'creditDeferred'>,
    private readonly persistence: () => IPersistenceSink | null,
    private readonly now: () => number = gameNow,
  ) {}

  hydrate(json: string | null | undefined): void {
    if (!json) return;
    try {
      for (const r of JSON.parse(json) as SupplyContract[]) {
        if (typeof r.poster !== 'string' || typeof r.dockUid !== 'string' || typeof r.good !== 'string') continue;
        if (!(r.qty >= 1) || !(r.price >= 1) || !Number.isFinite(r.expiresAt)) continue;
        this.records.set(supplyId(r.dockUid, r.good), { ...r, qty: Math.floor(r.qty), price: Math.floor(r.price) });
      }
    } catch { /* corrupt ⇒ empty book */ }
  }

  /** Expiry runs once a second, never in a room tick. */
  start(): void {
    if (this.timer === null) this.timer = gameSetInterval(() => this.expire(), 1000);
  }

  stop(): void {
    if (this.timer !== null) gameClearTimer(this.timer);
    this.timer = null;
  }

  get(dockUid: string, good: GoodId): SupplyContract | undefined {
    return this.records.get(supplyId(dockUid, good));
  }

  /** The contracts on one dock (the owner's panel). Allocates. */
  onDock(dockUid: string): SupplyContract[] {
    const out: SupplyContract[] = [];
    for (const r of this.records.values()) if (r.dockUid === dockUid) out.push(r);
    return out;
  }

  /** Every open contract (the Contracts board). Allocates. */
  all(): IterableIterator<SupplyContract> {
    return this.records.values();
  }

  /** Posts a contract: the escrow is debited and the book saved in ONE group.
   *  The caller has checked the poster owns this built Freight Dock. */
  post(poster: string, sectorKey: string | null, dockUid: string, good: GoodId, qty: number, price: number, hours: number): SupplyVerdict {
    if (!paysRealCredits(sectorKey) || sectorKey === null) return { ok: false, message: 'Contracts cannot be posted here.' };
    const id = supplyId(dockUid, good);
    if (this.records.has(id)) return { ok: false, message: 'This dock already has a contract for that good.' };
    const cost = qty * price;
    const pay = this.wallet.debitDeferred(poster, cost, 'contract_escrow');
    if (pay === null) return { ok: false, message: `You need ${cost}¢ to back this contract.` };
    const h = Math.min(SUPPLY_MAX_HOURS, Math.max(1, hours));
    this.records.set(id, { poster, sectorKey, dockUid, good, qty, price, expiresAt: this.now() + h * HOUR_MS });
    this.commit([pay]);
    auditEvent({ event: 'contract_posted', sector: sectorKey, playerId: poster, good, qty, price });
    return { ok: true, message: `Contract posted: ${qty} ${good} at ${price}¢ each.` };
  }

  /** Ends a contract and returns its unused escrow to the poster (cancel,
   *  expiry). False when there is no such contract. */
  close(dockUid: string, good: GoodId, why: 'cancelled' | 'expired' | 'dock_lost'): boolean {
    const id = supplyId(dockUid, good);
    const r = this.records.get(id);
    if (r === undefined) return false;
    this.records.delete(id);
    const op = this.wallet.creditDeferred(r.poster, r.qty * r.price, 'contract_refund');
    this.commit(op ? [op] : []);
    auditEvent({ event: 'contract_closed', sector: r.sectorKey, playerId: r.poster, good: r.good, qty: r.qty, why });
    return true;
  }

  /** Returns the escrow of every contract past its end time. Allocation-free
   *  when nothing has expired. */
  expire(): number {
    const now = this.now();
    let n = 0;
    for (const r of this.records.values()) {
      if (r.expiresAt > now) continue;
      if (this.close(r.dockUid, r.good, 'expired')) n++;
    }
    return n;
  }

  /** Contracts C7 — the dock left the world (razed or taken down): every
   *  contract on it ends now and its escrow goes back to the poster. */
  closeDock(dockUid: string): number {
    let n = 0;
    for (const r of [...this.records.values()]) if (r.dockUid === dockUid && this.close(r.dockUid, r.good, 'dock_lost')) n++;
    return n;
  }

  /** Any open contract on this dock? Allocation-free (cargo access check). */
  hasDock(dockUid: string): boolean {
    for (const r of this.records.values()) if (r.dockUid === dockUid) return true;
    return false;
  }

  /** Contracts C2 — a pilot delivers `n` units (the caller clamped `n` to
   *  `qty`). Takes them off the contract in memory and returns the book row
   *  for the delivery's atomic group, and an `undo` if that group is not
   *  committed. The escrow paid out is `n × price`. Null: no such contract. */
  fill(dockUid: string, good: GoodId, n: number): { op: PersistOp; paid: number; undo: () => void } | null {
    const id = supplyId(dockUid, good);
    const r = this.records.get(id);
    if (r === undefined || !(n >= 1) || n > r.qty) return null;
    r.qty -= n;
    if (r.qty === 0) this.records.delete(id);
    const undo = (): void => {
      const cur = this.records.get(id);
      if (cur !== undefined) cur.qty += n;
      else { r.qty = n; this.records.set(id, r); }
    };
    return { op: this.rowOp(), paid: n * r.price, undo };
  }

  /** The book row + the wallet ops, as ONE atomic group. */
  private commit(ops: PersistOp[]): void {
    const sink = this.persistence();
    if (sink === null) return;
    sink.enqueueCritical({ type: 'GROUP', ops: [this.rowOp(), ...ops] });
  }

  /** The whole book as one row op (also for a fill's group, C2). */
  rowOp(): PersistOp {
    return { type: 'ECON_STATE_PUT', key: SUPPLY_STATE_KEY, payloadJson: JSON.stringify([...this.records.values()]), ts: this.now() };
  }
}

/** The dock's contracts as priced orders (the owner's panel): `level` is the
 *  amount still wanted, `hours` the time left, rounded up. Allocates. */
export function supplyOrdersOf(book: SupplyBook | null, dockUid: string | undefined, now: number): FreightOrder[] {
  if (book === null || dockUid === undefined) return [];
  return book.onDock(dockUid).map((c) => ({
    good: c.good, mode: 'import' as const, level: c.qty, price: c.price,
    hours: Math.max(1, Math.ceil((c.expiresAt - now) / HOUR_MS)),
  }));
}

let book: SupplyBook | null = null;
export function setSupplyBook(b: SupplyBook | null): void { book = b; }
export function getSupplyBook(): SupplyBook | null { return book; }
