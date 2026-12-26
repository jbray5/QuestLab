# The Immersive Table — user guide

The immersive table is the room your players are in: a built 3D scene of the
active map, lit by its own torches and weather, with a walking figure for every
token. It is a second view of the same table the HUD drives — nothing is set
up in it, and the only thing that can be changed from it is where a character
stands on their own turn (see **Moving a figure**). Put it on the TV (or send
remote players the link) and run the session from the HUD as you already do.

## Opening it

- **From the HUD:** the **🏰 Immersive** button in the top bar (beside 3D Board)
  opens the view for that session in a new tab. Drag the tab to the TV and press
  F11 for full screen.
- **By link:** `https://quest-lab-tau.vercel.app/table/<session id>/engine`. It is the
  same capability link as the Table View — anyone with it can watch, no sign-in.
  Remote players can open it themselves rather than watch a screen share.
- **A map on its own:** `https://quest-lab-tau.vercel.app/engine/spike?map=beach`
  (`restwater`, `abode`, `tavern`) — for looking at a room without a session.

## What it shows, and what drives it

Everything comes from the HUD's **LIVE** and **MAPS** tabs:

| On the TV | You do this in the HUD |
|---|---|
| The room — walls, furniture, pools, torches | **MAPS** → pick the map. Maps the engine has scene data for render as built rooms: Restwater, Sorrel's abode, **Margarita-shire — the beach bar (Day)** and **(Night)**, and Session 8's three — **Candlestair Shrine (Day)**, **Palace Inner Court (Day)** and **Royal Throne Room (Day)**. In those three the Czepeku painting stays the floor (its stairs, mosaics, carpets and statues are the art) and everything that stands is built on it: walls, colonnades, banners, fountains with water, the rotunda, candles up the stair, braziers at the throne room's side doors. Any other map renders as its picture, lit, with figures on it. |
| A crown on Titania; ears on Dame Goldenrod | Any token whose name says *Titania* or *queen* wears a gold circlet; *Goldenrod*, *harengon*, *hare* or *rabbit* gets a harengon's ears. They ride the head whatever model the token carries. |
| Real flames on torches and candles | Nothing to do — every flame is a shader now, and each torch's light flickers with it. |
| Titania on her throne, her knights and Dame Goldenrod about her | Nothing to do — the Royal Throne Room has its court built in: the queen seated on the dais, two knights at its foot, two at the mosaic, two at the lower steps, the liaison at her hand. They are scenery and never fight. To fight the court, add its stat blocks to the encounter instead; the figures are the same. |
| "Large", "WIS 24", "hears music" under a figure | On the LIVE tab, **States**: pick a size (Tiny to Huge) and type short labels, comma separated. They stick for the whole session, in and out of combat, and they show to the players — so write what the room should read. |
| A stag that walks and falls | The **Black-eyed Stag** stat block carries a four-legged figure with its own gait; drop it in an encounter and it walks, staggers when hit, and goes down. Any model that brings its own clips plays them now, whatever its skeleton. |
| Only a few maps in the MAPS tab | That is tonight's **shelf**: the maps this session keeps to hand. Staging a map puts it there; ✕ on a card takes it off; **＋ From the library** lists every other map in the campaign to pull onto the shelf. The library itself is untouched. |
| A figure walks to a new spot | Drag its token on the LIVE map. Figures walk in a straight line; place tokens where they should *stand*. |
| The camera glides to whoever's turn it is | Start the fight (**ROLL INIT**), then **END TURN**. It only follows a running fight. |
| A ring under a figure glows | That's the active combatant. Grey ring = defeated. |
| A hidden trapdoor appears | **🚪 Reveal …** under the LIVE map, on a map that has one (Restwater's hatch). **⬇ Take the party to …** then moves everyone through. |
| The dark closes in and only revealed ground is lit | **☐ Fog** on the LIVE tab, then **👁 Reveal** and tap the map to open a circle. **Hide** and tap covers that spot again (Plan 133); the fog-area chips under the map show or hide a named area with one tap; **Hide all** takes every reveal back. The party is always shown; foes and markers only where revealed. |
| Weather in the air; the light dims | The weather preset and the 🌙 darkness slider (top right of the LIVE tab). |
| A title lands over the table | The **🎬** box under the LIVE map — type, Enter. ✕ takes it down. |
| A ripple on the floor | **◎ Ping** and tap the map. |
| A number floats up and the figure flinches | Apply damage or healing on a combatant. |
| The attacker swings, or a bolt flies and bursts | Apply damage **while a fight is running**: whoever's turn it is strikes the one you hit, and the one hit turns to face them. Adjacent = a lunge and a chop; apart = an arrow, or a spell bolt in the damage type's colour — so **move the attacker's token next to the target first** if it is a melee attack. **NEXT HIT** chips under the tracker's buttons pick the type (⚔ weapon, 🔥 fire, ❄ cold …); it stays until you change it. Under each PC's spell slots on their HUD card, **Cast** lists the spells they know that hurt or heal: tap one as it is cast and the next hit takes its colour (a levelled spell spends a slot). Healing is a green bolt. |
| A headshot and name in the top right corner | Whose turn it is, from the tracker — the token's portrait, ringed in the side's colour. A foe with no picture of its own shows its stat block's art. |
| A row of small headshots under it | The turn order from whoever is up: the next eight, the downed greyed out. |
| A whoosh, a thud, a shimmer, a chime, a boom, a tick | Sound, synthesised on the spot. **Sound** top left turns it off or on for that machine; browsers keep it silent until the page has been clicked once. |
| Heads turn toward whoever is acting | Nothing to do — every figure looks at the active combatant. |
| A real sword swing, a spell thrust, a bow shot; a real stagger and a real fall | Nothing to do. Every figure plays motion-captured clips now (Quaternius' CC0 library) retargeted onto its own rig: idle, walk, run, hit, death, slash, cast, shoot. A melee hit swings with a blade trail; the blow lands 0.4 s after you apply the damage. |
| Blood on the boards; a scorch, frost, acid, rot | Apply damage with a NEXT HIT type. A blade leaves blood behind the target and a spray at the moment of impact; fire and lightning scorch; cold frosts; acid and poison stain green; necrotic rots; radiant glows. Force, psychic and thunder leave nothing. Marks fade over minutes; the room clears when the map changes. |
| A pool spreads under whoever went down | A combatant at 0 HP. It stays until the map changes. |
| The camera kicks when a blow lands | A melee hit; harder hits kick harder. |
| "Cultist 2", not "Cultist" | Foe tokens take the tracker row's numbered name once they stand for it, so three cultists can be told apart. A token you renamed yourself keeps its name. |
| A lantern on a post | A **light** token. |

The view has a few controls of its own, top left: **Grid**, **Follow the turn**
(off = the camera stays where you put it), **Frame the turn** (look at whoever's
up, now), **Cinema** (depth of field on the framed figure), **Fast** (less picture,
more frames — see below), and **?** for the key card.

**Cinema** adds depth of field on the framed figure. The Restwater deck is wet
and reflects the lanterns; Fast turns that off too.

**If it stutters:** press **Fast**. It drops the torch shadows, the ambient
occlusion and the depth of field and renders at a plain pixel ratio; the room,
the figures and every effect stay. The table turns it on by itself when the first
few seconds run under about 24 frames a second, and remembers your choice on that
machine.

## Controls (the same keys as TaleSpire)

| Key | Does |
|---|---|
| **W A S D** or arrows | move the view across the board |
| **Q / E** | turn the view |
| mouse wheel | zoom |
| left drag, or middle drag | orbit |
| right drag | pan |
| **double-click** the floor | glide the camera there |
| **F2** | back to the board's own view |
| **Space** | hide the interface — tap to toggle, hold to peek |
| **Tab** | nameplates on / off |
| **M** | take hold of the figure you may move, then click the ground · **Esc** lets go |
| **F1** | the key card |

Keys do nothing while you're typing in a field.

## A map with its own scene (Plan 149)

A battle map can carry a 3D scene on its own row: raised floors with any outline,
ladders, stairs and bridges between heights, a great tree, lanterns, and leaves
overhead. The table sends it with the picture and the engine builds it. Nothing
about it lives in this repo; a DM's layout is the DM's.

- **The ground** is built, not the picture laid flat: photoscanned earth and
  grass, with the picture read as the plan (trodden where the picture is open
  ground, growing where it is green). **Painted** in the top bar stands the same
  scene on the map's own picture instead, for when a drawn detail matters.
- **The darkness dial moves the day on.** Low: noon, sun through the leaves.
  About a third: gold. Past half: dusk, and the lanterns start to carry the
  place. High: moonlight, fireflies, the lanterns.
- **Scenery steps aside.** Whatever stands between the camera and what it is
  looking at opens a soft window; the edges of the frame keep their leaves.
- **Figures are miniatures**: each stands on a dark base with its side's ring.
- `?look=<name>` on the link opens on one of the scene's named views.
- **Flat map** (top right) is the same table as a plain 2D map, at any moment.

### A map of open country (Plan 152)

A scene can also describe ground that is not flat, for a road through a wood or
over a hill.

- **The lie of the land.** `rises` are outlines that stand above the plain
  ground (`h`, in squares) or lie below it (a negative `h`), each with a `slope`
  that says how wide its edge is: narrow is a scarp, wide a gentle rise. The
  ground, the grass, the plants and the figures all follow it. Steep faces are
  bare earth.
- **Roads.** `tracks` are a centre line and a width: pale packed earth with two
  wheel ruts, and nothing growing on it.
- **Trees.** `trees` stand on the map itself: a trunk radius and a height. Each
  is in leaf from its lowest bough up. One that comes between the camera and
  what it is looking at is cut down to a low stump.
  The bark goes round a trunk about seven times for each square of its radius
  (`wraps` in `Standing`, `engine/grove/Tree.tsx`) and each tree leans a little;
  the leaves are forty small sprays a tree, widest a little over half way up
  (`Leaves`, `engine/grove/Canopy.tsx`) (Plan 159).
- **Rocks.** `rocks` are a point and half a width. Small ones are mossed
  stones; at 0.9 squares and up they are boulders.
- **Fences.** `fences` are a line of points, a post at each, lashed to the next
  with two crossed poles.

### A map cut from rock (Plan 156)

A scene with a `bedrock` stands rock up round the open ground: for a map under
the ground, or one walled in by cliffs.

- **The plan.** `rows` is a coarse grid over the whole picture, one line of text
  for each row and one hex digit for each cell: `0` open ground, `f` solid rock,
  the digits between for a cell that is part of each. Two cells to the square is
  plenty. The table smooths it, so the walls come out as curves, not steps.
- **Walls.** Rock stands `h` squares high wherever the plan says, with a wall at
  its edge: a foot that runs out onto the floor and a face that swells. Rock
  that runs off the picture carries on three squares past it.
- **A roof.** `roof` is its height at its highest. It springs from the top of
  the walls and climbs with the distance from them, so a passage is low and a
  wide room is high. `under` is an outline of the part that is roofed; left
  out, all of it is.
- **It is cut like a model.** Rock between the camera and what it is looking at
  drops to a low rim, with its plan dark on the floor. The roof shows only from
  under it, and lifts away as the camera climbs past the top of the walls.

### Scanned furniture (Plan 158)

Barrels, crates, chests, stools, tables and benches on a built floor are Poly Haven scans
(CC0), packed small and served from `frontend/public/engine/models/`. To add one:

1. Add its Poly Haven id to `MODELS` in `tools/props/pack_props.py` with the share of triangles
   to keep and its texture size, and run `python tools/props/pack_props.py <id>` from the repo
   root (`npm install` in `tools/figures` once, for `gltf-transform`). Keep the file under
   500 KB.
2. In `engine/grove/Dressing.tsx`, return `S("<id>", sx, sy, sz, yaw)` from the piece. The
   three scales stretch the scan (its own size is in metres, printed by
   `gltf-transform inspect`) to the size the piece is written to; keep a top's height where
   the things stood on it expect it.

### The last passes (Plan 157)

After the scene is drawn the frame goes through `engine/Post.tsx`, in this order: ambient
occlusion, light in the air, bloom, the focus pull, the film curve, the grade, the vignette,
anti-aliasing, grain.

- **The film curve** (`engine/Film.tsx`) folds over what is brighter than the screen can show
  instead of cutting it off. Nothing under 0.76 of full white is touched, so a change to it
  cannot darken a night map. If lamps start to look like flat patches again, check that
  `<Film />` is still in the stack: the renderer's own `toneMapping` setting does nothing
  under the post stack.
- **Light in the air** (`engine/Shafts.tsx`) reads the sun's shadow map. It is on for a scene
  that runs the day on the darkness dial and has leaves overhead, and off in fast mode. Its
  strength is the `shafts` number `EngineTable` hands to `Post`.
- **Shadows are drawn once a frame** (`ShadowsOnce` in `Post.tsx`). The renderer's
  `shadowMap.autoUpdate` is off while the post stack is mounted and each frame asks for one
  update. Anything new that draws the scene a second time in a frame gets the same maps, not
  fresh ones. The warm-up holds them through `shadowHold` (`engine/warming.ts`) while shaders
  build.

### A map that is the inside of one tree

A scene with a `hollow` is not a place with a tree on it: it is a tree.

- **The hall.** `hollow` is a room inside the trunk: a thick wall of living wood
  (`rx`, `rz`, `h`, `thick`), doorways (`doors`), a floor of boards (`boards`)
  and a roof (`roof`). `up` lifts its floor off the ground, so the room is up in
  the tree and the trunk runs down to its roots. With no `at` the wall runs
  round the edge of the whole map instead.
- **Dark and lamp-lit.** Under a roof the sun and most of the sky's light stay
  out at every hour. The lamps burn all day: a lamp near the wall hangs from a
  bracket grown out of it, one out in the room from a chain.
- **Cut open.** The wall is cut the way a model of a house is: the side toward
  the camera drops to a low rim, wherever the camera goes.
- **Rooms on boughs.** A floor marked `grown` rides a great bough out of the
  trunk. The bridge to it is that bough's back; fingers of it come up round the
  floor's edge; it ends in leaf past the far side. A bridge with `cover` is a
  hollow branch you walk through, cut open the same way as the hall.
- **Furnished.** `dress` on a floor (or on the hall) furnishes it: `tavern`,
  `armoury`, `larder`, `kitchen`, `hall`, `common`, `garden`, `commons` (a
  whole place's living room: stoves, a class, a desk, beds, a table), `quiet`
  (mats round a stone), `circle` (a fire bowl in a ring of garlanded posts) and
  `stones` (standing stones round a plinth). Props only, no words: nothing is
  labelled. The hall is furnished facing where a party arrives (`landing`).
- **A woven wall.** `hollow.weave` (0 to 1) makes the wall a weave of great
  stems that cross, with gaps between them and leaves hanging in the gaps: a
  room that is half indoors and half out. 0 is a whole wall.
- **A small room** (a landing at a trunk's head, say) keeps a plainer wall: the
  buttresses shrink with the room so they do not fill it.
- **The curtain.** `canopy.curtain` hangs fronds to the ground round the edge of
  the map.
- **A lamp of two colours.** A lamp with `second` breathes between its own
  colour and that one, with bright motes rising from it and dark ones sinking;
  `scale` makes it bigger than the rest (0.5 to 4). With `hang: false` it
  stands on whatever is under it.
- **Under the ground.** A built map whose `light` is `torches` has bare earth
  and nothing growing, its lamps burn at full, and a woven wall has earth
  standing behind the stems.

### Lamps the DM lights, and lamps that throw shadows (Plan 160)

- **A lamp that starts dark.** A scene lamp with `unlit: true` gives no light when the map
  opens: no flame, no glow, dark glass. On the HUD's Live tab (and the table console) a row
  named **Lamp** appears next to the darkness dial whenever the map the players see has one.
  The dark dot puts it out; each coloured dot lights it in that colour or pair of colours,
  and it comes up over a couple of seconds on every screen. Picking another colour turns it
  from the one to the other. The colours on offer are a fixed short list in
  `components/table/LampLighter.tsx`, the same for every map.
- **What the players are sent.** The light is table state (`table_states.lamp_glow`, by map),
  not scene data. Until the DM lights the lamp the projection's `lamp_glow` is null, and an
  unlit lamp should carry no `colour` or `second` in the scene. Each map keeps its own: change
  floor and come back, and the lamp is as it was left.
- **Shadows from a great lamp.** A lamp of `scale` 1.5 or more under a roof also lights the
  floor through a second light that casts shadows, so its own frame and whatever stands round
  it throw long shadows across the floor. It is a spot light aimed straight at the floor:
  three's soft shadow maps (VSM, which the table uses) do not work for a light that shines
  every way. Off in fast mode. See `engine/grove/Lamps.tsx`.

### A flat picture from a built scene

A floor that only exists as a scene still needs a picture for the 2D map. Open
the 3D table with `?stats=1` and the renderer and scene are on `window.__ql`;
a script can render one frame straight down through an orthographic camera the
size of the sheet and save it. Take it bright: the table's darkness dial adds
the night.

### Floors

When the map on the table is one floor of a board with other open floors, a
**Floors** list shows in the corner of the 3D table. Pick a floor, confirm, and
the whole party goes: every character standing on this floor arrives together
on that one (round its scene's `landing`, or its middle), and the table shows
it to everyone. Any player can lead from their own window (`?pc=<key>`), or
anyone at the shared screen. It waits for a fight to end. Hidden floors are
never listed and cannot be reached this way; only the DM shows one.

The scene's shape is `domain/map_scene.py`. Put one on a map with
`PATCH /api/battle-maps/{id}` and `{"scene": {...}}`; an empty scene clears it.
Every player screen receives it, so it must hold nothing the players' picture
does not show.

## Moving a figure (Plan 149)

Each player moves their own figure, and in a fight only on their own turn.

- **From a phone or a remote window (the flat map):** drag your own token. In a
  fight it only drags on your turn; the side panel says so.
- **From the shared screen (the 3D table):** when it is a character's turn a
  **Move <name>** button appears. Press it (or **M**), then click where the
  figure should go. It walks there, up a ladder or over a bridge if that is the
  way. **M** or **Esc** lets go. The shared screen moves nobody between fights.
- **From a player's own 3D window:** add `?pc=<their link's key>` to the
  immersive link. Their button moves their figure: freely between fights, on
  their turn in one.

The server holds the rule, not the page. The DM can always drag any token from
the HUD.

## Figures

Every token is a walking figure. A PC or a monster with a **3D figure** set on
it is that model; everyone else is the placeholder soldier. Height comes from
the character's race (a gnome stands 3.5 ft, a dragonborn 6.5) or the
monster's size (Large stands 10 ft), so a bought model and a Daz export stand
right beside each other whatever their files say.

- **Set one:** Characters → the character's card → the dashed **⬡ Drop a .glb**
  box (or paste a URL). A monster: Compendium → Monsters → open it → the same box
  under its art. The preview shows the figure idling; **Walk** makes it pace.
  The line under it says what the file is — a Mixamo or Genesis rig means the
  table's walk, hit and fall apply.
- **Make one:** `tools/figures/README.md` — Daz Studio exports go straight
  through the packer, no Mixamo needed; Mixamo characters need a T-pose download.
- A figure that fails to load falls back to the soldier on its own; the room
  never goes dark because of one file.

## Session 7, in order

1. HUD → **MAPS** → *Restwater*. Open **🏰 Immersive** on the TV. **+ Party** if the
   tokens aren't on this map yet; drag everyone to their starting spots.
2. **ROLL INIT** starts the fight; the camera follows turns from then on.
3. The trapdoor is hidden — the TV shows no hatch until they find it. When they
   do: **LIVE** → **🚪 Reveal the hatch to Sorrel's abode** (under the map, by Fog).
   The hatch appears on the TV. Press it again to hide it.
4. Down the ladder: **⬇ Take the party to Sorrel's abode** (appears once the
   hatch is found). The table switches to the lair with the party standing at
   the foot of the ladder; drag them from there. (**MAPS** → *Sorrel's abode*
   still works, with **+ Party** or **Regroup** to line them up.)
5. Fog if you want it: **☐ Fog** on, **👁 Reveal** around the party as they go.

## How it loads (Plan 150)

Opening the table has three slow parts, and the engine deals with each.

- **Files.** The party's figures are the biggest. The HUD fetches them quietly while you set up,
  on a screen that has opened the 3D table before, so the table opens from the browser's cache.
  Keep a figure's file small: a 2048-pixel texture on every strap and buckle costs load time and
  video memory and cannot be seen from table height.
- **Shaders.** A browser builds a shader the first time something is drawn with it, with the page
  frozen. `Warmer` (`frontend/src/engine/Warmer.tsx`) asks for them ahead of time so they are built
  side by side: anything new is kept out of the picture until its shaders are ready. A new light
  among things already drawn stops the picture until the whole scene is rebuilt for it. The
  browser keeps built shaders, so a second visit to a floor is quicker than the first.
- **Building the scene.** The ground plan, grass and leaf textures are worked out in the page.
  The plan is kept per map, so it is worked out once, not once per arriving file.

The curtain ("Setting the scene…") stays up until the files are in, the shaders are built and the
party is standing. It comes back for each floor. The canvas itself is kept from floor to floor,
so what the graphics card holds is not thrown away.

Fast mode is chosen by `FpsProbe`, which times frames only after loading and shader builds have
been quiet for four seconds, and leaves stalled frames out of the count. To measure a load:
`?stats=1` puts the renderer on `window.__ql` (`gl.info.programs.length` is the shader count).

## The WebGPU renderer (Plan 151, in progress)

The table draws with three's WebGL renderer. A second path draws the same scene with three's
WebGPU renderer, which is where bounce light, anti-aliasing that remembers earlier frames and the
rest of three's newer lighting live. It is opt-in and unfinished: add `?gpu=1` to the table's
address. Without it nothing below runs and the page does not fetch the node library.

- `EngineTable.tsx` hands the canvas a `WebGPURenderer` and waits for `gpu/nodes.ts` before it
  builds the scene.
- `gpu/nodes.ts` holds the node version of every custom shader. The WebGPU renderer ignores
  `onBeforeCompile`; it builds each stock material's node twin by copying its properties, so a
  node set on the stock material is used. Each patch in `grove/shader.ts` calls its twin through
  the `twins` table, which stays empty on WebGL. A new patch needs both halves.
- `gpu/GpuPost.tsx` is the last passes, in place of `Post`: bounce light and contact shade,
  temporal anti-aliasing, bloom, the grade.
- `Warmer` is WebGL-only and is left out.

Measuring: `?gpuoff=gi,aa,bloom,grade` leaves passes out, `?gpushow=bounce|open|surface|facing`
shows one buffer, `?gpuscale=0.67` draws the scene smaller and enlarges it in the anti-aliasing
pass. With `?stats=1` the renderer is on `window.__ql` as before.

It is slower than the WebGL table today and its light is not yet balanced against it. The plan
(`plans/00151-webgpu-renderer.md`) has the measurements, what was learned and the order of work.

## Honest limits, today

- Figures walk in straight lines and through walls or furniture — pathing
  around things is Milestone 4.
- Strikes are built from the rig's own bones (a lunge and a chop, raised arms and
  a bolt), not motion-captured clips; a Mixamo swing dropped into the clip library
  will replace them when we have one.
- The table knows the attacker only while a fight is running: damage applied
  outside combat is a number and a flinch, as before.
- Everyone from the Daz library wears the same leather set; outfits change as
  the library grows.
- Mira's stat block is Large, which the table stands at 10 ft; the story says 12.
- Steven and Sarranthia are the soldier by choice; Creed has no cloak (it hung
  past his boots).
- The beach bar's patrons stand at their tables (there is no sitting clip yet) and
  never fight; they are scenery. Props come from the Poly Haven CDN, so the bar takes
  a moment to fill on first open; a prop that fails to download is simply absent.
- The engine wants a real GPU. On a laptop without one, expect a slideshow.
