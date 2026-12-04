# Factions and standing

Plan `soft-leaping-truffle` v4, phase F1. Code:
- [src/shared-types/factions.ts](../../src/shared-types/factions.ts): the catalogue, the fixed stance layer, policies;
- [src/shared-types/relations.ts](../../src/shared-types/relations.ts): `relationOf`, which reads them;
- [src/server/economy/EconomyStore.ts](../../src/server/economy/EconomyStore.ts): the standing web, stored and persisted.

## Why

The user, 2026-11-02: "Everything is a faction… every individual player has their own faction, unless they join another one… factions don't have to be powerful or large or own structures", with "a relationship web with every other faction from −100 to 100".

Before F1 there were three NPC "sides" (drones, robots, traders), and reputation was a per-player number for each of them. Region powers, the alien-gate Ancients, minor companies and military bases all need owners that can like or dislike each other, so the model is now general.

## Who is a faction

| Faction | Id | Kind |
|---|---|---|
| Every player | their player id | `player` (a faction of one; joining player factions comes later) |
| Drones, Robots | `drones`, `robots` | `swarm` |
| Traders | `traders` | `guild` |
| Sol Dominion, Verdant Reach, Crimson Expanse, Azure Deep | the region ids (`core`, `verdant-reach`, …) | `power` |
| The Ancients (alien gates) | `ancients` | `ancient` |
| Minor companies and militias (F2) | generated | `minor` |

The fixed list is append-only, because ids are persisted in owner strings and standings. NPC owners are `npc:<factionId>[:<baseId>]`; the three original ids are faction ids, so nothing saved needed migrating.

## Standing: a directional web

- **Directional, −100..100, in 0.1 steps.** Every faction has a view of every other, and the two directions are separate: dodging my toll lowers my view of you, not yours of me.
- **Starts at 0.** NPC factions are neutral toward each other, except for the fixed layer below.
- **Where it lives:**

  | Pair | Stored in |
  |---|---|
  | NPC faction → player | the player's economy row (`rep`, the old reputation) |
  | player → anyone | the player's economy row (`views`) |
  | NPC faction → NPC faction | one `economy_state` record, `standings` |

  Read it with `EconomyStore.standing(from, to)` and change it with `adjustStanding`. Rooms read it through the trade sink (`TradeSink.standing`).
- **Rescale:** the old reputation ran −1000..1000. A row saved before F1 has no `standingScale` marker and is divided by 10 once on load. Every constant (`REP_*`, the truce, the refusal line) was divided by 10 too, so nothing behaves differently.

## The fixed stance layer

`factionStance(a, b)` is what a faction does unprovoked, underneath standing:
- the same faction is friendly;
- the original allegiance table still holds (robots attack everything; drones and robots fight);
- every other pair is neutral, except that robots attack the new factions on sight.

Standing never softens this layer.

## Policies: what standing does

Each faction's `FactionPolicy` maps its view of you to behaviour:

| Field | Meaning | Default |
|---|---|---|
| `hostileBelow` | its turrets and patrols treat you as hostile | never (robots: their truce, 50) |
| `alliedAbove` | you count as allied (gates, cargo, teleporters) | never |
| `refuseTradeBelow` | it won't trade with you | never (traders: −30) |
| `priceSwing` | how far standing moves its prices | 0 (traders: ±15 %) |

The defaults reproduce the pre-faction rules exactly. F3 lets a player edit their own faction's policy.

## In `relationOf`

After the stance table and the hostile-act ledger, `relationOf` applies the **owner's** policy to the owner's view of the actor:
- below `hostileBelow` the actor is hostile;
- above `alliedAbove` a neutral actor is allied;
- a hostile base relation is never softened, and two parties of one faction skip the check.

It's allocation-free, and returns early when the policy can't act on standing, so hot loops (NPC turret target filtering) pay nothing for the default policies. A parity test proves a full standing web with default policies changes no relation.

## The galaxy (F2)

**Control** (`src/core/galaxy/control.ts`, `sectorController`):
- the Sol Dominion holds the whole core region (3 sectors);
- each frontier power holds only its region's heart;
- the other 15 of 21 sectors are **neutral ground**.

A sector's `region` is now geography only. The galaxy map groups territories by the controller (`/galaxy/snapshot` `owner`, null on neutral ground), and the tooltip names the power or says "Neutral ground".

**Minor factions** (`MINOR_FACTIONS` in `factions.ts`):
- `COMPANIES_PER_REGION` per region: one per three open (unheld) sectors, never fewer than 3 (88 on the 281-sector map). The first three per region are the original table (one seed, ids unchanged); the rest are appended from their own seed, specialties dealt in shuffled rounds so each kind is about equally common;
- specialties mining, freight, manufacturer, militia, and `raider`: `RAIDER_BANDS_PER_REGION` bands (10 in all, none in the core), appended last from their own seed. A band owns only its hideout (see Company homes);
- a generated name and a colour. The shown name never gives the type away ("Merrow", not "Merrow Mining Co."): players find out what a company does. The original twelve keep their suffixed ids ("merrow-mining-co"), since ids are saved; the later ones' id is the name;
- generated from fixed seeds, so client and server agree on every id with no registration step.

