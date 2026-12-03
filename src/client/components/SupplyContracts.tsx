/**
 * Contracts plan C5 — your own Freight Dock's supply contracts: "I'll buy
 * `qty` of a good at `price` each, delivered here". Posting locks qty × price
 * of your credits until pilots deliver, you cancel, or it runs out of time
 * (unused credits come back). A contract is a priced order in the dock's
 * `set_freight_orders` list (the server keeps it in its contract book); the
 * convoy orders beside it ride the same list, so every save sends both.
 * The server's refusal (not enough credits) comes back as the panel notice.
 * One contract per good per audience: cancel it to post a new one (the amount
 * left drops as pilots deliver, so a re-post is never read as a change).
 * Deals D3: a contract can be open to everyone, your allies, or chosen pilots
 * (picked from the pilots on your Factions page and, D3b, on your sensors), at any price including 0.
 */
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { sendSetFreightOrders } from '../net/tradeClient';
import { GOOD_DEFS, GOOD_IDS, type GoodId } from '../../shared-types/goods';
import { MAX_FREIGHT_ORDERS, SUPPLY_DEFAULT_HOURS, SUPPLY_MAX_HOURS, type FreightOrder } from '../../shared-types/messages/cargoMessages';
import { HUD } from '../hud/tokens';
import { audienceKey, MAX_DEAL_PILOTS, type DealAudience } from '../../shared-types/dealAudience';
import { fetchFactions } from '../net/tradeApi';
import { getGameClient } from '../net/clientSingleton';
import { mergePilots, sensorPilots, type KnownPilot } from './sensorPilots';
import { loadStoredPlayerId } from '../identity/token';

/** A pilot you can name in a deal: from your Factions page. */
const AUDIENCE_LABEL: Record<DealAudience, string> = { all: 'Everyone', allies: 'My allies', pilots: 'Chosen pilots' };

const C = HUD.color;
const EDGE = `1px solid ${C.panelEdge}`;
const ROW_SX: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 3, padding: '1px 4px', borderRadius: 3,
  border: EDGE, backgroundColor: 'rgba(20,30,48,0.9)',
};
const LIST_SX: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 110, overflowY: 'auto' };
const LABEL_SX: CSSProperties = { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const EMPTY_SX: CSSProperties = { color: C.inkFaint, fontStyle: 'italic' };
const TITLE_SX: CSSProperties = { fontSize: 10, letterSpacing: 0.6, textTransform: 'uppercase', color: C.inkDim, marginBottom: 4 };
const BTN_SX: CSSProperties = {
  padding: '2px 8px', borderRadius: 4, cursor: 'pointer', userSelect: 'none', fontSize: 11,
  border: `1px solid ${C.auto}`, color: C.ink, backgroundColor: 'rgba(52,216,255,0.12)',
};
const INPUT_SX: CSSProperties = { fontSize: 10, background: 'rgba(20,30,48,0.95)', color: C.ink, border: EDGE, borderRadius: 3, padding: '1px 2px' };
const NUM_SX: CSSProperties = { ...INPUT_SX, width: 44 };
const FORM_SX: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 3, alignItems: 'center', marginTop: 3, fontSize: 10, color: C.inkDim };

const clampInt = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.floor(v) || lo));

