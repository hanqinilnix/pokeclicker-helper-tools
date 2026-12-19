# PokeClicker Helper

A Tampermonkey / Violentmonkey userscript for [PokeClicker](https://www.pokeclicker.com). Automates the grindy parts by calling the game's own classes rather than clicking the DOM.

Most of it is written with the end game in mind. It assumes the resources a feature spends are effectively free — Underground tool durability that refills faster than it can be spent, Quest Points for Safari runs, dungeon tokens, a farm with berries to spare — and picks whatever is fastest rather than whatever is cheapest. Early on, when those are the things you are short of, it will happily spend them at a bad rate.

## Install

Open the raw bundle and the userscript manager will offer to install it:

```
https://raw.githubusercontent.com/hanqinilnix/pokeclicker-helper-tools/main/pokeclicker-helper.user.js
```

`@grant none` is required and already set — the game's classes are global lexical bindings, unreachable from a sandboxed script.

## What it does

**Dungeon crawler** — a card between the battle view and the town map, shown when you are at or in a dungeon. Three modes:

| Mode | Behaviour |
|---|---|
| Boss rush | straight to the boss, opens nothing |
| All chests | every wanted chest, then the boss |
| All enemies | every enemy, then the boss, opens nothing |

Per-rarity chest table decides which chests are worth collecting and how hard to prioritise each — chests are not free, since every one opened adds 20% of base health to every later enemy and the boss. Runs a set number of attempts; Stop is graceful, finishing the attempt already paid for. Plays a sound when it finishes on its own: all attempts done, a graceful stop landing, or no tokens left to enter. Pathing is a weighted Dijkstra that routes around enemies, and jumps straight to the furthest legally reachable tile instead of retracing explored ground.

**Safari crawler** — controls in the Safari Zone modal, next to Leave. Set how many runs you want and press start, either on the entrance screen or partway through a run you entered by hand. A run already under way is taken over and counts as the first run. It pays each entrance fee itself. When a run ends it reopens the Safari and pays for the next one. It stops when all the runs are done or you run out of Quest Points, and plays a sound either way. While it runs, the same button stops it. If you press Leave partway through a run, it pauses and lets go of the keys. When you go back in, it carries on with the same run.

It walks by holding a direction and turning as it goes, the same way a held arrow key does. It goes for items first, then Pokemon spawned on the map. Grass and water count as 8 ordinary tiles when it plans a route, so it goes around a patch unless the detour is longer than that. With nothing else to go for, it wanders the nearest grass or water, where each step has a 5% chance of an encounter. In a battle it follows the wiki's catch rate table: Razz or Nanab, then a Rock, depending on the Pokemon's catch rate, your Safari level and Magic Ball. After that it throws balls until the Pokemon is caught, flees, or the balls run out. Berries come from the farm inventory. If the berry it needs is not there, it just throws balls.

**Auto Clicker** — click attacks on routes, gyms, dungeons and temporary battles, at the 50ms floor the engine enforces. Battle Frontier is excluded; it has no click attack.

**Battle Frontier auto restart** — starts a fresh run when one ends in a loss. Quitting deliberately is never a restart.

**Hatchery filling** — a button in the breeding modal that queues exactly as many Pokémon as the hatchery and queue will hold, respecting your filters and sort order. The **Auto-fill N slots** toggle skips the queue and the slots hatchery helpers hold: it hatches each egg the moment it is ready and fills the freed slot with your best match at that moment, so top breeders never wait behind a queue.

**Auto mining** — digs the Underground layer at the tools' own durability and click rate. Anything already showing is dug out first: each hit uses whichever of hammer, chisel or bomb takes the most layers off the exposed treasures themselves, so a two-tile item under one hammer beats the chisel's two layers on one tile. Only once nothing is exposed does it look for more, surveying when it can and otherwise bombing, which clears twenty layers a throw against the hammer's nine. The bomb is barred whenever every still-covered tile of some treasure is within its two layers, so the hit that finishes a treasure is always a hammer or chisel and its 7-in-8 destroy chance never applies. Discharges the Cell Battery whenever it is full, and never switches your selected tool. Runs whether the Underground window is open or not; turn the game's own restart arrow on to keep going after a layer is cleared.

**Auto farm** — an Auto tab in the Farm modal. Each goal has its own tab, holding only the choices that goal needs. Below them the layout is drawn as a centred 5x5 grid of fixed square plots before anything is planted, each marked with when its berry goes in, with the buttons under it on the right. Once started it keeps the layout: harvesting and replanting the plots a setup produces from, and leaving alone the plots whose aura is the point until just before they wither, when it picks them — a berry and its Farm Points back, where withering gives nothing — and plants them again. Berries go in on a schedule rather than all at once, each waiting out the difference between its own growing time and the slowest berry in the layout, so the whole setup is ripe together — the thing the wiki's timing tables have you do by hand. A berry you have none of sets no pace. Safe-locked plots are never touched, and nothing is shovelled unless you press *Plant now*.

Start takes a copy of what the tabs say, and the farm keeps to that copy until you stop it. Changing tabs or dropdowns while it runs only chooses what the next Start plants: the grid goes on showing the running farm, and the status says to stop and start again when the tabs now pick something different. *Plant now* acts on the running farm too. The copy is saved with your settings, so a reload carries on with the same run.

*Replant* turns the replanting off: each plot is planted once, picked when it is done, and left empty, and the run ends with a sound when the last one is picked. *Catch wanderers* catches wandering Pokémon as clicking them would, with your own Poké Ball filters choosing the ball — whether or not a goal is running. Both are on unless you turn them off.

It will not start without enough of the berries the setup is built on. Those are the plots it holds rather than harvests — a setup's auras and a mutation's requirements only work once every one of them is filled, and nothing in the layout ever harvests one back. Plots already holding the right berry count towards it, so a setup half planted by hand needs only the rest. The plots it does harvest pay for themselves, so one berry is enough to get those going: a Passho ring needs its fourteen Passho up front, the ten plots inside it need one of the target. Start says what it is short of until you have it.

| Goal | What it does | What you pick |
|---|---|---|
| Farm a berry | plants one berry in every plot it can, harvests it ripe, plants it again | the berry |
| Layout | plants one of the wiki's setups and keeps it | the setup, its formation, and a berry where the setup has room for one |
| Alcremie | grows the berries the Battle Cafe charges for a sweet | the sweet, or every sweet, and spins per sweet |
| Mutation | plants a formation for a berry you have not unlocked | the berry, then one of its formations |

*Farm a berry* is the one to reach for when you just want the farm working: no auras, no schedule, nothing held back. It is the goal a first visit gets. Every berry gives back at least one per harvest, so any berry keeps its own plots going, and one that gives back more spreads to the empty ones. Something quick like Cheri also leaves the farm free to switch to another setup within half a minute.

*Layout* offers the setups from the wiki's Setups page, each in the formations the wiki publishes Farm Simulator codes for: Growth, Harvest, the Wacan-Passho Handoff (pick the Wacan phase to grow, then the Passho phase to harvest), Wandering Pokémon, Roaming Pokémon, Egg Step Gain, EV Gains, Colbur Nonsense and Infinite Farm. A setup is offered once the berries it is built on are unlocked. The codes leave the player's berry out, so the plots they leave empty are where yours goes: the berry to grow faster, the berry to harvest, the berry to grow, the berry to attract wanderers with, or the aura Infinite Farm keeps up — chosen from the berries whose aura reaches beyond the farm, each named by what it does. A parasite attractor gets the formations with Babiri around it; anything else gets the ones without. Growth is Wacan in the eight plots around the berry, optionally with Lum two plots out at the middle of each edge, and Harvest also offers Passho in the eight plots around it. Those are built around the plot the berry is already growing in — so a berry that has only just mutated in, with none in the bag, is grown and harvested where it stands — or the centre when it is not planted yet. The berry you pick is planted straight away; only the setup's own berries are staggered to ripen together.

*Alcremie* reads the Battle Cafe's own price list for the sweet you pick, or for every sweet, multiplies it by the spins you ask for, and works on the berry that will take longest to grow the rest of — not the one you are shortest of, since a thousand Passho are quicker than a hundred Haban. It picks the harvest setup, or the handoff setup for berries that drop half a berry per harvest, and moves on when one is stocked. A berry you have none of — locked, or simply run out — cannot be planted, so it is skipped and named in the status instead; when nothing plantable is left short, it stops and says which berries still are.

*Mutation* offers the berries you have not unlocked and the game would currently let you mutate, then the formations the wiki publishes for the one you pick — 67 formations across 56 berries, decoded from the Farm Simulator code the wiki publishes beside each one. The shaded plots in the preview are the ones the wiki marks as able to mutate. Nothing is harvested until a plot is about to wither, because a requirement only counts while it is ripe. Once the whole formation is ripe, each shaded plot gets one Surprise Mulch — Amaze Mulch when the Surprise runs out — and another as each runs out, until the berry appears; then it stops and plays a sound. Mulch put down earlier would run out before it could do anything. It also stops the moment anything else turns up in the formation — another mutation, or the Starf a shiny wanderer leaves — and the status names it. *Other mutations* in the Mutation tab removes such a berry so the mulch can carry on: harvested if it is ripe, otherwise shovelled, which costs a Berry Shovel; with none left it waits until the berry ripens. It is off unless you turn it on, and with it off the stray berry is left where it is. *Mulch* turns the mulching off altogether; it is on unless you turn it off.

Enigma has no formation on the wiki, because the four berries it wants are different for every player. The game works them out from your trainer id, and so does the helper, by asking the game: Enigma's one formation names your four, north, west, east and south, and lays them around as many plots as fit without one site's berries breaking another's.

**Underground bulk selling** — sell every unlocked item of a value type from the Treasures tab. Sell-locked items are left alone. Diamonds report what actually landed in the wallet, bonuses included.

**Cloud save** — play one save on two computers, through a private GitHub repository of your own. It is free and needs no server. One slot on the save selector is the cloud slot; every other slot stays local.

To set it up, do this on each computer, with the same repository and token:

1. Create a [private repository](https://github.com/new?visibility=private), for example `pokeclicker-save`.
2. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new?name=pokeclicker-save&contents=write&expires_in=366). Choose *Only select repositories* and pick that one, with *Contents* set to *Read and write*.
3. Click the *Not connected* card on the save selector, then enter a name for the computer, the repository and the token.
4. On the first computer, import your save into the cloud slot and open it. It uploads after a minute. On the second, choose *Download and open*.

While you play the cloud slot it uploads every 3 hours, and **Upload now** on the Cloud save card uploads at once. Closing the page does not upload, so press it before you change computers. The text at the bottom of the slot's card says which copy is newer. If the cloud copy is newer, or both have changed, you are asked before the slot opens, and an automatic upload never replaces progress from the other computer.

The slot's ⋮ menu uploads (*Download (to cloud)*), opens, or imports any upload from the past week. It also updates the token and disconnects. The copy a download replaces is kept, so click the card's text and choose *Undo last download* to get it back. The slot opens in one tab at a time.

The token is kept in your browser's localStorage, where any script running on the game's page can read it. That is why it should reach only this one repository. Disconnect removes it from the browser but does not cancel it; delete it on GitHub for that.

The auto clicker, frontier restart and auto mining sit side by side in the Helper card, with a line between them. They work like the Poke Balls filters: right click one (or long press on mobile) to turn it on or off, and one that is off is greyed out. Hover the `?` button on the card to see the hotkeys.

Hotkeys: `J` crawler, `V` safari crawler (only with the Safari Zone open; on the entrance screen it pays and starts), `N` auto clicker, `X` auto mining, `G` fill hatchery.

Your settings are remembered after a reload: the auto clicker, frontier restart, auto mining, auto farm and hatchery auto-fill toggles, the crawler mode, attempt count and chest table, the number of safari runs, and the farm goal with its setup, berry and formation. They are kept in your browser's localStorage, not in your game save. A crawler or safari run that was in progress when you reloaded does not start again.

## Development

```bash
node build.js                                         # rebuild the bundle
node build.js --check                                 # fail if stale
node panel-render.test.js pokeclicker-helper.user.js  # test
```

Edit `src/`, never the bundle. Bump `@version` in `src/header.txt` or managers will not update.

Put a save export in `test/` and the test also runs the farm against it — the newest file there, by modified time. The cloud save checks use it too, with a fake GitHub in place of the real one. Exports are gitignored; nothing in `test/` is ever committed.

## Planned

- **Auto quest completion**
- **Farm formations for the berries the wiki skips** — Yache, Coba, Payapa, Tanga and Hopo have no published formation, so the Mutation goal does not offer them
- **Every mutation, filtered by acquired** — offer the mutations for berries you already have too, not only the ones you have not unlocked, with a filter between acquired and not acquired berries
- **Automatic Wacan-Passho handoff** — switch from the Wacan phase to the Passho phase at the right moment, instead of leaving it to you