**Company homes** (`companyHomes.ts`): each company lives in one open sector of its region, spread by farthest-point picking from the region's heart, so the region is shared by many small local companies. `nearbyCompanies(sector, n)` lists the ones living nearest a sector (raider bands only when asked for by specialty). Raider bands are spread in their own pass from the heart, skipping entry sectors and the hub, so their homes (their hideouts, a `hideout` military site) sit far from the capital.

Minor factions don't have to own anything: the core region's minors own no bases, because their power holds the whole region.

**Base owners** (`chooseBaseOwner` in `galaxyBases.ts`, from its own seeded stream, so layouts are unchanged):

| Sector | Owner |
|---|---|
| Controlled | the power; the Traders run its trade hubs |
| Neutral | a weighted pick: the 3 companies living nearest (4× when their specialty fits the role), the region's power (1.5×), the Traders (4× for trade hubs, else 0.5×). An owner already used in the sector is far less likely, so several factions build side by side |

The owner string is `npc:<faction>:<baseId>`, and the inspector names it ("Merrow base"). A region's edge garrison belongs to the militia company living nearest it.

## Standing events and your own policy (F3)

**Events** (`RoomHitStanding.noteStandingHit` in `rooms/features/hitStanding.ts`, called from `SectorRoom.applyDamage`, the one damage choke point):
- When something of faction A hits something owned by faction B (a structure's owner, or a player's ship), B's view of A drops by `STANDING_HIT_DELTA` (−1), at most once per pair per `STANDING_HIT_WINDOW_MS` (15 s).
- At least one side must be a player; NPC-vs-NPC politics come later.
- The attacker's faction is a player, a structure's owner, or an NPC ship's allegiance.
- **Starting a break-in** costs `STANDING_BREAK_IN_DELTA` (−10) with the owner.
- **Trade events** (deals, piracy, robot hits) keep their own deltas.

**Your policy.** A player edits their own faction's policy in the drawer's **Factions** tab (`set_faction_policy`, strict zod; `null` turns a rule off):
- *Your turrets fire on anyone you rate below* −10 / −25 / −50 / −75. A player turret then scans pilots whenever its owner's policy can act on standing, not only after a hostile act.
- *Anyone you rate above this is an ally:* +25 / +50 / +75, so they become `allied` (gates set to "owner + allies" admit them).
- *Your cut of supply contracts delivered in sectors you hold:* None / 2 / 5 / 10 / 15 / 25 / 50 / 100 % (`contractCut`, optional on the wire, no cap; contracts C4). See [economy-and-trade](economy-and-trade.md).

The policy is stored on the player's economy row and resolved once into a cached `FactionPolicy`, so `relationOf` reads it with one Map lookup (`EconomyStore.policyOf`, via `TradeSink.policyOf`).