export function SupplyContracts({ entityId, orders }: { entityId: number; orders: FreightOrder[] }): JSX.Element {
  const [good, setGood] = useState<GoodId>('minerals');
  const [qty, setQty] = useState(100);
  const [price, setPrice] = useState(20);
  const [hours, setHours] = useState(SUPPLY_DEFAULT_HOURS);
  const [audience, setAudience] = useState<DealAudience>('all');
  const [chosen, setChosen] = useState<string[]>([]);
  const [known, setKnown] = useState<KnownPilot[] | null>(null);
  useEffect(() => {
    if (audience !== 'pilots' || known !== null) return;
    const me = loadStoredPlayerId();
    if (me === null) { setKnown([]); return; }
    let live = true;
    void fetchFactions(me).then((v) => { if (live) setKnown(mergePilots((v?.rows ?? []).filter((r) => r.kind === 'player' && r.factionId !== me).map((r) => ({ id: r.factionId, name: r.name })), sensorPilots(getGameClient()?.mirror, me))); });
    return () => { live = false; };
  }, [audience, known]);
  const nameOf = (id: string): string => known?.find((k) => k.id === id)?.name ?? 'a pilot';
  const contracts = orders.filter((o) => o.price !== undefined);
  const convoy = orders.filter((o) => o.price === undefined);
  const terms = audience === 'pilots' ? { audience, pilots: chosen } : audience === 'all' ? {} : { audience };
  const key = audienceKey(terms);
  const open = GOOD_IDS.filter((g) => !contracts.some((o) => o.good === g && audienceKey(o) === key));
  const pick = open.includes(good) ? good : open[0];
  const q = clampInt(qty, 1, 100_000);
  const p = Math.max(0, Math.min(1_000_000, Math.floor(price) || 0));
  const full = convoy.length + contracts.length >= MAX_FREIGHT_ORDERS;
  const save = (next: FreightOrder[]): void => { sendSetFreightOrders(entityId, [...convoy, ...next]); };
  const post = (): void => {
    if (pick === undefined || full || (audience === 'pilots' && chosen.length === 0)) return;
    save([...contracts, { good: pick, mode: 'import', level: q, price: p, hours: clampInt(hours, 1, SUPPLY_MAX_HOURS), ...terms }]);
  };
  return (
    <div data-testid="supply-contracts" style={{ padding: '0 12px 8px' }}>
      <div style={TITLE_SX}>Supply contracts and deals (your credits are locked)</div>
      <div style={LIST_SX}>
        {contracts.length === 0 && <div style={EMPTY_SX}>None</div>}
        {contracts.map((o) => (
          <div key={o.good + '|' + audienceKey(o)} style={ROW_SX} data-testid="supply-contract" data-good={o.good} data-qty={o.level} data-price={o.price} data-audience={o.audience ?? 'all'}>
            <div style={LABEL_SX}>
              {GOOD_DEFS[o.good].displayName}: {o.level} wanted at {o.price}¢ · {o.audience === 'pilots' ? (o.pilots ?? []).map(nameOf).join(', ') : AUDIENCE_LABEL[o.audience ?? 'all']} ({(o.price ?? 0) * o.level}¢ locked, {o.hours ?? '?'} h left)
            </div>
            <div style={BTN_SX} data-testid="supply-contract-cancel" title="Cancel and get the locked credits back" onClick={() => save(contracts.filter((x) => !(x.good === o.good && audienceKey(x) === audienceKey(o))))}>×</div>
          </div>
        ))}
      </div>
      <div style={FORM_SX}>
        <select data-testid="supply-contract-audience" aria-label="Open to" style={INPUT_SX} value={audience} onChange={(e) => setAudience(e.target.value as DealAudience)}>
          {(['all', 'allies', 'pilots'] as const).map((a) => <option key={a} value={a}>{AUDIENCE_LABEL[a]}</option>)}
        </select>
        <select data-testid="supply-contract-good" style={INPUT_SX} value={pick ?? ''} onChange={(e) => setGood(e.target.value as GoodId)}>
          {open.map((g) => <option key={g} value={g}>{GOOD_DEFS[g].displayName}</option>)}
        </select>
        <input data-testid="supply-contract-qty" aria-label="Amount" style={NUM_SX} type="number" min={1} max={100000} value={qty} onChange={(e) => setQty(Number(e.target.value))} />
        <span>at</span>
        <input data-testid="supply-contract-price" aria-label="Price each" style={NUM_SX} type="number" min={0} max={1000000} value={price} onChange={(e) => setPrice(Number(e.target.value))} />
        <span>¢ for</span>
        <input data-testid="supply-contract-hours" aria-label="Hours" style={{ ...NUM_SX, width: 34 }} type="number" min={1} max={SUPPLY_MAX_HOURS} value={hours} onChange={(e) => setHours(Number(e.target.value))} />
        <span>h</span>
        <div style={{ ...BTN_SX, opacity: full || pick === undefined || (audience === 'pilots' && chosen.length === 0) ? 0.4 : 1 }} data-testid="supply-contract-post" title={full ? `At most ${MAX_FREIGHT_ORDERS} orders and contracts per dock` : 'Locks the credits until delivered, cancelled or expired'} onClick={post}>{q * p > 0 ? `Post (locks ${q * p}¢)` : 'Post (free)'}</div>
      </div>
      {audience === 'allies' && <div style={{ ...EMPTY_SX, marginTop: 2 }}>Allies: pilots past your allied line on the Factions page.</div>}
      {audience === 'pilots' && (
        <div data-testid="supply-contract-pilots" style={{ ...FORM_SX, maxHeight: 70, overflowY: 'auto' }}>
          {known === null && <span style={EMPTY_SX}>Loading pilots…</span>}
          {known !== null && known.length === 0 && <span style={EMPTY_SX}>No pilots on your Factions page or sensors yet.</span>}
          {known?.map((k) => (
            <label key={k.id} style={{ display: 'flex', gap: 2, alignItems: 'center' }}>
              <input type="checkbox" data-testid="supply-contract-pilot" checked={chosen.includes(k.id)} disabled={!chosen.includes(k.id) && chosen.length >= MAX_DEAL_PILOTS}
                onChange={(e) => setChosen(e.target.checked ? [...chosen, k.id] : chosen.filter((c) => c !== k.id))} />
              {k.name}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
