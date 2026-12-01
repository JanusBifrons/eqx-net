/**
 * The Contacts right panel (UI language plan A4, job U2-3): an EVE-style table
 * of what you can lock, for picking far targets without zooming out (owner,
 * 2026-11-10: "lock and pick targets like you do in Eve where you're reduced
 * to a list view like you use when you warp to"). Columns (owner, 2026-11-22,
 * slimmed): Name (kind icon), Type (an icon), Faction (a badge in the
 * faction's colour), Distance. No Stance column (the row colour says it) and
 * no Lock column (the active group's lock washes the row).
 * Every header taps to sort (the tapped column becomes the primary key, the
 * previous one the tie-break: `tapContactSort`); default nearest first. Row
 * text is the stance colour (hostile red, friendly green, neutral the normal
 * ink). Paged (`CONTACTS_PAGE_SIZE`; EqxTable's arrow + page-number pager);
 * the filter button shows Type / Stance / Faction filters.
 *
 * Opened by the rail's Contacts item (every control mode) or the O key
 * (`input/MouseLock.ts`): `rightPanel = 'contacts'`. ✕ and Esc clear the flag.
 *
 * Tap a row: SELECT it, never lock it (owner: "it's never tap to lock").
 * The renderer focuses the entity exactly as a map tap does
 * (`IFleetView.focusEntity`, key → pick id via `contactFocusTarget`) and the
 * panel closes, so the left strip shows its icons (Details to inspect, Lock
 * to lock). Lock state rides the row's data attributes only.
 *
 * Data: the render mirror polled at 4 Hz while open (the TeleporterPanel /
 * warp picker pattern), re-rendering only when what's shown changes
 * (`contactsSignature`). Sort, filters and page are local component state
 * (they survive the refresh); only the `rightPanel` flag lives in Zustand (#2).
 */
import { memo, useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  EQX_PANEL_SIZE, EqxDropdown, EqxIcon, EqxIconButton, EqxListRow, EqxPanel, EqxSegmented, EqxTable,
  type EqxTableColumn,
} from '../../ui/index.js';
import { useUIStore } from '../state/store';
import { getGameClient } from '../net/clientSingleton';
import type { IFleetView } from '@core/contracts/render/IFleetView';
import { contactFocusTarget } from '../components/contactFocus';
import { ENTITY_VISUALS, entityBadgePolygon, type EntityKind } from '../render/entityVisuals';
import { groupColourHex } from '../hud/groupColours';
import { cssHex } from '../components/sectorPanelParts';
import { HUD } from '../hud/tokens';
import {
  CONTACTS_PAGE_SIZE, CONTACT_STANCE_LABEL, STANCE_COLOUR, CONTACT_TYPE_LABEL, DEFAULT_CONTACT_SORT, NO_CONTACT_FILTER,
  buildContactRows, contactFactions, contactsSignature, factionInitials, filterContacts, formatContactKm,
  sortContacts, tapContactSort,
  type ContactFilter, type ContactRow, type ContactSort, type ContactSortKey, type ContactStance,
  type ContactType, type GroupReach,
} from '../components/contactRows';

const POLL_MS = 250;
const ALL = 'all';
const FACTION_PREFIX = 'f:';


const TYPE_OPTIONS = [
  { id: ALL, label: 'All' },
  { id: 'ship', label: CONTACT_TYPE_LABEL.ship },
  { id: 'structure', label: CONTACT_TYPE_LABEL.structure },
] as const;
const STANCE_OPTIONS = [
  { id: ALL, label: 'All' },
  { id: 'hostile', label: CONTACT_STANCE_LABEL.hostile },
  { id: 'neutral', label: CONTACT_STANCE_LABEL.neutral },
  { id: 'friendly', label: CONTACT_STANCE_LABEL.friendly },
] as const;