**The Factions tab** is rebuilt only from `GET /trade/factions?playerId=` (#16):
- every fixed faction, plus any minor faction or player either side has an opinion of;
- each row shows their view of you and yours of them, sorted by how strongly they feel;
- names only, never ids.

**Locks:** `EconomyStore.test.ts` (policy cache and persistence, view rows), `tests/integration/sectorRoom/factionStanding.test.ts` (hit once per window, player vs player, a policy makes a turret fire and stop, the message sets the sender's policy only), `FactionsTab.test.tsx`, `tests/e2e/factions-tab.spec.ts`, `tradeClientWireParity.test.ts`.

## Claimed ship looks (galaxy map step 0a)

A player may claim a unique **look**: a palette colour slot (`PLAYER_LIVERY`, 12) plus a sigil (0..4095). Two factions never share a pair. A player who hasn't claimed keeps the hashed default.

- **One system.** The claims live in `shared-types/factions.ts` beside `NPC_FACTIONS`, and `teamColorOf` / `teamSigilOf` / `teamEdgeOf` read them first (one Map lookup). The sigil seed is `slot << 12 | sigil`, the hash default's layout; the edge comes from the claimed sigil. Ships, and anything else, take a faction's colours only from those three helpers.
- **Reserved.** NPC factions can't claim, and no claim may take an NPC faction's own sigil seed.
- **Server.** `claim_faction_look` (strict zod: slot and sigil in range) → `TradeSink.claimFactionLook` → `EconomyStore.claimLook`, which claims in the registry and, on success only, persists the pair on the player's economy row (`look`). Boot hydrate rebuilds the registry from the rows.
- **Sync to everyone (step 0b).** The claimant always gets `claim_faction_look_result` (`ok`, or `reason` npc / range / taken; a toast). A success is broadcast by `TradeDirector` to every room (`broadcastFactionLook` → `faction_look_claimed`), the same galaxy-wide loop the directors use for `broadcastWorldNotice`. Every welcome carries `factionLooks` (all claims), so a late joiner converges without the broadcast (#16).
- **Client.** The welcome applies `factionLooks` with `setFactionLooks`; `faction_look_claimed` claims locally (`net/factionLookSync.ts`); the `GET /trade/factions` reply's `looks` resyncs too. `ownerLivery` drops its per-owner cache when `factionLookVersion()` changes, so a claim repaints that faction's ships.
- **Renderer worker.** The worker has its own copy of the registry. `WorkerRendererClient.update` posts `SET_FACTION_LOOKS` (every claim) before the frame's mirror whenever the main thread's `factionLookVersion()` has moved, and `renderer.worker.ts` applies it with `setFactionLooks`.
- **Picker (step 0c).** `FactionLookPicker` is the whole of its own drawer tab, Ship look (`ShipLookTab`, id `look`; it polls `GET /trade/factions` only while shown, for the known players): 12 colour swatches, a grid of free sigils, a preview of four hulls (the player's own kind plus a small-to-large ladder, `previewKinds`) forged in the picked pair (`render/art/shipLookPreview.ts`, the real `forgeShip` livery path, dynamic-imported) beside a large copy of the sigil in that colour (the tiles' generator), and "Wear this look" (`sendClaimFactionLook`; the verdict is the 0b toast; the tab refetches).
- **Uniqueness is by what players SEE** (`render/art/sigilChoices.ts`). Many sigil numbers draw the same emblem, so a slot's 4096 sigils are grouped by design signature (layout, fold where it shows, spokes, glyph), then signatures whose 32×32 bitmaps (`sigilCoverage`) differ in at most `SAME_EMBLEM_TEXELS` (16) texels merge: ~90–95 emblems per slot, built lazily per viewed slot (~25 ms each on desktop). A choice is hidden when its emblem in that colour is already worn by a claim, by a known player's hash default (the Factions rows, no new query) or by an NPC faction.
- **Server side of uniqueness.** `EconomyStore.claimLook` also refuses (`taken`) the exact pair that another hydrated player row wears as its unclaimed hash default. Visual sameness is client-only (the sigil generator is client art), and a later new player's hash default can still land on a claimed pair.

**Locks:** `factions.livery.test.ts` (registry), `factionMessages.test.ts` (schemas + replies), `EconomyStore.test.ts` (persist + hydrate), `factionStanding.test.ts` (a taken pair is refused; verdict, broadcast and welcome), `shipSpriteUpdater.livery.test.ts` (a claim repaints a cached owner), `factionLookSync.test.ts` (A's claim changes B's livery on the main thread and through the worker post), `protocol.test.ts` (SET_FACTION_LOOKS clones), `sigilChoices.test.ts` (no two listed sigils render alike; taken looks and same-emblem twins hidden), `ShipLookTab.test.tsx` (picker lists, marks current, claims).

## Next

- **Military bases (M):** these fill in power and militia patrols.
- **Teleporter tolls (T4):** these use the same standing and policy.

## Client rules in detail

Moved verbatim from `src/client/CLAUDE.md`, which keeps the short form of each rule and points here.

### Patrol ships (plan soft-leaping-truffle v4, M2)

- `drones[].fac` (a garrison patrol's faction) is decoded once onto `SwarmRenderState.faction` (`applyDroneMountAngles`) and kept; `swarmSpriteUpdater` tints the ship with `npcFactionDef(fac).color` at its ONE tint site (the damage-flash branch: flash wins, else faction, else white). Setting the tint anywhere earlier in the pass is wiped by that reset (2026-11-03 bug). Locks: `snapshotRemoteSync.charging.test.ts`, `swarmSpriteUpdater.factionTint.test.ts`.

### Factions tab (plan soft-leaping-truffle v4, F3)

- `layout/Drawer/tabs/FactionsTab.tsx` is rebuilt ONLY from `GET /trade/factions` (#16), polled only while `selectDrawerTabShown('factions')`.
- The policy selects send `set_faction_policy` (`sendSetFactionPolicy`) and refetch.
- Rows show names, never ids. Standing labels come from the shared `standingLabel` scale (−100..100).
- Locks: `FactionsTab.test.tsx`, `tests/e2e/factions-tab.spec.ts`.

## Server implementation notes

> Moved from `src/server/CLAUDE.md`. The short rules stay there; this is the detail.

- **One rule for hits:** `applyDamage` → `noteStandingHit` lowers the victim faction's view of the attacker's faction once per pair per window (`STANDING_HIT_*`). Victims are structures (their owner) and player ships, with at least one player side. Steady state is nested Map lookups only (#14). Break-ins cost `STANDING_BREAK_IN_DELTA`. Don't add standing deltas elsewhere without a reason; trade keeps its own (`REP_*`).
- **Player policy:** `set_faction_policy` → `TradeSink.setPlayerPolicy` → `EconomyStore` (persisted on the player row, cached as a `FactionPolicy`). The room's `relationCtx.policyOf` reads it.
- **Player turrets** scan pilots when there are hostile acts OR their owner's policy can act on standing (`policyActsOnStanding`).
- Lock: `tests/integration/sectorRoom/factionStanding.test.ts`. Story: [docs/architecture/factions.md](../architecture/factions.md).
