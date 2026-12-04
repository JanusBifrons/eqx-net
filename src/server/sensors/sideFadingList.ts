/**
 * Sensors S7f: each side's FADING ships with their last-seen spots, for the
 * AI pilots on Hunt (`view.fadingContacts`, `modes/searchMode.ts`). Guide:
 * docs/architecture/sensors.md "S7f search where last seen".
 *
 * Once per side per beat, lazily: the first hunter of a side to ask on a beat
 * builds that side's list from `SensorPicture.forEachContact` plus the S7d
 * spot (`lastKnownInto`, the client ghost's exact spot, radar contacts too);
 * every other pilot of the side reads the same list that beat. A side with no
 * hunter never asks, so its list is never built (the `sensorWireCache`
 * pattern). Pooled: the entries are reused objects, the list a reused array
 * (#14: the only growth is a new side, or a longer list).
 *
 * Only ships go in (drones and pilot hulls, as `resolve` names them): a
 * structure's spot is the side memory's (B2), and a base cluster is no ship.
 * The list holds every FADING ship; each brain judges which are its foes.
 */
import { SENSOR_FADING, type SensorState } from '../../shared-types/sensors/spotting.js';
import type { AiFadingContact, AiFadingList } from '../../core/contracts/IAiBehaviour.js';
import type { ContactSink, SensorPicture } from './SensorPicture.js';

/** A FADING picture id → the ship's allegiance and owner; false when it is
 *  not a ship (a structure, a cluster, gone). */
export interface FadingShipResolver {
  shipOf(id: string, out: { allegiance: string; ownerId: string | null }): boolean;
}

type Entry = { -readonly [K in keyof AiFadingContact]: AiFadingContact[K] };

interface SideList { beat: number; items: Entry[]; out: { beat: number; items: Entry[] } }

export class SideFadingList implements ContactSink {
  /** Lists built (running total; a test and the scene counters read it). */
  builds = 0;
  private readonly sides = new Map<string, SideList>();
  private building: SideList | null = null;
  private buildingSide = '';
  private n = 0;
  private readonly ship = { allegiance: '', ownerId: null as string | null };
  private readonly spot = { x: 0, y: 0 };

  constructor(private readonly picture: SensorPicture, private readonly resolve: FadingShipResolver) {}

  /** `side`'s FADING ships this beat (built on the first call of the beat);
   *  undefined before the first beat. Read it at once: it is reused. */
  listFor(side: string): AiFadingList | undefined {
    const beat = this.picture.beat;
    if (beat === 0) return undefined;
    let list = this.sides.get(side);
    if (list === undefined) {
      const items: Entry[] = [];
      list = { beat: -1, items, out: { beat: -1, items } };
      this.sides.set(side, list);
    }
    if (list.beat !== beat) {
      list.beat = beat;
      list.out.beat = beat;
      this.builds++;
      this.building = list;
      this.buildingSide = side;
      this.n = 0;
      this.picture.forEachContact(side, this);
      this.building = null;
      list.items.length = this.n;
    }
    return list.out;
  }

  /** ContactSink: a FADING ship with a known spot joins the list. */
  contact(id: string, state: SensorState, ageSec: number): void {
    if (state !== SENSOR_FADING) return;
    const ship = this.ship, spot = this.spot;
    if (!this.resolve.shipOf(id, ship) || !this.picture.lastKnownInto(this.buildingSide, id, spot)) return;
    const items = this.building!.items;
    let e = items[this.n];
    if (e === undefined) {
      e = { id: '', x: 0, y: 0, ageSec: 0, allegiance: '', ownerId: null };
      items[this.n] = e;
    }
    e.id = id; e.x = spot.x; e.y = spot.y; e.ageSec = ageSec;
    e.allegiance = ship.allegiance; e.ownerId = ship.ownerId;
    this.n++;
  }
}