const BODY_STYLE: CSSProperties = { display: 'flex', flexDirection: 'column', gap: HUD.panel.bodyGap, minWidth: 0 };
const HEAD_STYLE: CSSProperties = { display: 'flex', alignItems: 'center', gap: HUD.panel.rowGap, minWidth: 0 };
const GROW_STYLE: CSSProperties = { flex: 1, minWidth: 0 };
const NAME_STYLE: CSSProperties = { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 };
const NAME_TEXT_STYLE: CSSProperties = { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' };
const ICON_CELL_STYLE: CSSProperties = { display: 'flex', alignItems: 'center', minWidth: 0 };
/** The faction badge: a filled disc in the faction's colour with its initials
 *  (factions have no emblem the UI can draw; the warp briefing's owner dot is
 *  the same idea). */
const BADGE_STYLE: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none',
  width: 18, height: 18, borderRadius: '50%', color: HUD.color.onAccent,
  fontFamily: HUD.font.label, fontSize: 8, fontWeight: 700, lineHeight: 1, letterSpacing: 0,
};
const ICON_STYLE: CSSProperties = { display: 'block', flex: 'none' };
const REACH_STYLE: CSSProperties = { marginRight: 3 };
/** Sensors S1b chip (SEEN / FADING Ns): the badge's type, outlined. */
const SENSOR_CHIP_STYLE: CSSProperties = {
  flex: 'none', padding: '1px 3px', borderRadius: 3, border: `1px solid ${HUD.color.edge2}`,
  color: HUD.color.inkDim, fontFamily: HUD.font.label, fontSize: 8, fontWeight: 700, lineHeight: 1,
};

/** Column widths, px (a ~305 px table body on a phone held sideways: 36vw of
 *  915, minus padding). Type and Faction are icons, sized to their header
 *  words; Name takes the rest. */
const COL_W = { type: 34, faction: 48, dist: 50 } as const;

/** The kind icon: the shared visual-language shape, no count, tinted by the
 *  row's stance (neutral reads the normal ink, never the far-icon amber). */
function KindIcon({ kind, color }: { kind: EntityKind; color: string }): JSX.Element {
  const v = ENTITY_VISUALS[kind];
  const pts = entityBadgePolygon(v.shape, 4.5);
  let points = '';
  for (let i = 0; i < pts.length; i += 2) points += `${pts[i]},${pts[i + 1]} `;
  return (
    <svg width={10} height={10} viewBox="-5 -5 10 10" style={ICON_STYLE} aria-hidden>
      <polygon points={points.trim()} fill={color} />
    </svg>
  );
}

interface View { rows: ContactRow[]; sig: string }

/** All contacts (unsorted, unfiltered) and their signature. */
function poll(activeGroupId: string | null, groupIds: ReadonlyArray<string>): View {
  const c = getGameClient();
  if (!c) return { rows: [], sig: '' };
  const reaches: GroupReach[] = groupIds.map((id) => ({ id, reach: c.fcGroupReach(id) }));
  const rows = buildContactRows(c.mirror, activeGroupId, reaches);
  return { rows, sig: contactsSignature(rows) };
}

/** The renderer seam a row tap focuses through (App's renderer ref). */
export interface ContactsPanelProps {
  rendererRef?: { readonly current: Pick<IFleetView, 'focusEntity'> | null };
}

