# Weapon groups and target locking (Fire Control)
- **In-range brackets:** while Tactical is on round a pilot ship, every hostile ship (`isHostileToLocal`; never neutrals or other pilots) that at least one gun group can hit right now gets four small corner brackets in the colour of the longest-reach group that can. "Can hit" is the turrets' own engage test, `turretCanEngage` (`core/combat/turretLockPick.ts`: from each mount, within its gun's reach of the target's hit shape AND inside its swing), the one fire control shares locks out by, so a hostile in a blind spot gets none. A target you lock or are locking keeps its lock ring instead. Look: 1 device px, alpha 0.6, 6 px arms, box half-size = hull radius on screen + 4 px (at least 14 px), all screen-constant (`TACTICAL_BRACKET_LOOK`). `render/tacticalBrackets.ts`, drawn by `AimFeedbackRenderer.updateTactical` into the aim layer (under the lock marks).

Status: **how the game works for every player** (user decision 2026-11-09:
"Shooting only happens if you lock a target, and that's a universal rule").
The Fire Control HUD is the only HUD; the `?ui=` switch, the legacy HUD and the
auto-fire toggle are gone. NPC drones must lock players too; NPC capitals' turrets
and structure turrets follow in a later PR (1d).

## The idea

There is no manual fire. Every **weapon group** fires only at a target it has
**locked**, and every NPC has to lock you before it can shoot you. Locking is a
short, visible commitment that both sides can see building.

A ship's weapon slots are its groups (gunship: **Fore** and **Aft**; missile
frigate: **Missiles** and **PD**; crossguard: **Port** and **Starboard**;
capitals: **Main**, **Sec** and **AA**). Activated latent mounts form a **Wing**
group. Each group has its own colour, used on its chip, its target brackets and
its firing line, so you can see what's shooting what.

## Locking

**Lock time** is worked out on the server from the shooter's sensors and the
weapon's tracking against the target's size, crossing speed and range
(`lockSeconds`, tuning in `shared-types/combat/lockProfile.ts`). A matched pair
takes about 1.5 s. Big guns barely track a small, fast ship, so a battleship's
main guns effectively can't lock a fighter; its AA can.

**Lock range: your longest gun.** You can lock out to the reach of your own
longest weapon (hull to hull, as the contact list shows distance): a fighter's
laser about 1.4 km (a capital's AA about 3 km), a battleship's 16" guns about 39 km. Base guns follow the
same rule with their own gun. The farther the target, the slower the lock.
Past your lock range nothing locks, and a lock you hold breaks a moment after
the target moves out. Firing also needs the
target in your guns' range. An AUTO group lets go of its own pick once it
leaves firing range and finds a new one. A lock that can't progress (the
target is too small or fast for the guns) shows CAN'T TRACK.

**Your side must see it (sensors rooms).** Where sensors are on (the sandbox
and battle rooms), you can only lock something your side sees now or saw a
moment ago (SEEN or FADING in Contacts). A lock still building fails if the
target is lost; a finished lock is a sensor of its own: it keeps the target
seen for your whole side until it breaks. Rocks, pods and wreck pieces are
always lockable. AI pilots, wingmen and turrets follow the same rule for
their own side. How it works: [sensors](../architecture/sensors.md#locks).

There are two ways to lock:

1. **The lock line (manual).** Drag your right thumb (touch) or hold the left
   mouse button (desktop). A dashed line leaves your ship and the target nearest
   it gets a white ring. **Keep the line on the target** and the active group's
   lock builds. Slide off it, or let go before it finishes, and the lock
   **drains back to 0** ("LOSING LOCK") and drops. Bring the line back before it
   empties and it carries on. Once it reads LOCKED you can let go.
2. **Hands-off.** Tap a ship or a rock to open its info box and press
   **LOCK · FORE** (the active group). It locks on its own (a rock with no
   failsafe ring, as below); scrap and wreck pieces can't be tapped, so they
   lock only with the lock line; the button becomes **CANCEL LOCK** while
   it runs and **UNLOCK** once locked.

**AUTO groups** pick their own hostile target, only from targets inside the
group's arc (a rear turret never takes a ship dead ahead). **MAN groups** never
pick for themselves; hold the group's chip to fire it.

**Neutrals and allies** can be locked too, but a yellow **failsafe** ring runs
first (1.75× as long). Let go of it and nothing happens. Finish it and you have
committed a hostile act; the normal red lock then runs.

**Rocks, scrap and wrecks** can be locked as well (for mining lasers and
tractors). Locking them is never hostile: no failsafe ring, nobody is alerted.
The lock line only takes them when no ship or structure is under it, and AUTO
groups and missiles never pick them for themselves. The one exception follows
your own lock: an idle AUTO tractor group joins a rock or wreck another of your
groups has LOCKED, taking a cut piece it can pull, so locking the mining laser
alone still brings the rock in
([mining](mining-and-salvage.md#the-factory-line-small-pieces-go-straight-into-the-hold)).

## Firing

A group fires at its LOCKED target when it is AUTO (or its chip is held in MAN)
**and a barrel of the group actually points at the target**. A turret that can't
turn far enough (the target is outside its arc) never fires. Fixed guns need the
nose on the target.

## Being locked

- **Top band:** "⚠ FIGHTER ×2 HAVE YOU LOCKED" (flashing) and
  "+ Heavy LOCKING ON YOU 60%". Names come from the ship kind, never an id.
- **On your ship:** a red arc on a ring around you, facing each ship that is
  locking you, narrowing as its lock builds. Once it has you, a solid red caret
  points at it and the ship gets a pulsing red diamond.

## Controls

| | Touch (landscape) | Desktop |
|---|---|---|
| Move | Left thumb floating stick | WASD |
| Lock (manual) | Right thumb: hold the lock line on a ship | Hold LMB on a ship |
| Lock (hands-off) | Tap ship or rock → LOCK | Click ship or rock → LOCK, or **T** |
| Pick group | Tap its chip | **1–9** (they pick buildings while the Build sidebar is open) |
| AUTO / MAN | The chip's pill | **Shift + 1–9** |
| Fire a MAN group | Hold its chip | Hold its chip |
| Drop a group's locks | × beside the chip | **X** |
| Boost | BOOST | RMB |
| Zoom | Pinch anywhere, even on the sticks | Mouse wheel |

Two fingers placed together (within 150 ms, `PINCH_WINDOW_MS` in
`hud/stickPinch.ts`) are a pinch, not two sticks: neither stick moves or
locks, and both fingers go to the camera's own pinch-zoom. A thumb added
later (fly, then lock) still drives its stick.

A quick tap on a stick zone (under 260 ms, under 10 px, `isTap`) is a tap on
the world, not a stick nudge: `forwardTapToWorld` hands it to the canvas, so
"tap a ship" and a capital's "tap to set course" work anywhere on screen.

## Try it

`/?room=fc-duel&startHostile=1&shipKind=gunship` is a 1v3: two fighters and a
heavy wait ahead. Drop `startHostile=1` and use `room=feel-test` to try the
failsafe on neutral drones. Locking a player always runs the failsafe (there is
no PvP flag: the slower failsafe, logged as a hostile act, guards against
locking a friend by accident).

Internals: [docs/architecture/fire-control.md](../architecture/fire-control.md).