export const ContactsPanel = memo(function ContactsPanel({ rendererRef }: ContactsPanelProps): JSX.Element {
  const open = useUIStore((s) => s.rightPanel === 'contacts');
  const setRightPanel = useUIStore((s) => s.setRightPanel);
  const groups = useUIStore((s) => s.fcGroups);
  const activeGroupId = useUIStore((s) => s.activeGroupId);
  const [view, setView] = useState<View>({ rows: [], sig: '' });
  const [sort, setSort] = useState<ContactSort>(DEFAULT_CONTACT_SORT);
  const [filter, setFilter] = useState<ContactFilter>(NO_CONTACT_FILTER);
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(0);
  const onClose = useCallback(() => setRightPanel(null), [setRightPanel]);

  useEffect(() => {
    if (!open) return undefined;
    const ids = groups.map((g) => g.id);
    const tick = (): void => {
      const next = poll(activeGroupId, ids);
      setView((prev) => (prev.sig === next.sig ? prev : next));
    };
    tick();
    const h = window.setInterval(tick, POLL_MS);
    return () => window.clearInterval(h);
  }, [open, groups, activeGroupId]);

  const shown = useMemo(() => sortContacts(filterContacts(view.rows, filter), sort), [view, filter, sort]);
  const factions = useMemo(() => contactFactions(view.rows), [view]);

  const activeIdx = groups.findIndex((g) => g.id === activeGroupId);
  const activeName = activeIdx >= 0 ? groups[activeIdx]!.name : '';

  const onRow = (r: ContactRow): void => {
    const c = getGameClient();
    const target = c ? contactFocusTarget(r.key, r.type, c.mirror) : null;
    if (target === null) return;
    rendererRef?.current?.focusEntity(target.id, target.kind);
    setRightPanel(null); // show the left strip and the entity
  };
  const onSort = (id: string): void => { setSort((s) => tapContactSort(s, id as ContactSortKey)); setPage(0); };
  const patchFilter = (p: Partial<ContactFilter>): void => { setFilter((f) => ({ ...f, ...p })); setPage(0); };
  const filtersOn = filter.type !== null || filter.faction !== null || filter.stance !== null;
  const columns = contactColumns(activeIdx);
  const primary = sort[0] ?? null;

  return (
    <EqxPanel
      open={open}
      onClose={onClose}
      // The test id goes on the Paper: the persistent Drawer root is zero-size.
      testId="contacts-panel-root"
      paperAttrs={{ 'data-testid': 'contacts-panel', 'data-count': String(shown.length) }}
      closeTestId="contacts-panel-close"
      title="Contacts"
      size={EQX_PANEL_SIZE}
      closeOnEscape
    >
      <div style={BODY_STYLE}>
        <div style={HEAD_STYLE}>
          <div style={GROW_STYLE}>
            <EqxListRow primary="Tap a contact to select it"
              side={activeName ? <span style={{ color: groupColourHex(activeIdx) }}>{activeName}</span> : undefined}
              data-testid="contacts-group" />
          </div>
          <EqxIconButton icon={<EqxIcon name="filter" />} tooltip={showFilters ? 'Hide filters' : 'Filters'}
            active={showFilters || filtersOn} onClick={() => setShowFilters((v) => !v)}
            data-testid="contacts-filters-toggle" data-state={showFilters ? 'open' : 'closed'} />
        </div>
        {showFilters && (
          <div style={BODY_STYLE} data-testid="contacts-filters">
            <EqxSegmented options={TYPE_OPTIONS} value={filter.type ?? ALL} label="Type"
              onChange={(id) => patchFilter({ type: id === ALL ? null : (id as ContactType) })}
              data-testid="contacts-filter-type" />
            <EqxSegmented options={STANCE_OPTIONS} value={filter.stance ?? ALL} label="Stance"
              onChange={(id) => patchFilter({ stance: id === ALL ? null : (id as ContactStance) })}
              data-testid="contacts-filter-stance" />
            <EqxDropdown label="Faction"
              options={[{ id: ALL, label: 'All factions' }, ...factionOptions(factions, filter.faction)]}
              value={filter.faction === null ? ALL : FACTION_PREFIX + filter.faction}
              onChange={(id) => patchFilter({ faction: id === null || id === ALL ? null : id.slice(FACTION_PREFIX.length) })}
              data-testid="contacts-filter-faction" />
          </div>
        )}
        <EqxTable
          columns={columns}
          rows={shown}
          rowKey={(r) => r.key}
          label="Contacts"
          sort={primary === null ? null : { id: primary.key, dir: primary.dir }}
          onSort={onSort}
          onRowTap={onRow}
          rowLabel={(r) => `${r.name}, ${r.faction}`}
          rowColor={(r) => STANCE_COLOUR[r.stance]}
          rowDim={(r) => !r.inAnyReach}
          rowSelected={(r) => r.activeLock !== null}
          rowTestId={(r) => `contact-row-${r.key}`}
          rowDataAttrs={rowAttrs}
          pageSize={CONTACTS_PAGE_SIZE}
          page={page}
          onPageChange={setPage}
          empty={<span data-testid="contacts-empty">{view.rows.length === 0 ? 'Nothing to lock nearby' : 'No contacts match the filters'}</span>}
          data-testid="contacts-list"
        />
      </div>
    </EqxPanel>
  );
});

/** Faction filter options; a chosen faction that left stays listed. */
function factionOptions(factions: ReadonlyArray<string>, chosen: string | null): { id: string; label: string }[] {
  const names = chosen !== null && !factions.includes(chosen) ? [...factions, chosen] : factions;
  return names.map((f) => ({ id: FACTION_PREFIX + f, label: f }));
}

function rowAttrs(r: ContactRow): Record<string, string | number> {
  const lock = r.lock;
  return {
    key: r.key,
    kind: r.icon,
    type: r.type,
    faction: r.faction,
    stance: r.stance,
    lock: lock === null ? 'none' : lock.stage === 2 ? 'locked' : 'acquiring',
    'lock-group': lock?.groupId ?? '',
    'in-reach': r.inActiveReach ? 'active' : r.inAnyReach ? 'any' : 'none',
    'locking-you': r.lockingYou,
    sensor: r.sensor ?? 'none',
  };
}

function contactColumns(activeIdx: number): EqxTableColumn<ContactRow>[] {
  const reachCol = activeIdx >= 0 ? groupColourHex(activeIdx) : HUD.color.inkDim;
  return [
    { id: 'name', label: 'Name', cell: (r) => <NameCell r={r} /> },
    {
      id: 'type', label: 'Type', width: COL_W.type,
      cell: (r) => (
        <span style={ICON_CELL_STYLE} title={CONTACT_TYPE_LABEL[r.type]}>
          <EqxIcon name={r.type} size="small" title={CONTACT_TYPE_LABEL[r.type]} />
        </span>
      ),
    },
    { id: 'faction', label: 'Faction', width: COL_W.faction, cell: (r) => <FactionBadge r={r} /> },
    {
      id: 'dist', label: 'Dist', width: COL_W.dist, alignRight: true, numeric: true,
      cell: (r) => {
        const mark = r.inActiveReach ? '●' : r.inAnyReach ? '○' : '·';
        const title = r.inActiveReach ? 'in fire range of the active group' : r.inAnyReach ? 'in fire range of another group' : 'out of fire range (still lockable)';
        return (
          <>
            <span title={title} style={{ ...REACH_STYLE, color: r.inActiveReach ? reachCol : HUD.color.inkDim }}>{mark}</span>
            {formatContactKm(r.dist)}
          </>
        );
      },
    },
  ];
}

function NameCell({ r }: { r: ContactRow }): JSX.Element {
  return (
    <span style={NAME_STYLE}>
      <KindIcon kind={r.icon} color={STANCE_COLOUR[r.stance]} />
      <span style={NAME_TEXT_STYLE}>{r.name}</span>
      {r.sensor !== null && <span style={SENSOR_CHIP_STYLE} data-testid="contact-sensor">{r.sensor}</span>}
    </span>
  );
}

/** The faction as a badge in its colour, named by title / aria-label. */
function FactionBadge({ r }: { r: ContactRow }): JSX.Element {
  return (
    <span role="img" aria-label={r.faction} title={r.faction} data-testid="contact-faction"
      style={{ ...BADGE_STYLE, background: cssHex(r.factionColor) }}>
      {factionInitials(r.faction)}
    </span>
  );
}
