# FFXIV housing data: where everything lives

Everything the editor shows comes straight from the game install. This file records what the importer
(`web/game/`) reads, from where, and how to decode it, so it can be fixed when a patch moves something
(or ported to another language).

Verified against game version **2026.11.25.0000.0000**.

> **Fragile after patches:** Excel column indices (section 3) and the heuristic SGB parsing (section 5).
> Everything else is file-format level and has been stable for years. Cross-check column meanings
> with the community schema (xivdev/EXDSchema) when a sheet's column count changes.

---

## 1. SqPack archives (`game/sqpack/<ex>/*.index`, `*.dat0..n`)

- **Game version** is in `game/ffxivgame.ver`. Stamp every export with it.
- **File naming:** `{category:02x}{expansion:02x}{chunk:02x}.win32.index` and `.dat{N}`.
  - Expansion is `ffxiv` = 00, or `ex1..ex5` when the path's second component is `exN`. This applies to `bg`, `bgcommon`, `music` and `cut`.
- **Categories:**

  | Category | Id |
  |---|---|
  | common | 00 |
  | bgcommon | 01 |
  | bg | 02 |
  | cut | 03 |
  | chara | 04 |
  | shader | 05 |
  | ui | 06 |
  | sound | 07 |
  | vfx | 08 |
  | exd | 0A |
  | game_script | 0B |
  | music | 0C |

- **Path hash:** JAMCRC, i.e. `~crc32(lowercase) & 0xFFFFFFFF`. It is computed separately for the folder and for the file name.
- **index1:**
  - The u32 at 0x0C is the header size.
  - At header+0x08 is the (offset, size) of the file table.
  - Each entry is 16 bytes: `fileHash u32, folderHash u32, data u32`.
  - From `data`: dat file id = `(data >> 1) & 7`, byte offset = `(data & ~0xF) * 8`.
- **Dat entry header:** `headerSize u32, type u32, uncompressedSize u32`.
- **Blocks:**
  - Each block has a 16-byte header: `hdr, 0, compressedSize, uncompressedSize`.
  - The payload is raw deflate (`zlib.decompress(b, -15)`).
  - A `compressedSize` of 32000 means the block is stored uncompressed.
- **Type 2 (standard):**
  - The block count is at 0x14.
  - Then come per-block `(offset u32, size u16, usize u16)` entries starting at 0x18, each offset relative to headerSize.
- **Type 3 (model):** the sections are stack, runtime, vertex buffer ×3 LOD, edge ×3 and index ×3.
  - Header layout from 0x18: `u32 usize[11], csize[11], offset[11]; u16 blockIndex[11], blockCount[11]; u16 vertexDeclCount, materialCount; u8 lodCount, indexStreaming, edgeGeometry, pad; u16 blockSizes[…]`.
  - Version is at 0x0C.
  - Rebuild the `.mdl` file by writing a 0x44 header and then the sections:
    - The header is `version, stackSize, runtimeSize, u16 declCount, u16 matCount`, then `vertexOffset[3], indexOffset[3], vertexSize[3], indexSize[3]` (relative to the file start), then `lodCount, indexStreaming, edge, pad`.
    - After the header come stack, runtime, and then `vb, ib` for each LOD.
- **Type 4 (texture):**
  - The lod count is at 0x14.
  - Then `(compOffset, compSize, decompSize, blockOffset, blockCount)` ×lods, each 5×u32.
  - Then u16 block sizes.
  - The raw `.tex` header (0x50 bytes) precedes the blocks. LOD 0 is the full mip chain start, which is all we need, except for cubemaps and texture arrays: their LOD 0 holds only the first face, so they are read with all LODs.

## 2. Excel sheets (`exd/<sheet>.exh` + `exd/<sheet>_<page>[_en].exd`, big-endian)

- **EXH layout:**
  - Magic `EXHF`.
  - At 0x06: `rowSize u16, columnCount u16, pageCount u16, languageCount u16`. Variant is at 0x11.
  - Columns start at 0x20 as `(type u16, offset u16)`.
  - Then pages as `(startRow u32, rowCount u32)`.
  - Then languages as u16, little-endian. A list of `[0]` means the sheet has no language suffix.
- **EXD layout:**
  - The index size is at 0x08.
  - Index entries start at 0x20: `(rowId u32, offset u32)`.
  - At each row: `size u32, subrowCount u16`, then the data.
- **Column types:**

  | Type | Meaning |
  |---|---|
  | 0 | string: u32 offset, relative to the end of the fixed row (`rowSize`), null-terminated |
  | 1 | bool |
  | 2 / 3 | i8 / u8 |
  | 4 / 5 | i16 / u16 |
  | 6 / 7 | i32 / u32 |
  | 9 | f32 |
  | 0xA / 0xB | i64 / u64 |
  | 0x19–0x20 | packed bool, bit = type − 0x19 |

## 3. Sheets and columns we use (indices = position in the EXH column list)

| Sheet | Column | Meaning |
|---|---|---|
| `HousingFurniture` (indoor) | 0 | model key → `bgcommon/hou/indoor/general/{key:04}/…` |
| | 1 | housing category (12 = shelves/tables etc.; meaning unverified) |
| | 7 | Item row id |
| `HousingYardObject` (outdoor) | 0 | model key → `bgcommon/hou/outdoor/general/{key:04}/…` |
| | 1 | category (unverified) |
| | 6 | Item row id |
| `Item` | 9 | Name (singular, capitalised) |
| | 10 | Icon id (icon tex: `ui/icon/{id/1000*1000:06}/{id:06}.tex`) |
| | 14 | AdditionalData: furniture → HousingFurniture/Yard row id; fixtures → HousingInterior row |
| `HousingInterior` (wall/floor/light fixtures) | 0 | model key |
| | 1 | slot type (9 = wall, 10 = floor, 11 = light) |
| `Stain` (dyes) | 0 | RGB u32 (`0xRRGGBB`, sRGB) |
| | 5 | name |
| `HousingExterior` | 0 | key (folder number) |
| | 1 | part type (1 roof, 2 walls, 3 window, 4 door, 5–8 other) |
| | 4 | sgb path (exterior side), empty for united-exterior parts |
| `HousingUnitedExterior` | 0 | size (0 small, 1 medium, 2 large) |
| | 1–8 | `HousingExterior` row ids of its parts |
| `TerritoryType` | string cols 0, 1 | bg path. Not read by the importer: where to look up house interior levels (section 4), which are a fixed list in `shell.js` |

## 4. Asset paths

| What | Path |
|---|---|
| Indoor furniture scene | `bgcommon/hou/indoor/general/{k:04}/asset/fun_b0_m{k:04}.sgb` |
| Outdoor furniture scene | `bgcommon/hou/outdoor/general/{k:04}/asset/gar_b0_m{k:04}.sgb` |
| Furniture meshes | listed inside the sgb, typically `…/bgparts/fun_b0_m{k:04}[a-z].mdl` |
| Interior wall material | `bgcommon/hou/dyna/mat/wl/{k:04}/material/rom_wl_2{k:04}a.mtrl` |
| Interior floor material | `bgcommon/hou/dyna/mat/fl/{k:04}/material/rom_fl_2{k:04}a.mtrl` |
| Ceiling lamp | `bgcommon/hou/dyna/lmp/lp/{k:04}/asset/lmp_s0_m{k:04}.sgb` |
| Interior door/window (district exterior) | `bgcommon/hou/dyna/<s1h0\|f1h0\|w1h0\|e1h0\|r1h0>/<dor\|wid>/{k:04}/asset/<prefix>_ci_<part>{k:04}.sgb` (`_co_` = outside, `_cb_` = basement door) |
| Interior door/window (united exterior) | `bgcommon/hou/dyna/com/<dor\|wid>/{k:04}/asset/com_ci_<part>{k:04}.sgb` |
| House interior level | `bg/ffxiv/<district>/ind/<prefix><size>/level/bg.lgb` |

- **Interior level prefixes:**

  | District | Prefix path |
  |---|---|
  | Mist | `sea_s1/ind/s1i` |
  | Lavender Beds | `fst_f1/ind/f1i` |
  | Goblet | `wil_w1/ind/w1i` |
  | Shirogane | `est_e1/ind/e1i` |
  | Empyreum | `roc_r1/ind/r1i` |
  | "Minimalist" (white plain interior) | `hou_xx/ind/h1i` |
  | "Dark Minimalist" (dark variant, added later) | `hou_xx/ind/h2i` |

- **Size suffix:** 1 = small, 2 = medium, 3 = large, 4 = the private room (apartment, and the Free Company private
  chamber: the same room; one floor, `_p_f1_` parts, a fixed `s1h0_p_dor0001.mdl` door and `_p_wid` windows).
  5 is the company workshop and 6 the apartment lobby; neither can be designed. `hou_xx` (Minimalist) has only 1–3:
  an apartment in those styles uses the Mist room with the chosen walls and flooring.
- **Interior part names:** parts are named with `_b1_` (basement), `_f1_` (ground) and `_f2_` (upper). Wall and floor materials from `/dyna/mat/wl|fl/` get swapped for the chosen fixture of that floor.
- **Doors and windows:** every interior level places its district's door and window with key 0001 (`<s1h0|f1h0|w1h0|e1h0|r1h0>/<part>/0001/asset/<prefix>_c?_<part>0001.sgb`) as placeholders, which the game swaps at runtime for the house's exterior choice:
  - The save's Window/Door fixture item → `Item[14]`.
    - A `HousingExterior` row: its path gives the prefix and key (key = house size 1–3 for district styles).
    - A `HousingUnitedExterior` row (col0 size, then 8 `HousingExterior` rows): those rows have **empty paths**, col0 = key and col1 = part type (3 = window, 4 = door). The model lives under `dyna/com/`. E.g. Sukiya-zukuri = 18 → `com_ci_wid0018.sgb`.
  - `HousingExterior` row ids: doors are 512 + n, windows 2560 + n.
- **Skipped parts:** `env_room*` and `lightgard*` (lighting/env helpers).

## 5. SGB / LGB (scene files), heuristic reader

These are layer files listing instanced objects. We don't parse the full layer structure yet. Instead:

- For every `….mdl\0` / `….sgb\0` string, scan for a 4-aligned instance object `p` where:
  - `u32(p)` is the instance type (1 = BG model → `.mdl`, 4 = VFX → `.avfx`, 6 = SharedGroup → `.sgb`), and
  - `p + u32(p + 48) == stringOffset`.
- The transform is the 9 floats at `p + 12`: translation xyz, rotation (radians, about X first, then Y, then Z: matrix = Rz·Ry·Rx, the game's 0x79B970), scale xyz. (The other order looks right for most parts, as most turn about one axis only; 42 items have parts that don't, e.g. the Ixion Trophy's lightning, the Steamed Shumai's lid, the Regal Letter Box's crown.)
- SharedGroups nest. We recurse up to depth 4. A window's light shaft is a part like any other (`bgcommon/hou/common/lightshaft/bgparts/com_lightshaft_00.mdl` in the house windows' and the Simple Arched Window's sgb; the round window keeps its shaft in its own model).

**Lights** are layer instances of type 3, in the same files (furniture sgbs, lamp sgbs, door/window sgbs).
- The common header and transform are as above. Then:

  | Offset | Field |
  |---|---|
  | +48 | u32 light type: 1 directional, 2 point, 3 spot, 4 plane (area light, e.g. windows), 5 line, 6 fake specular, 7 aquarium effects |
  | +52 | f32 attenuation |
  | +56 | f32 range rate |
  | +60 | u32 point light type |
  | +64 | f32 cone attenuation coefficient |
  | +68 | f32 cone degrees |
  | +72 | u32 texture path offset (from the record's start, like the others). A plane light's is its **mask**: a picture of the window's opening with its bars (`wid_t4_m0018_i.tex` the round window, `fun_b0_m1131_0b_i.tex` the Simple Arched Window, `s1h0_c_wid0001_i.tex` the house's default). Read as `tex` |
  | +76 | u8[4] colour (sRGB RGBA) |
  | +80 | f32 intensity |
  | +84 | u8 follows the directional light (1 on window lights: they take the daylight) |
  | +85 | u8 SSAO (the engine's LightFlags 0x20): 1 on all 55 house ceiling lamps (`bgcommon/hou/dyna/lmp/lp/*/asset/lmp_s0_m*.sgb`), 0 on every furniture light and on the windows (`s1h0_ci_wid0001.sgb`). With shadows from objects, it picks the light pass that also takes the AO (see the ambient light below) |
  | +88, +89, +90 | u8 specular highlights, shadows from objects, the character's shadow (as the engine's live lights have them: the house's ceiling light 1 1 1, the kitchen pendant 1 0 1, the Glade Lantern 1 0 0) |
  | +92 | f32 shadow clip range: where the light's shadow starts (the engine's live ShadowPlaneNear). 1.1 on the door-type plane light (`fun_b0_m1131.sgb`, as the live front-door lights), 0.5 on the Tonberry Floor Lamp; live it seems held to at least 0.1. Read as `shadowNear` |

- Spot and plane lights shine along the light's local **+Z**. They're mostly stored rotated +90° about X, i.e. pointing down.
- A spot's cone: +68 is the full angle, +64 the width of its soft edge, both in degrees. Full light inside (cone − soft) / 2 from the axis, none outside (cone + soft) / 2, linear in the cosine between.
- We read them by scanning for type-3 objects with a plausible transform and parameters (`sgb.lights`).
- Falloff, as the game's light shaders have it (pointlighting.shpk, `m_Attenuation`): `saturate(k / d^n × table(d² / reach²))`, cut off at the reach. With the scene file's values: strength / (F · d^n), capped at full strength, n the +52 value (2 or 3), F the +56 falloff factor; the reach is where that is 1/51 of the strength, `(S · 51 / F)^(1/n)` (the engine's live lights agree: 0.49 gives 4.999). The table is `common/graphics/texture/-attenuation.tex` (256×1, 8 bits): 1 up to half of d² / reach², then a smooth drop to 0. The shaders come in 1/d and 1/d² variants (265 and 143 of them); no 1/d³ one was found, so how cubic lights are drawn isn't settled. The editor reads the table from the game folder (worker `tables`) and draws the formula as it is.
- Strength: `(colour × intensity)²` (the engine's live lights hold exactly that). The light passes add **diffuse = strength × falloff × N·L** (no 1/π) and **shine = π × N·L × strength × falloff × GGX · Smith · Fresnel / (4 N·L N·V)** (GGX with its 1/π, so π × what three.js computes). The editor gives three.js the strength × π, which cancels three.js's 1/π in both.
- The light level setting (0–5) scales the house's ceiling lights (one per floor) by level / 5, and their reach with them, as the reach is worked out from the strength (LightDump at off, 1, 3, 5: × 0, 0.2, 0.6, 1, reach 0, 12.8, 22.1, 28.6 m). Nothing else that lights directly changes; an ambient term in the environment manager follows as 0.1 + 0.9 × level / 5 (0.1, 0.28, 0.64, 1).
- Typical values: ceiling lamp = point, intensity 4, range 1. Window = plane, 10, cone 50°, following the daylight.
- A plane light's scale is the rectangle's size: a house window's is 0.7 × 1.0 m, in front of the glass. The game lights through them with parallel rays (`planelighting.shpk`): a point is lit where its ray, followed back, crosses the rectangle, with the point lights' falloff over the distance along the ray and a fade at the rectangle's edge. The direction is one for the whole house, from the environment manager: (0.0034, −0.7048, −0.7094) at 12:00 ET, 45° down with the sun's azimuth. So a window throws a patch on the floor (the south window's: its round opening, with the bars' shadows), and one the rays only graze (east and west walls) lights nothing. The strength follows the time of day (1.4 at noon, 0.01 at midnight); the light's own values are the same day and night.
- What shapes the patch is the light's mask (+72; `g_SamplerLight`, planelighting_0076.asm): where the ray crosses the light's plane at (x, y), the light is × mask(0.5 − x · m_ShadowTexMask.x, 0.5 − y · m_ShadowTexMask.y)², × the rectangle's edge fade `saturate(min(0.5 − |x, y| · mask) · m_PlaneFadeScale)²`. So the bars come from the mask, not from the window's shadow (the windows' shadow starts 0.5 m out, +92, past their own bars; the arched one's 1.1 m). m_ShadowTexMask isn't in the files: fitted to the south window's patch in the day shot (every floor pixel taken back along its ray to the window plane), the mask spans 1.59 × the light's scale on both axes, centred (correlation 0.85). That one factor for every light is a guess (across 38 window lights it puts the mask's opening at 0.7 to 1.2 × the window's frame for most). Masks are 128 × 256 or 256², red channel.
- The interior level `bg.lgb` itself only has one helper light under the house. The room light comes from the fixtures and furniture.
- Exported as glTF `KHR_lights_punctual` inside each model, with the raw game values in `extras.game`. The editor maps the strength to three.js units (`GAME_LIGHT`, × π, see above); the falloff and reach are the game's too.

**Switches.** Some items can be switched in game by touching them: lamps and trophies (their light, glow and effect turn on and off together) and meals (full, then eaten). Read by `web/game/switch.js`; checked in the game's program.
- **Which items:** the sheets name a script for each item, `HousingFurniture` column 6 and `HousingYardObject` column 5: 721037 (`CmnDefHousingObject_00141`, objects) and 721109 (`CmnDefHousingDish_00213`, meals). 227 items have one of the two; 207 of them have a switch, and the other 20 play something once instead (+0x38, below). An item without a script can't be switched and is always as its scene file starts it, whatever its timelines are called (the Riviera Lantern has an `off` timeline, but is always lit).
- **The two states** are timelines. The scene header starts at byte 0x14; the `i32` at 0x34 (from 0x14) leads to the settings, whose bytes +5 to +0x14 name 16 timelines by id: the first is the normal state's, the second the switched one's, 0 none. Their names mean nothing to the game: 50 items have `on` first, the others `off`.
- **The start:** the housing settings (the `i32` at 0x40, from 0x14) hold at +0x34 whether the item starts dark (43 items: no glow, lights at 0), and at +0x38 whether the second timeline plays once and isn't a switch (24 items: instruments, music boxes). A model instance shows if byte +0x50 is set, an effect plays by itself if byte +0x40 is. Timelines with the auto byte play at once.
- **A timeline:** `u32` id, `i32` name offset, `i32` binder offset and `u32` binder count (from the entry), at +20 an `i32` offset to its `TMLB` data, at +32 whether it plays by itself, +33 whether it repeats. A binder is 8 bytes: a slot, and the id of the instance it drives (the `u32` at +4 of an instance). `TMLB` holds items of four letters, a size and an id: `TMDH` (the length), `TMAC` (an actor: its slot, its tracks), `TMTR` (a track: its commands) and the commands, each with its time.

  | Command | What it does |
  |---|---|
  | C058, C140 | start an effect; stop it, fading |
  | C059 | fire trigger n (from 1) of the effect's own scheduler. What that does is in the effect: a `KILL` clip ends what plays, an emitter starts (the Everkeep Monitor's pictures, a puff as a lamp goes out) |
  | C019, C104 | show or hide a part, at once or fading; C019 on a group with its second byte set: all parts in the group with it, whatever they start as (Queen's Rest's figure) |
  | C109, C110 | a light's brightness, a model's glow: to full or none |
  | C013, C018, C138 | move or turn a part, start or stop the group's own movement: below, "Moving parts" |
  | C082, C133, C160 | play or stop a timeline in a group within; C160 the one of slot n in all of them |
  | C084 | ends what a repeating timeline plays. An effect such a timeline starts or fires plays again with each round |
- The builder plays both states through and writes what differs into the nodes' extras: `switch` on the item (`kind`, and which state is the lit or served one), `show` on a part that is off in one, `glow` on a model that doesn't glow in one, each `[as placed, switched]`, and in an effect's `fx` what it plays in each (`[its own start, the triggers, frames until it is hidden]`). The lit state is the one in which more glows, shines and plays. Where that is the same it is the one as placed: the Stone Vigil Beacon burns orange till it is touched, then blue. Items whose switch only moves something (kind `moves`: the Crystarium Mechanical Till, the ships) are off as placed, and so are those a touch opens (the Icebox): `off` on their `switch` says so. The editor shows every other item lit or served unless its `properties.switch` is `"off"` (`properties.effect`, in older designs, hid the effect alone and isn't read any more) (the game's files start 43 lamps dark; what a freshly placed lamp does in game isn't checked).

**Moving parts.** 154 items have parts that move (123 of them indoors, of which the editor moves 115), and 10 of the houses' ceiling lamps (the ceiling fans, some chandeliers). Read and played by `web/game/move.js`; worked out from the game's program, not compared with the running game. The game counts 30 frames a second of real time. Nothing is random but the size of some swings.
- **Timelines** (above, "Switches") move parts with C013 and C018, by themselves (the auto byte) or when the item is touched.
  - **C013**, 28 bytes: `u16` +10 its first frame, `u16` +12 its length, `i32` +20 the id of a `TMFC` item with the curves, `i32` +24 which of them count: 1 position, 2 rotation, 4 scale (without its bit a value stays as it is). The values are set, not added, in the part's own group. Rotations are in degrees, put together as z · y · x.
  - **`TMFC`**: from +12 an `i32` offset to its curves and an `i32` count. A curve, 16 bytes: `u16` +4 its channel (the low 6 bits; 0–2 position, 3–5 rotation, 7–9 scale), `i32` +8 offset of its keys, `i32` +12 their number. A key, 24 bytes, the last 16 from +8: value at +12, slopes before and after at +16 and +20; +0 its type (0 a Hermite curve, else straight), +4 its frame, +8 1 / the distance to the next.
  - **C018** sets position and rotation (radians) once. C082 starts a timeline in a group within, C133 stops one, and a repeating one that C084 ends plays its round to the end. What is stopped jumps to where its running commands would have ended.
  - A part that a timeline has moved stays where it was left: touching an item twice need not bring every part back to the place in the file (the ships' propellers).
- **Controllers.** From 0x14, the `i32` at 0x34 leads to the settings; their `i32` at +0x24 to a list, the `i32` at +0x28 is its length. An entry: `i32` type, `u8` +4 whether it counts at all (it always does). A group within starts them as its instance says: a spin if its `i32` at +0x40 is 1, a sway if its `i32` at +0x54 is 0; the item's own start at once. A group has one at most of types 1 to 5, and one of type 6. They name parts by one byte, the lowest of the instance's id. C138 in a timeline starts and stops them.

  | Type | What it does | Fields |
  |---|---|---|
  | 1 | a door | `u8` leaves at +0x10, +0x11, +0x26, +0x27, `i32` +0x14 kind (0 swings, 1 slides aside, 2 up), `f32` +0x18 frames, +0x1C angle, +0x20 distance, `i32` +0x28 easing, +0x2C axis. The first and third leaf turn one way, the others the other way, whatever side you come from. Someone is near when a point 1 m above their feet is in the group's box of layer type 58 (its scale is half the box) |
  | 2 | turns a part without end | `u8` +0x10 part, `i32` +0x14 axis, `f32` +0x18 frames a turn (its sign the direction), +0x1C frames to get up to speed, `u8` +0x20 an effect that turns along, if `u8` +0x21 is set |
  | 4 | a clock | `u8` +0x10 hour hand, +0x11 minute hand: at rest both show 12. Eorzea time, the hour hand a step each minute |
  | 5 | sways: moves, turns and scales parts, there and back | `i32` +0x10 offset of the parts' ids, +0x14 their number, +0x20, +0x24, +0x28 the timers for moving, turning and scaling: on, target, random share, frames a way, frames to come to rest, easing, and how it returns |
  | 6 | colours that pulse | garden items, the Gold Saucer's machines, the Senor Sabotender Trophies: not drawn |
- **Paths:** a group within (layer type 6) swims along the path (type 0x41) that its `u32` at +0x48 names: the fish of the Eastern Indoor Pond.
- The builder writes what moves into the item's `extras.moves` and marks each part with its key (`extras.part`: the ids of the groups on the way, then its own). Only what an item needs is kept: up to 13 KB.
- A lamp's light and glow fade as they are switched, as the timelines say (C109, C110: mostly a second).
- Not played: what an item plays once when it is used (music boxes, the Ale Tap), and the games of the Gold Saucer's machines (what moves by itself on them does). Parts that C104 fades in or out (the Gourmet Supper, the Head of the Dreadwyrm) come and go at once.


**Glow by time of day (`.obsb`).** Windows, skylights and the house's doors glow by day only (16 items), 72 items (stalls, garden lamps) by night only: their scene file names an object set (`bgcommon/env/obset/….obsb`) that the game switches by time of day and weather. Magic `OBSB`, `ENVS` at 12, the entry count at 0x1C, entries of 16 bytes from 0x24: u32 offset of the block (from the entry), u32 1, u32 weather id (2 = Fair Skies). A block: u32 offset of its key offsets (from the block), u32 key count, u32 property (29 = the glow). A key (its offset counts from the list of key offsets): f32 second of the day, u16, u8 on or off; the last key at or before the time counts. Which parts follow the set is in the scene file: each layer lists them (offset at +0x2C, count at +0x30), 12 bytes each: type, instance id, a byte for being there at all (only two effects of the Boundless Expanse Fountain), a byte for the glow. No light follows it. The builder puts the state at noon and at midnight in those models' `extras.glowTime` (`{day, night}`), for the editor's Day and Night.


**Ambient light (EnvLocation, layer type 47)** in the interior level `bg.lgb`:
- Every interior has one EnvLocation, at about y = -14.
- +48 u32 is the offset, from the instance, of the ambient `.amb` path. +52 u32 is the offset of the environment cubemap `.tex` path. Example: `bg/ffxiv/hou_xx/ind/h1i2/level/envl/evl10853841.amb` / `.tex`.
- `.amb`: magic `AMB\0`, version 1, 284 bytes. 27 f32 at byte 172 are 9 spherical-harmonic coefficients for red, then 9 for green, then 9 for blue (linear).
  - Read by `envLocations` / `ambientSh` in `web/game/sgb.js`. The shell stores them in the root node's `extras.ambientSH` (`[[r,g,b] x 9]`) and `extras.envMap`.
  - The order is the standard one (L0; L1 y, z, x; L2 xy, yz, 3z²−1, xz, x²−y²) in the game's own axes, y up: a room lit from above has its L2 terms in the ratio that order predicts (h1i2: 0.058 / 0.034 = 1.7 against 1.73). The basis is three.js's (no Condon-Shortley sign), so the terms go in as stored: the negative L1y means brighter from below, as the room's cubemap is. The editor takes L0 and L1, via a three.js `LightProbe`, for the water only (characters: below).
  - The room's surfaces don't take the `.amb` directly: the room composite lights them with an ambient zone the game builds while it runs (`float4 param[3]`). Read from its memory (h1i2), each colour's row is (0, 0, c, c) in view space, so the light is c × (1 + n · toward the camera), with c = (0.147, 0.121, 0.094) at light level 3, × the vertex's ambient strength (section 6). The editor does the same in every house (`GAME_ROOM_AMB`); only h1i2's c was read. Characters have an ambient light of the same form of their own (`g_AmbientParam`, not read): the editor gives them the room's, with which skin, hair and cloth come to 0.95–1.10 of the game's screenshots in every colour (with the `.amb` itself 0.71–0.87).
  - Values are nearly the same across all interiors. h1i2: L0 = (0.364, 0.276, 0.197), L1y = (-0.127, -0.113, -0.096).
- The `.tex` is a 256² BC7 cubemap (6 faces, 9 mips): the pre-captured room used for reflections.
  - Mip 0 holds the six faces one after the other (+x, −x, +y, −y, +z, −z), then mip 1's six, and so on. The sqpack file's first LOD block holds only the first face, so it is read with all LODs (`repo.read(path, {allLods: true})`).
  - The game reads it as `rgb² / alpha` (gamma 2, alpha as a scale; alpha is 1 throughout the house cubemaps) and blends it over the SH ambient by alpha. The editor squares it the same way and uses it as the scene's environment for reflections only (strength fitted, `GAME_REFLECT`): three.js's diffuse part of the environment is taken out of the shader, so it adds nothing to the ambient light above. A mirror ball shows the ceiling up and the floor down. The capture is of the default room, so custom walls don't show in it (the game's doesn't either).
- **Global environment (`.envb`)**: the level's `.lvb` names it, e.g. `bgcommon/env/global/ffxiv_genv/genv_sea_s1/genv_s1_hou/genv_s1i0.envb` (1,421 bytes, magic `ENVB`, then `ENVS`).
  - It is a time-of-day table: keyframes in seconds of the day (10800 = 3:00, 21600 = 6:00, 28800, 36000, 50400, … 86400), each with RGBA colours (`ffcce7ff`, `ffe5f4ff`, …) and strengths (0.48, 1.4, …).
  - Most likely the window light and ambient tint over a day. The editor only has Day (noon's values) and Night (window light off), so it isn't used. The fields aren't decoded beyond that.
- The game's look is this ambient plus its lights, plus SSAO. Its occlusion is used light by light: the light passes multiply the diffuse and shine of each light that takes it by `min(its shadow, lerp(1, AO, mask))` (pointlighting_0049.asm 507-514), the room composite the ambient light and reflections by `lerp(1, AO², zone mask × mask)` (0xcc18b55f_0001.asm 419-430), the glow by nothing. A second occlusion channel multiplies everything but the glow.
  - The mask is the material's `g_SSAOMask` (constant `0xB7FA33E2`, default 1 in bg, bgcolorchange, bgprop, bguvscroll and crystal), for two-layer materials `lerp(g_SSAOMask, g_MultiSSAOMask (0x926E860D), saturate(vertex alpha))`, written to G-buffer 3's alpha as `min(sky sign, mask)` (bg_0065.asm 209-211, bg_0188.asm 284-288). Read: the Minimalist shell's `h1i0_i_rom0001_0a`/`0b` 0.4, its wood `0c` 0.5, the placeholder wall and floor (`rom_wl_20060a`, `rom_fl_20054a`) 0.4, the wall and floor fixtures 1, furniture mostly 1 (some 0–0.8). The builder writes it to the material's `extras.ssaoMask` (and `extras.ssaoMaskMulti`); a swapped wall or floor carries its fixture's. The zone mask (the ambient zone's `ssaoMask`, cb2[zone × 12 + 15].y) is set while the game runs and no file holds it: 0.4, read from the game's memory (`GAME_AO.zone`).
  - Which lights take it: the light pass the game picks by its scene key ApplyOmniShadow (ffxiv_dx11.exe 0x1402c6e80). No shadows, or the character's only: the AO. Shadows from objects (+89) without the SSAO flag (+85): the shadow alone, no AO. Both: the AO too. So the house's ceiling lights take it, the windows don't, furniture lamps with shadows from objects don't and those without do.
  - Characters (shader type 1) take no AO on their lights; skin's ambient light takes `AO^(1 − min(colour, 0.7))` (below). The editor works the AO out the game's way before drawing the scene: its GTAO (Intel's XeGTAO, with the game's constants read from its memory: `GAME_GTAO`), denoise and frame averaging, at half size, in place of those in three.js's `GTAOPass`. It applies it in each opaque material the same way. The game's own shaders (`.shpk`, DX11 bytecode) can't run in WebGL, so the lighting is reproduced, not ported.

**Default stain (undyed colour) of dyeable furniture:**
- Let `o = u32(0x14 + 11*4) + 0x14`. That is entry 11 of the scene header that starts at 0x14.
- If `bytes[o+1..o+4] == 00 FF 00`, then `bytes[o]` is a **Stain row id**. 0 means no default; use the material colour.
- Verified on all 1,736 indoor furniture files: 598 have a default stain.
- This is how the game gets e.g. the Short Pillar Bookshelf's Russet Brown, while its material says white.

**Doors (partition doors, the Swinging-door Counter, the Trick Bookshelf Partition):**
- A door is a controller of type 1 in its scene file (above, "Moving parts"): it opens as a character comes near, all the way, and shuts behind them. 19 items have one. It names its leaves; the frame is the item's main model.
- The Factory Automatic Door and the Gaol Partition Door have none: timelines open them when they are touched, like any switch.
- The house shell's own doors (e.g. `sgho_w1i0_0a_door1.sgb`, the entrance `…_ci_dor….sgb`) are single static models with no sounds: they don't open in game either.

**Collision** (`collision.js`): what a character walks on and bumps into is not the model but a shape of its own, named by the BG model instance (type 1), in furniture scenes and house levels alike:

| Offset | Field |
|---|---|
| +52 | i32 path offset of the collision file (`….pcb`), from the instance |
| +56 | u32 kind: 0 none, 1 a `.pcb` file, 2 a plain shape |
| +60, +64 | u32 mask, u32 value: the surface's material is `(the triangle's & ~mask) \| value` |
| +76 | i32 offset of the plain shape, from the instance (may point back, to one shared with another instance) |

- **Plain shape**, 80 bytes: i32 −1, u32 material, u32 mask, u32 0, u32 shape (1 box, 3 upright cylinder; no others in furniture or houses), then 15 f32: translation, rotation, scale, and the model's bounds (min, max). The shape fills the bounds, then is scaled, turned and moved (a cylinder is as wide as the bounds in x), then placed with the instance. The scale cuts it down to what matters: the Riviera Chair's is 0.41 high, its seat; the Cedar Tree's 0.06 wide, its trunk.
- **`.pcb`**: header u32 0, u32 version (1), u32 child nodes, u32 triangles; then a tree of nodes. A node: u64, i32 child 1, i32 child 2 (offsets from the node, 0 none), f32 min[3], max[3], u16 packed vertices, u16 triangles, u16 raw vertices, u16; then the raw vertices (f32 × 3), the packed ones (u16 × 3 across the node's bounds), and the triangles, 12 bytes each: u8 × 3 vertex numbers (raw ones first), u8, u64 material. All 708 indoor furniture files and every house file read to their end (up to 14 bytes of padding) with the count in the header, except `r1i2_m_f1_rom0000.pcb`, whose header counts one triangle too many.
- Of 1,573 indoor furniture scenes (with the ones nested in them) 725 have none (banners, lamps, most things on a wall: you walk through), 603 files, 127 plain shapes, 118 a mix over their parts.
- **Stairs are ramps** in it, over the edges of the steps: the houses' at about 35° (40° in the small Minimalist ones), the Wooden Steps, the Factory Staircase and the Flagstone Steps at 45°, the Wooden Spiral Staircase at 14 to 30°. The Wooden Staircase Bookshelf has real steps.
- **Material**, low byte the kind of surface (the footstep's sound), above it flags. What we take from where they are set:
  - 0x2000 stops characters. A house's floors have 0x17000, its walls 0x107000, furniture mostly 0x2000, the districts' own windows 0x5000 (no 0x2000: they don't stop anyone; those of most exterior wall sets and private rooms do).
  - 0x800 is a water surface (bathtubs, ponds, fountains, the sea): waded through, with a floor of its own under it.
  - 0x4000 is what the game's mouse raycasts ask for (FFXIVClientStructs), 0x1000 probably the camera; we use neither. 0x400 isn't known.
- A door's leaves have none (kind 0). What closes a doorway is a box in the scene (layer type 57, material 0x2400), which we don't read: you walk through a shut Gaol Partition Door, and the others open as you come.

## 6. MDL (model), after rebuilding

- At 0x44: vertex declarations, `declCount × 136 bytes`. Each holds up to 17 elements of 8 bytes: `stream, offset, type, usage, usageIndex, pad[3]`. Stream 0xFF ends the list.
- Then the string block: `u16 count, u16 pad, u32 size, bytes`.
- **Model header (0x38 bytes):**
  - Fields in order: `f32 radius; u16 meshCount, attributeCount, submeshCount, materialCount, boneCount, boneTableCount, shapeCount, shapeMeshCount, shapeValueCount; u8 lodCount, flags1; u16 elementIdCount; u8 terrainShadowMeshCount, flags2; …`.
  - `flags1 & 0x02` (LightShadowDisabled) is set on candles and lamps: the model casts no shadow from the house's lights (the builder puts `lightShadowDisabled` in the glTF mesh's extras). `0x01` (ShadowDisabled, by its name all of the model's shadows) isn't read.
  - `terrainShadowSubmeshCount` is the u16 at header+38.
- **After the header, in order:**
  - element ids (×32)
  - 3 LODs (×60): `u16 meshIndex, meshCount; f32, f32; 8×u16; 8×u32`, where the 8×u16 are (index, count) pairs for **water**, shadow, terrain shadow and vertical fog meshes, and u32[0..3] = vbSize, ibSize, vertexOffset, indexOffset. Water meshes (the surface of a pool, fountain or bathtub) are drawn; the others aren't.
  - extra LODs (3×40) if `flags2 & 0x10`: 20×u16 = (index, count) pairs for **light shaft, glass, material change, crest change**, then 6 unknown pairs. Visible meshes = the main LOD range + water + glass + material change + crest change. Material-change meshes are the swappable wallpaper/flooring surfaces, e.g. on partitions and the shell's `*_wl_0000` / `*_fl_0000` parts. Light-shaft meshes are the windows' beams of daylight (`lightshaft.shpk`, below); in no other range.
  - meshes (×36): `u16 vertexCount, pad; u32 indexCount; u16 material, submeshIndex, submeshCount, boneTable; u32 startIndex; u32 vbOffset[3]; u8 stride[3]; u8 streamCount`
  - attribute name offsets (×4)
  - terrain shadow meshes (×20)
  - submeshes (×16): `u32 indexOffset` (same index space as the mesh's `startIndex`), `u32 indexCount`, `u32 attributeMask` (bit i = attribute i), `u16 boneStart, boneCount`. Attributes (`atr_…`) tag optional parts: on faces `atr_fv_a`…`atr_fv_g` are the creator's facial features (on Miqo'te face 1, `a` is the brows; the others are markings and scars, off unless chosen); `atr_top`, `atr_mim`, `atr_kam`, `atr_sta`, `atr_nek`, … are parts that headgear or gear hides.
  - terrain shadow submeshes (×12)
  - **material name offsets (×4, into the string block)**. Use this table, not the string order.
  - bone name offsets (×4, into the string block)
  - bone tables (Dawntrail layout): `boneTableCount` pairs of `u16 offset, u16 count`, then the u16 lists. The offset is in **4-byte units from that pair's own position** (lists are padded to 4 bytes). Each list maps a mesh's per-vertex bone indices to the model's bone names; a mesh picks its list with `boneTable`.
  - shape keys, from the next multiple of 4 (`shp_…`: on faces the brows, eyes, nose, jaw and mouth chosen in character creation). Shapes (×16): `u32 name offset; u16 first shape mesh, one per LOD; u16 shape mesh count, one per LOD`. Shape meshes (×12): `u32 startIndex of the mesh; u32 value count; u32 first value`. Values (×4): `u16 position in the mesh's indices; u16 the vertex it then points to`.
- **Vertex usage:** 0 = position (on bg models its w is the vertex's ambient strength, 0.25–1: the room's ambient light is multiplied by it; exported as `_AMB`, 1 where there is no w), 1 = blend weights, 2 = blend indices, 3 = normal, 4 = uv, 6 = bitangent, 7 = colour. Weights are bytes summing to 255.
- **Tangent frame** (characters; the vertex shaders of skin, hair, iris, character and characterlegacy agree): usage 6 is the bitangent B, 4 bytes, xyz × 2 − 1 and w the handedness h (0 → −1, 255 → +1); the tangent is T = h × cross(B, N). The normal maps' x goes along T and **y along B**, with x and y the texel − 0.5 and z = √(0.25 − x² − y²). A frame guessed from the UVs (three.js's default without glTF tangents) turned the faces' relief inside out, while gear came out right: the stored frames are needed.
- **Vertex colour** bytes are RGBA in order (the body's skin has x ≈ 0.9 where the muscle setting applies, faces x = 0). The vertex shaders pass xyz² and w on.
- **Vertex types:**

  | Type | Format |
  |---|---|
  | 2 | float3 |
  | 3 | float4 |
  | 5 | ubyte4 |
  | 8 | ubyte4n |
  | 13 | half2 |
  | 14 | half4 |
  | 17 | ubyte8 (eight bone weights or indices; face models) |

- Indices are u16 at `indexOffset + startIndex*2`.
- **Bounding boxes** (32 bytes each: min xyzw, max xyzw) end the runtime block, at 0x44 + stack size (u32 at 4) + runtime size (u32 at 8): four of the model (the first is the one the float distance takes, section 9), one for each bone (model header +12, u16), then N more (+36, u16; pieces of furniture).

## 7. MTRL (material)

- **Header:** `u32 version; u16 fileSize, dataSetSize, stringTableSize, shaderPackageNameOffset; u8 textureCount, uvSetCount, colorSetCount, additionalDataSize`.
- Then textures (`u16 nameOffset, u16 flags`), uv sets and color sets (4 bytes each), the string table, additional data, and the data set (colour table).
- **Shader header:** `u16 valueSize, keyCount, constantCount, samplerCount`, then `u32 flags`. Flags bit 0 = back faces hidden (0xD on about 3,100 of 3,440 furniture materials; 0xC, two-sided, on about 200). Flat items such as posters (Starlight Celebration MMXXIII Advertisement, Legends of Ivalice) and the Occult Crescent Map are two back-to-back sheets in one plane: drawn two-sided they fight over the same pixels (flicker, or the paper back over the map).
  - Keys: `(u32 id, u32 value)`.
  - Constants: `(u32 id, u16 offset, u16 size)`.
  - Samplers: `(u32 id, u32 flags, u8 textureIndex, pad×3)`.
  - Then the constant values (floats).
- **Samplers:**

  | Sampler | Id |
  |---|---|
  | ColorMap0 | 0x1E6FEF9C |
  | NormalMap0 | 0xAAB4D9E9 |
  | SpecularMap0 | 0x1BBC2F12 |
  | ColorMap1 | 0x6968DF0A |
  | NormalMap1 | 0xDDB3E97F |
  | SpecularMap1 | 0x6CBB1F84 |

- **Specular map (`_s.tex`), Dawntrail layout:** red = specular detail (0.6–0.9, varies within a texture), **green = roughness**, **blue = metalness**, alpha = 1 (or the glow mask, see `g_EmissiveColor`).
  - Checked on furniture: Brass Pricket blue 0.97, Golden Ewer 0.9, Crystal Bell 0.58, rugs and wood 0. Rugs have green ≈ 0.84 (rough), crystal boules 0.27 (smooth).
  - That is glTF's own metallicRoughness packing, so the map goes in as `metallicRoughnessTexture`; red stays in it, and the editor scales the non-metal reflection by it. Maps whose alpha averages below 0.9 are an older layout with other meanings and are left out.
- **Layers (`0xB616DC5A`, "GetValues"; names from Meddle):** absent for one layer (Meddle names `0x669A451B` for that), `0x1DF2985C` two layers ("multi"), `0x941820BE` "alpha multi" (the newer texture layout).
  - Two-layer materials blend ColorMap1/NormalMap1/SpecularMap1 in by the **vertex colour's alpha** (0 = first layer only; RGB stays 0.5), sampled with the **second UV set**: the UV element is half4, z/w is the second set.
  - Checked: Queen's Rest's trim material has alpha 0.5–1 and its second layer is the ornate trim; the Valentione cake's icing has alpha mostly 0 and its second layer is the decoration.
  - Of 3,440 furniture materials, 61 have a ColorMap1; 38 of them name a different texture than ColorMap0 (the rest repeat it). The house shells have none.
  - The glb carries the second layer in the material's `extras.layer1` (texture indices) and the meshes' `_UV1` and `_BLEND` attributes. The editor mixes them in the shader.
- **Crests (`bgcrestchange.shpk`):** ColorMap1 is a placeholder crest (`crest_dummy_d.tex`), placed by the vertex alpha. The Company Chest's placeholder is fully transparent, so nothing shows until the game fills in the Free Company's crest. MakePlace saves don't carry a crest, so the editor draws the item without one.

- **Colour decoding (gamma 2):** bg.shpk writes texture × `g_DiffuseColor` (+ vertex colour in some variants) to the G-buffer as stored, and the room composite squares it. The glow is written as √(glow colour × colour² × mask) and squared again. So colour textures, `g_DiffuseColor`, dyes and the glow's colour × mask are squared, not sRGB-decoded (0.5 → 0.25, where sRGB gives 0.21). The editor loads them raw and squares them in the shader (`GAMMA2`, on materials whose shader name starts with `bg`).
- **Constants:**
  - `g_DiffuseColor` 0x2C2A34DD: float3 tint, usually white, squared with the texture (above). For dyeable materials it is sometimes a stain colour.
  - `g_AlphaThreshold` 0x29AC0223: > 0 means alpha cutout.
  - `g_EmissiveColor` 0x38A64362: float3 **linear**, can be well above 1 (e.g. 12.25, 6.31, 0.69 on the Pendant Wall Light bulb). It is the glow colour, masked per texel by the specular map (`_s.tex`):
    - Default layout: the mask is **specular alpha**.
    - With key `0xB616DC5A = 0x941820BE` ("alpha multi"; specular alpha is always 1 there) the two layers are mixed by the **second normal map's alpha**, moved by the vertex colour's alpha × 2 − 1, and so are their glow colours (bg.shpk's pixel shader 1931). The second layer's is almost always none, so the glow is 1 − that mix: 0.5 in the vertex alpha leaves the picture's mask, 1 takes the glow away (the Retainer Cartonnier never glows). Specular blue, once taken for the mask, is metalness there too. The second layer, and that mask, lie at the second UV set. The builder bakes the glow into one picture (`extras.glowBy`); where the layers have different pictures or UVs (the Exciting Balloon, the Armorcraft Forge's coals) the viewer mixes them (`extras.layer1` with `mask` and `glow`).
    - With two plain layers (`0x1DF2985C`) each layer's glow is `its colour² × g_EmissiveColor` (the second's is `0xAA676D0F`), mixed by the vertex alpha, without a mask (pixel shaders 5 and 1929): the Smithing Bench's embers glow in the second layer only.
    - Many non-glowing materials still have `g_EmissiveColor = 1,1,1` with an empty mask, e.g. the Cask Rack.
    - Exported as glTF `emissiveTexture` = diffuse × mask and `emissiveFactor` = the colour; above 1, colour / max with `KHR_materials_emissive_strength` = max. The raw value goes in `extras.emissive`. The editor shows the glow in Lit mode only.
  - 0xBFE9D12D (cb0[19].y, default 1): the **glare weight**, how much of the glow the game's glare spreads around it. bg_0060.asm writes `max(weight, 2/255)` to GBuffer4's alpha beside the glow, and the room composite passes `weight × glow / the lit colour's largest channel` on in its alpha to the glare's bright pass. House window and door glass 1, the door's bil_com_m0000_5n 0.7, the Simple Arched Window 0.5. Exported as `extras.glare` on glowing materials.
  - 0x8981D4D9: detail-texture layer index into `bgcommon/nature/detail/texture/detail_d_array.tex`. These are grain masks with no colour, so we ignore them.
- **Shader keys:**
  - `0x4F4F0636 = 0xBD94649A`: diffuse × vertex colour × 2 (vertex colour 127 = neutral). Used e.g. for pink flowers.
  - `0xB616DC5A = 0x941820BE`: newer bg texture layout: two layers mixed by the second normal map's alpha, which also masks the glow (see `g_EmissiveColor`).
- **Normal maps** (`_n.tex`, mostly BC1): only X/Y are stored, in red/green, in the DirectX convention (blue is not Z). For glTF, rebuild Z = √(1 − x² − y²) and flip green.
- **Shaders:**
  - `bgcolorchange.shpk`: dyeable. **Texture alpha is the dye mask**: `rgb × mix(1, dyeColor, alpha)`. Never a cut-out, even with `g_AlphaThreshold` set (0.5 on the Glade Sideboard, whose handles and legs are 0): the shader's only discard is its fade-in dither (`m_DitherAlpha`). dyeColor is the item's dye, else its default stain (section 5), else `g_DiffuseColor`. The glow is in the dyed colour too (pixel shader 3: the Faerie Pendant Wall Light's grey flowers glow pink).
  - `lightshaft.shpk`: a window's beam of daylight, crossed sheets 3 to 4 m long reaching out of the window along the mesh's +Z. Vertex colour red = how far along (0 at the window, 1 at the end), alpha = brightness (0 at the ends and the sheets' edges); UV u runs 1 at the window to 0 at the end. Material constants: `0x827BDD09` (cb0[0].xyz) the shaft's length along its axis, (0, 0, 3) or (0, 0, 4); `0x5926A043` / `0xC02FF1F9` (cb0[1], cb0[2].xyz) the dust texture's U and V per metre in the world, (0, 0, −0.25) and (0, −0.25, 0); `0x17A52926` (cb0[2].w) a strength, 0.5; `0xD27C58B9` (cb0[3].xyz) colour; `0x71DBDA81` (cb0[3].w) brightness edge-on, 0.025; `0x14D8E13D` (cb0[4].xy) the dust's scroll (50, −25), rounded to whole texture lengths, × the shaft time g_Parameter[0].w, so that time can wrap unseen; measured against the game, it runs 0.00101 a second (about seconds / 1000): the dust's picture repeats every 40 s. Textures: `_n_lightshaft_s0_000.tex` (streaks, bright at u = 1) and `_n_lightshaft_s1_000.tex` (cloudy dust, mean 0.5). The window material's key `0x0DA8270B = 0xC6017195` picks lightshaft_0001's vertex shader: each vertex goes back along the axis by its share (red) and out as far along the daylight's direction, so the beam always runs with the rays; × (n · v)² from the edge-on value to 1, the sheet's own normal turned from the mesh's axis onto the rays (the instance's rotation left out); × saturate(axis · ray)², so a window the rays graze has none. Pixel: streaks × dust × that, alpha 0. lightshaft.shpk has one pass, `0x2D0C1A37`, in pass slot 10, which it shares only with 3dui.shpk (the in-world UI), after the light passes (slot 3), water and fog (8, 9): the shaft is added to the finished picture after the tone curve, in the display's values. Against nine game frames with the dust matched (south window, 11:49), that fits the beam's rise over the dark wall, the white wainscot and the floor alike (game ÷ editor 0.8 to 1.3; multiplying the picture gave 3.3 against 1.15, light × the surfaces' colour 0.64 against 0.39, adding before the tone curve 0.04 against 0.35). It shows on the window glass too. Its overall strength (instance colour, time of day) and colour (the game's is a little warmer) aren't read: the strength is fitted to two shots near noon.
  - `bguvscroll.shpk` with two layers (the Phasmascapes, the Exciting Neon Wall Light): the second layer is the picture, mixed over the first by its normal map's alpha: colour `mix(c0, c1, a)`, glow `mix(c0² × glow 0, c1² × glow 1, a)`, no mask. `0x9A696A17` (xy, zw) moves each layer's UVs a second. Where `g_AlphaThreshold` is set, the moving first layer's alpha cuts (the wall light's stars go on and off in turns).
  - `bg.shpk` and the rest: texture × `g_DiffuseColor`.
  - Some vertices have no normal (0, 0, 0: where a leaf card meets its twig, in 65 items). The game normalizes per pixel, so the other corners' count; normalized per vertex the whole triangle turns black.

**`water.shpk`** (pool, fountain and bathtub water): no colour texture. Two wave normal maps (the second, e.g. `bgcommon/nature/water/texture/_n_wave_200a.tex`, is a true normal map), and constants read as: `0xBA163700` the water's colour (linear RGB), `0xD315E728` a darker, deep colour, `0x4AD899B7` the wave map's tiling (3.333 × 3.333), `0x0FF95B0C` its scroll speed (0.1, 0.1). Water meshes have no UVs (the game's shader takes the waves from the position): the editor gives them their position in metres, one wave map per 3.333 m (`0x4AD899B7`); without UVs the normal map read garbage, sparkling white dashes. Water isn't solid: walking goes through it and clicks pass it. Only faces turned up are drawn (the level of a pool, pond, bathtub or tank): the game also uses this material for aquarium tank sides and showcase glass, which drawn as water came out as milky, striped sheets. The editor draws it see-through and softly glossy in that colour (roughness 0.25, waves at half strength: a near mirror showed the railings and lamps above as hard white streaks), reflecting the room, with the waves drifting; the game's refraction and foam aren't drawn.

## 8. TEX (texture)

- **Header (0x50 bytes):**
  - u32 at 0x04 = format, then u16 width and u16 height at 0x08.
  - u32 at 0x1C = offset of mip 0 (0 means 0x50).
- **Formats:**

  | Format | Code | Pillow decoder |
  |---|---|---|
  | BC1 | 0x3420 | `bcn 1` |
  | BC2 | 0x3430 | `bcn 2` |
  | BC3 | 0x3431 | `bcn 3` |
  | BC4 | 0x6120 | `bcn 4` |
  | BC5 | 0x6230 | `bcn 5` |
  | BC7 | 0x6432 | `bcn 7` |
  | BGRA8 | 0x1450 | — |
  | BGRX8 | 0x1451 | — |
  | L8 (grey, effect textures) | 0x1130 | — |
  | A8 (white with this alpha, effect glows) | 0x1131 | — |

## 9. MakePlace saves (`MakePlace/Save/*.json`)

- **`interiorFurniture[]`:**
  - `itemId`, `name`, and `transform.{location, rotation (quat xyzw), scale}`.
  - `properties.color` is the dye as `RRGGBBAA` hex.
  - `attachments[]` holds nested items, such as things on tables.
  - `properties.material = {name, itemId}` is wallpaper/flooring applied to an item, e.g. Blank Minimalist Partition. Resolve the item via `Item[14]` → `HousingInterior` (key, type 9 = wall / 10 = floor). It replaces the placeholder material `bgcommon/hou/dyna/mat/wl/0000/…` (or `fl/0000`) on the item's material-change meshes.
- **`interiorFixture[]`:** `{type, level, itemId, name}`. `type: "District"` gives the interior style. `level` is "Basement", "Ground Floor" or "Upper Floor".
- **`houseSize`:** "Small", "Medium", "Large" or "Apartment". Small has only Ground Floor and Basement, Apartment only
  Ground Floor. MakePlace uses "Apartment" for Free Company private chambers too; an apartment save also has a
  `Side Door` fixture ("Chamber Door", itemId 0), the room's fixed door.
- **Fixture entries:**
  - `District` (level `""`): the interior style. MakePlace writes "Mist", "Lavender Beds", "Goblet", "Shirogane", "Empyreum", "Minimalist", "Dark Minimalist".
  - `Wall`/`Floor`/`Light`: one per level.
  - `Door`/`Window`: one per house. Newer saves keep them in `interiorFixture` (level "Main"), older ones in `exteriorFixture`.
  - Older saves add `color: ""` to every entry.
- **Choices, from the game (Item columns 9 name, 10 icon, 14 AdditionalData, 15 ItemUICategory):**
  - Walls, floors and ceiling lights: UI category 73/74/75. AdditionalData is a `HousingInterior` row (type 9/10/11).
  - Windows and doors: UI category 67/68. AdditionalData is a `HousingExterior` row (type 3/4).
  - Exterior wall sets: UI category 66, a `HousingUnitedExterior` row. Each brings its own door and windows.
- **Interior placeholders:** each interior places its district's door and window with key 0001 (`bgcommon/hou/dyna/<s1h0|w1h0|…>/(dor|wid)/0001/…_c?_…`). The house's own door and window replace them.
- **Units:** locations are in metres × `interiorScale` (`exteriorScale` outdoors). Older saves use 100 (centimetres), newer ones 1. `scale` is not affected.
- **Axes** are Unreal's: Z-up and left-handed.
  - Position: `(x, y, z)` → three.js `(x, z, y)`.
  - Quaternion: `(-qx, -qz, -qy, qw)`.
  - Scale: `(sx, sz, sy)`.
- Game files (lgb/sgb) are already Y-up.

### Float distance (which floor items settle, and how far)

The game's own rule, read from its code (exe of 2026.11.25; the addresses are RVAs) and not yet tried in the running game. It gives the height players measured for 526 of the 547 items of a public list.
- **When:** for every item as the house has loaded and as the housing menu closes (pass 0x72FA90), not while it is being placed. The editor does it to the item let go, with Settle on.
- **Which:** HousingFurniture categories 12, 13 and 16 (furnishings, tables, rugs).
- **How** (0x7302E0): one ray straight down from h above the item's origin to h below. The first surface hit that faces up takes the item, to the very height of the hit; with none, the item floats where it is. Only the house's collision counts (`collision.js`: stairs are ramps), never furniture.
- **h**, the float distance (0x730FB0), is in the item's scene file:
  1. its first direct child of type 75 (a sphere for casting): the smaller of its x and z scale (+36, +44), in metres. Its place doesn't matter.
  2. else its first direct child of type 1 (a model): half the shorter horizontal side of the model's first bounding box (section 6) × that child's x and z scale.
  3. else half the shorter side of the box round all of it: six items, of which only the Blunderville Hammer is a floor item.
- **Not as in the game:**
  - Only the item let go settles. A height typed in, items as a save has them and items moved along with another stay in the editor, where the game would put them on the floor if it is within their float distance.
  - Wall-mounted items (15): the game looks along the item's own Z from 1 m in front to 1 m behind, for collision of the wall material (0x100000), and keeps the turn (0x730460). The editor reaches 0.3 m back and turns the item flat against the wall.
  - Tabletop items (14) settle onto tables and floors in the game, when newly placed or moved, and yard items onto the ground. The editor leaves both where they are.
- **MakePlace** settles nearly the same items (those it tags FloorSnap: 660, of which 607 are among the 715 of these categories), rounds the height to a centimetre and takes h from the box of the whole model, but for 53 items with a number of its own. For 69 of 714 items that is over 1 cm off the game's (Riviera Bathtub 1.44 m, the game 2.07; Bearskin Rug 3.14 m, the game 1).

**Effects:** section 13.

## 10. Known gaps

- Crests: there is no crest to show (see section 7). `bguvscroll.shpk` with one layer (the Cosmochair's screen and 12 more items) doesn't scroll.
- Lamp table: lamps and windows aren't three.js lights (three.js writes every light into every shader: seconds to build, Firefox freezing meanwhile, and a rebuild whenever the number changes). They are rows of a float texture (11 texels each: position and reach; colour and falloff exponent; direction and cone; inner cone or the window mask's place, the storey's band and the light's switches; window half-width; half-height; the shadow tile's matrix, 4 texels; its number, near, far and texel size) that every shader loops over, up to 128, nearest first, fading out from 8 to 14 m beyond their reach. Windows light as the game's plane lights (section 5): parallel rays through the light's mask, 1.59 × the light's size (fitted on one window; not checked on the others), packed 3 bytes to a float after the falloff table; while it isn't loaded, through an ellipse 1.4 × the light's size, its outer fifth fading in. Their strength × 0.77 (the plane lights' scale isn't read: fitted to the south window's patch). A window the rays reach from the room side lights nothing here (the game's shader doesn't check the side). Only the 4 shadow lamps stay three.js lights (stand-ins when there are fewer), so the shaders never change while a house is open; in Firefox the build when Lighting is switched on went from 12 s to 2.5 s.
- Window lights (plane lights, placed windows too) don't follow the light level: by day at noon's strength, off at night.
- Lamp shadows: the lights with the game's "shadows from objects" flag (+89: the house's ceiling lamps and some furniture lamps, as in the engine's live lights), the 4 that light the view most (always that many: a change in the count recompiles every shader, a freeze of a second or more). Filtered as the game does: nine comparison taps on a small disc turned per pixel, doubled here by their mirror image where the game averages over frames; the map size is not the game's (unknown). Spot and plane lights with the flag, the 8 that light the view most, get their own tile of the shadow atlas, the house alone casting: a spot's in perspective across its cone, a window's along its rays, starting at its shadow clip range (+92) out along the rays (its bars are in its mask), or 3 cm behind the window while its mask isn't loaded (its bars cast, its pane and the wall don't).
- Light shafts: drawn by day with the game's bending, facing and dust drift, added after the tone curve as the game's (section 7, `lightshaft.shpk`), with one fitted strength (1.3: the two shots near noon ask for 1.48 and 1.13; other times of day not compared). The beam's colour is the material's alone (the game's comes out a little warmer).
- The global `.envb` (time of day) isn't used.
- Glare: one Gaussian (sigma 0.83% of the picture's height, strength 3 × the glare weight), fitted to three noon shots of window glass, not the game's chain of sizes and threshold. Window glass by day also glows 1.5× its material and gets an even light in the window light's colour. That is fitted too: the game's G-buffer holds the glow at 1×, and what lights the glass in game is not known (its window light skips what lies behind the light's plane, and the glass is 4 cm behind it). Glare on and off in the game's settings looked the same. Lamps glare too, by their weight, unchecked against the game apart from the six reference shots (slightly better: the front door's ΔE 1.96 → 1.86).
- Effects (section 13): the sun's shadow on the two lit ones, the smoothing of a trail of points and weapon trails aren't drawn. Colours that pulse and what plays once when an item is used: section 5, Moving parts.

## 11. After a game patch

The importer builds everything on demand from the installed game, in a web worker. Results are kept in the browser's Cache Storage under `plot-planner-game/<FORMAT>/<game version>`, so a patch automatically means fresh builds, and new items show up as soon as the catalog is rebuilt, which also happens automatically.

1. If the browser console shows build errors or names look wrong, a sheet's columns probably moved. Fix the column constants in `web/game/library.js`, `shell.js` and, for the characters' gear, `gear.js`, and update sections 3 and 12.
2. If items go missing, check the SGB heuristic (section 5) and the asset paths (section 4).
3. If you change what the builders output, bump `FORMAT` in `web/game/worker.js` so old caches aren't reused. It drops everything, so for characters alone bump `CHARA_FORMAT` instead, for the house shells alone `v` in `shell`, for the house options the number in `fixtures-3.json`, for the list of gear the one in `gear-3.json`, for the collision `COLLISION_FORMAT`. The built-in characters, the minions and the last 24 characters made are kept, the others deleted.

## 12. Characters: skeletons, animations, bodies, gear

Built by `web/game/chara.js` (skeleton, meshes, animations into one skinned, animated .glb) with `web/game/havok.js` (the Havok reader). Test page: `web/chara.html`. Verified for Miqo'te (c0801 female, c0701 male).

**Paths** (`r` = race code, e.g. 0801):
- Skeleton: `chara/human/c{r}/skeleton/base/b0001/skl_c{r}b0001.sklb` (106 bones for c0801).
- Face and hair bones are separate skeletons, attached under the body's `j_kao` (head). Their id is not the face/hair id: look it up in `chara/xls/charadb/faceSkeletonTemplate.est` / `hairSkeletonTemplate.est` (`u32 count; count × (u16 id, u16 race); count × u16 skeleton id`). Miqo'te female face 1 → `skeleton/face/f0002/skl_c0801f0002.sklb`. Many hairstyles have no bones of their own: the table then gives 0, or 1, a skeleton the game doesn't have.
- Face `chara/human/c{r}/obj/face/f{id}/model/c{r}f{id}_fac.mdl` (materials in `…/material/`, no version folder); hair `…/obj/hair/h{id}/model/c{r}h{id}_hir.mdl`, tail `…/obj/tail/t{id}/model/c{r}t{id}_til.mdl` (materials in `…/material/v0001/`).
- Body and underwear exist only for some races: Miqo'te wear the Hyur ones, `chara/equipment/e0000/model/c0201e0000_{top,dwn,glv,sho}.mdl` (female) or `c0101…` (male). Their skin material is `chara/human/c0201/obj/body/b0001/material/v0001/mt_c0201b0001_a.mtrl`. The game reshapes them with the race deformer, `chara/xls/boneDeformer/human.pbd`:
  - `i32 count`; `count × (u16 race, u16 link, i32 offset, f32 unknown)`; `count × (u16 parent, firstChild, nextSibling, deformer)` links (a tree of races, `0xFFFF` = none; Miqo'te female 0801 is under Hyur female 0201).
  - At `offset`: `i32 boneCount; boneCount × u16 name offset` (from `offset`), padded to 4, then `boneCount × 12 f32`: a 3×4 row-major matrix (translation in the last column) per bone, relative to the parent race. Bones not listed use their nearest listed ancestor's.
  - The tree says whose models, gear and skins a race wears when it has none of its own: the nearest of its ancestors that has them. Lalafell woman 1201 → 1101 → 101; Hrothgar man 1501 → 901 → 101; Miqo'te woman 801 → 201 → 101. (Only an ancestor's can be reshaped: the Hyur woman isn't one of a Lalafell woman's, and her shirt would stay at its own size, the collar 1.4 m up.)
  - Hats on Hrothgar and Viera have deformers of their own, after the last matrix: `EPBD`, `u32 1`, `u32 size`, `u32 0`, then a flatbuffer whose third field lists tables of {u16 race, u16 the race it descends from, the kinds of hat (u32 each: bits 41–43 of the head's flags, section 12), a tree like the file's own (its offsets from its own start) with the kind in the race's place}. A hat of that kind with another race's model goes down from the kind instead of the race, and so does a body's piece with a hood in place of the hat. Only the head, jaw, ears and hair roots differ: on a Hrothgar man hats sit 3.9 cm higher and further back on average, on the others about 1 cm off.
  - A body vertex moves by its bones' matrices blended by weight; the result binds to the race's own skeleton. Without it the neck opens a gap against the face.
- Movement animations: `chara/human/c{r}/animation/a0001/bt_common/resident/idle.pap` (`cbnm_id0`) and `move_a.pap` (`cbnm_01f_lp0` walk, `cbnm_01b_lp0` walk back, `cbnm_02f_lp0` run, `cbnm_sprint_lp0`, `cbnm_jump_1/2/3`); `move_b.pap` (strafe, turn) only for some races.

**.sklb:** magic `blks`; version `0031`/`1031`: `u32 unk, u32 havokOffset` at 8 (version `0021`: u16s at 8 and 10). The Havok data runs from `havokOffset` to the end. Version `0031` also has the skeleton's own id (u32 at 20) and, from 24, up to four i32 race codes whose animations stand in for those it lacks (−1 = none; the last is the nearest: Au Ra woman 1401 has 101, 801). `chara.js` takes missing strafes and turns from them, fitted to the race's own rest pose. Lalafell women have no movement animations and take the men's. Bones are matched by name: some skeletons lack the tail's five bones (`n_sippo_a`–`_e`; 101 bones instead of 106: Highlanders, Roegadyn women, Lalafell, Viera), so the same index can be another bone.

**.pap:** magic `pap `; `i32 version; i16 animationCount; u16 modelId; u8 modelType; u8 variant; i32 infoOffset (26); i32 havokOffset; i32 timelineOffset`. Then per animation 40 bytes: `char name[32]; u16 type; i16 havokIndex; i32 face`. Havok data in `[havokOffset, timelineOffset)`; `havokIndex` picks the binding.

**Havok binary tagfile** (signature `1E 0D B0 CA CE FA 11 D0`, tagfile version 3):
- A stream of tags, each a packed int: 1 = file info (version), 2 = type, 4 = object, 7 = end.
- Packed int: first byte bit 0 = sign, bits 1–6 = value, bit 7 = more; then 7 bits per byte.
- Strings: packed length, or a negative index into the strings seen so far (starting `["string", ""]`).
- Types: name, version, parent type index, members (name, type code, tuple size if tuple, type name if object/struct). Type codes: 1 byte, 2 int, 3 real, 4–7 vec4/8/12/16, 8 object, 9 struct, 10 string; `0x10` array, `0x20` tuple.
- Objects: type index, a bit field of which members are present, then the members. Arrays of structs are stored by column. Int arrays have one extra packed int before the values.
- The root is `hkRootLevelContainer`; its `namedVariants` holds `hkaAnimationContainer` (`skeletons`, `bindings`). Skeleton: `bones[].name`, `parentIndices`, `referencePose` (12 floats per bone: translation xyz w, rotation xyzw, scale xyz w). Binding: `transformTrackToBoneIndices`, `animation`.

**hkaSplineCompressedAnimation** (all the movement animations): `duration`, `numFrames` (30 fps), `numberOfTransformTracks`, `maxFramesPerBlock`, `blockOffsets`, `maskAndQuantizationSize`, `data`.
- Per block: per track 4 bytes (quantization byte: position `&3`, rotation `>>2 &15`, scale `>>6`; then position, rotation, scale flags), padded to 4.
- Position/scale flags: bit i = static axis (one float), bit i+4 = spline axis. Rotation: high nibble = spline, low = static.
- A spline: `u16 n, u8 degree, (n + degree + 2) knot bytes` (in frames), padded; per spline axis a `min, max` float pair (static axes a float, interleaved in x, y, z order); then `n+1` control points of 8 or 16 bits per spline axis, mapped into [min, max]; padded to 4.
- Rotations: POLAR32 (4 bytes, almost all tracks), THREECOMP40 (5), THREECOMP48 (6, aligned to 2), uncompressed (16). Control points are evaluated as a B-spline (NURBS book A2.1 for the span) and normalised.
- Track values are local (parent-relative) transforms.

**Character shaders** take their colours from the character's settings, not textures: `skin.shpk` (tinted `_base`), `hair.shpk` (hair, tail, brows: colour setting, cut out by the normal map's alpha; one-sided: the hair is layered shells; `_mask` alpha shades the strands), `iris.shpk`, `character.shpk` (colour table in the material). `charactertattoo.shpk` and `characterocclusion.shpk` meshes are overlays on the face (below). Hair highlights go where the hair normal map's blue channel is set.

As the shaders compute the colour (disassembled; every colour setting is a palette byte / 255, squared by the game; textures are squared too, not sRGB-decoded):
- skin: `_base`² × lerp(1, skin², normal blue), lerped to lips² by normal alpha × the lip colour's alpha, × `g_DiffuseColor`² (1.4 on every skin material, so 1.96). Cut out where `_base` alpha is under `g_AlphaThreshold`: 0.5 on every face (3–9% of each face texture is cut; on an Au Ra the pointed scale cards beside the brows), none on bodies.
  - Face paint: lerp(colour, `g_DecalColor`.rgb, decal red × `g_DecalColor`.a) on the face's second UV set (TEXCOORD0's zw, passed on unchanged; outside 0–1 where there is no paint), before × `g_DiffuseColor`². The decal is `chara/common/texture/decal_face/_decal_{n}.tex` (BC4, 1–69 exist), n = customize byte 24 & 0x7F (the top bit mirrors it: drawn as 1 − u, a guess); the colour is human.cmp block 4 at customize byte 25 (the whole byte, as the lips; alpha the strength). Paint 4 is a soft blush under each eye.
  - Relief: the normal's x and y × lerp(1, muscle setting (`m_SkinColor`.w), vertex colour x): full on faces.
  - Roughness: `_mask` green (× 0.7 on the lips, `0x3632401A`), soft-lit by the green of the skin tile (`chara/common/texture/tile_orb_array.tex`, 64 layers of 64²; layer `0x4255F2F4`, 63 on every skin material read: green 0.99, so about the square root of the mask's); F0 0.04. The second pass scales the whole highlight (lights, camera light and reflection) by `_mask` red × vertex colour z (1 on skin) × (0.7 + 0.8 × luma(colour)), luma by 0.29891, 0.58661, 0.11448. Its diffuse: colour × (blurred light + camera light + ambient × AO^(1 − min(colour, 0.7)) × 0.75).
  - Camera light (`InstanceParameter.CameraLight.DiffuseSpecular`, 0.03 0.03 0.03 0.034 in LightDump): from 0.2 m above the camera; diffuse 0.03 × (saturate(0.5 N·L + 0.3)² + 0.36), its shine as a light's at 0.034. Not blurred, no AO.
  - Light passes skip AO for the character shader type (id 32–63, i.e. id >> 5 is 1). Everything else takes it as its material's `g_SSAOMask` says, from the lights that take it (see **Ambient light** above).
- **Skin blur** (shader package 0xe6c2a79d, two passes, across then down; Jimenez's separable subsurface scattering): it blurs LightDiffuse (the lights' diffuse light, before the colour) of every pixel whose shader type has a SubSurfaceWidth. `common/graphics/texture/-sss_kernel_ssst.tex` (32 × 64 RGBA half floats) holds a row per subsurface profile: 13-tap kernel in columns 0–12, the 9-tap one the passes use in 13–21 (rgb weights, a the offset, 2(i/8)²: 0, 0.031 … 2), a 6-tap one in 22–27, and a transmission profile in 28–31. 49 rows are the human profile (row 0: centre weights 0.536, 0.625, 0.749, red spreading furthest). One offset unit is SubSurfaceWidth × proj[0][0] × 0.01 / depth of the screen (at most 1/36); across, × proj[0][0] / proj[1][1]. A tap of another shader type counts as the centre; one at another depth is pulled toward the centre by saturate(|Δdepth| × SubSurfaceWidth × proj[0][0] × 30). Each pass outputs lerp(centre, blurred, SubSurfacePower × (UseSubSurfaceRate > 0 ? `_mask` blue : 1)). SubSurfaceWidth, SubSurfacePower, UseSubSurfaceRate, BackScatterPower and the profile come from `g_ShaderTypeParameter` (128 bytes per shader type), filled while the game runs: the executable names the fields but no file.
- hair: `_mask` alpha² × lerp(hair², highlight², saturate((normal blue − 0.015) × 1.015)) × vertex colour (linear, as stored: 0.7–1 on the hair read, 0.2–1 on a Miqo'te's lashes) × `g_DiffuseColor`² (1.4, so 1.96). Shine (G-buffer 1 x): `_mask` red², about 0.1 on lashes. Alpha test: normal alpha (mip bias −4) × lerp(vertex alpha, 1, cb0[15].x) against `g_AlphaThreshold` (0.75 on hair; 1.0 on brows and lashes, which carry an extra shader key: drawn blended).
- tattoo (`charactertattoo.shpk`, G-buffer colour only, blended by normal alpha × vertex alpha): lerp(vertex colour, feature colour², normal blue) × `g_DiffuseColor`². `g_CustomizeParameter` is 7 float4: skin (w muscle), lips (w strength), hair, highlights, left eye, right eye, feature colour (human.cmp block 3 at customize byte 13), each squared; checked against a dump. Faces use it with a black vertex colour on the lash texture (`etc_b` on the Au Ra): the dark lash line.
- eyelid shade (`characterocclusion.shpk`, `chara/common/texture/eye/eyelids_shadow.tex`, `etc_c` on faces): multiplies G-buffer 2 (the colour, stored as a square root) by lerp(1, vertex green, a) and G-buffer 1 x (shine) by lerp(1, vertex blue, a), a = the texture's alpha × vertex alpha. Vertex colour (255, 178, 255) on the Au Ra, (255, 127, 255) on a Miqo'te: the colour under the lid × 0.49 and × 0.25 at most. The editor multiplies the lit picture by lerp(1, green, a)².
- skin on a Hrothgar's body (version key `0x380CAED0` = `0x57FF3B64`): fur. `_base`² × lerp(lerp(1, lerp(hair², highlights², `_mask` alpha), normal alpha), skin², normal blue): the pattern in the mask's alpha takes the highlight colour.
- skin, muscle tone (Hyur and Roegadyn): the normal map's x and y × the size from the racial scaling (below, 0.4–2.5), on the body only.
- iris, two colours: the left eye's colour × vertex red + the right's × vertex green; the iris mesh is pure red on the left eye and pure green on the right.
- iris: `_base`² × lerp(white, eye colour², `_mask` blue), the white being cb0[2]² (`0x11C90091`, 0.8 0.777 0.764 on the eyes read) × lerp(1, skin², lerp(cb0[8].z, cb0[8].w, luma(skin²))) (`0x1A60F60E`, 0.3 and 0); the second pass multiplies by `g_DiffuseColor`² (1.4, so 1.96). Roughness `_mask` green. A ring blended in by distance from the eye's centre isn't drawn.
- gear (table rows of 32 values, h0 to h31, blended by the `_id` texture; m = `_mask`, v = the vertex colour, squared by the vertex shader; the tile is `tile_orb_array`, slice h25 × 64, by its share h26):
  - `characterlegacy.shpk` (four of five gear materials): colour h0–2 × m.b² × v.g² × tile blue. A Phong highlight (R·L)^h3 × strength h7 × m.r² × v.b² × tile alpha, its head-on reflectance h4–6 × m.g² as it stands: no 0.04, no division by π, and the colour isn't darkened for it. With a `_d` texture (minions, most monsters) the colour is × `_d`² with no m.b, and `_s`², if there is one, is the shine's colour; with the key `0xC8BD1DEF` = `0xA02F4828` the `_s` is a mask (red² the strength, green² the colour).
  - `character.shpk`: GGX. Colour h0–2 × m.b² × v.g² × tile blue (× `_base`²), diffuse × h11 × (1 − metal); roughness from h16 and m.g, the tile's green as a soft light on it; metal h18; everything that shines × h4–6 × m.r² × v.b² × tile alpha, which goes above 1 (a silver dye: 4.4).
  - The editor bakes both as GGX (`KHR_materials_specular`, its colour factor 25 so the texture holds the reflectance itself): for the Phong lobe roughness (0.4 / (h3 + 0.85))^¼ and strength × 1.75 / (h3 + 0.75). Left out: the vertex colour's green and blue, which darken the inside of a piece and its hems, and the sheen (h12–14).
- see-through gear: a = the normal map's blue × lerp(vertex alpha, 1, `0xAD94E254`), plus `g_AlphaOffset` (`0xD07A6A65`) × (1 − |N·V|)^`g_AlphaAperture` (`0xD62BF368`): denser edge-on. With the shader flag `0x10` a material is drawn in the see-through passes too, with the opacity a / `g_AlphaThreshold` (a itself without a threshold); without the flag what is under the threshold is cut out.
  - `characterglass.shpk` (lenses): what's behind × (1 − a) + the room's even light × a, all × the table's colour (× h11), plus its shine; no light from lamps. White with a = 0 is clear glass. It also bends what's behind and has a sphere map: not drawn.
  - `charactertransparency.shpk`: `character.shpk`'s light with the opacity a (print sheets over a shirt, veils).
  - `characterstockings.shpk`: opaque; the wearer's own body skin (read with the mesh's second UV set, usage 4 index 1) mixed with the cloth by a before lighting. The editor draws the skin, then the cloth over it.
  - `characterscroll.shpk` (three items): `character.shpk` with a moving glow; the movement isn't drawn.

**Face animations:** `chara/human/c{race}/animation/f{face skeleton}/resident/face.pap` (`cfxf_*` expressions, `cfxb_blink1`, `cfxl_lip_*`). They are additive (`blendHint` 1: translation added, rotation after the rest rotation, scale multiplied) and index the bones of the skeleton named in `originalSkeletonName` (face skeletons share one bone order). `cfxf_base` is an identity: the rest pose is the neutral face. Eye direction in the game comes from its look-at, not from these.

**Gear** (`gear.js`, `chara.js`, `dye.js`):
- Item sheet: column 17 is EquipSlotCategory (3 head `met`, 4 body `top`, 5 hands `glv`, 7 legs `dwn`, 8 feet `sho`; the rows above are pieces that take several slots: that sheet's columns 2, 3, 4, 6, 7 are head, body, hands, legs, feet, 1 = worn there, −1 = that slot stays empty); column 28 how many dyes it takes (0–2); column 47 is ModelMain (set in bits 0–15, variant in 16–31). Column 42 (EquipRaceCategory) keeps some pieces for one race or gender; the editor goes by the models there are instead.
- About 15,100 items fit these five slots, with about 13,200 different looks (slot, set, variant, dyes). Some have only a women's model (`c0201`), none only a men's: a man can't wear those. A few of those (set 85) have no Lalafell model either, and the Hyur woman isn't one of a Lalafell's ancestors. The races' starting clothes (56 items: sets 86–93, 257, 258, 581, 597, 744, 829) have one model, for that race and gender.
- Model `chara/equipment/e{set}/model/c{race}e{set}_{slot}.mdl`: the race's own if it exists, else the nearest ancestor's in the race deformer's tree (above), reshaped by the deformer.
- `chara/equipment/e{set}/e{set}.imc`: `u16 count, u16 part mask`, then 5 × 6 bytes for the default and each variant: `u8 material folder` (`material/v{NNNN}`), `u8 decal, u16 attribute mask` (10 bits: the optional parts a to j, below), `u8 VFX` (a glow effect, 58 items; the editor doesn't draw them), `u8 material animation`. A decal over 0 is an emblem (28 items: the Ironworks sets, Scion outfits, Collegiate Blazers...): `chara/common/texture/decal_equip/-decal_{NNN}.tex`, on materials whose key `0xD2777173` (GetDecalColor) is `0xF35F5131`: colour = lerp(colour, rgb², alpha) at the second UV set, unscaled, where that lies in 0–1. Material names may be another race's (`mt_c0101e6169_top_a.mtrl` on a c0201 model).
- `characterlegacy.shpk` / `character.shpk`: colour from the colour table, per pixel by the `_id` texture (red / 17 = row pair p; green from row 2p + 1 at 0 to row 2p at 255), times `_d`² if present. Cut out (when the material has `g_AlphaThreshold`) by the normal map's **blue** in both shaders, times the vertex alpha (above); never by `_d`'s alpha or the normal map's alpha (the legacy shader's row index). The pyjamas' buttons, lace hems and chains are shaped by it.
- The optional parts' attributes are `atr_mv_a`…`j` on hats, `tv` on the body's piece, `gv`, `dv`, `sv` on hands, legs and feet.
- **What pieces hide of each other and of the body:** `chara/xls/equipmentParameter/equipmentParameter.eqp`, a u64 per set in blocks of 160 sets; the first u64 is a mask of the blocks present (bit b: sets 160b to 160b + 159), set 0 reads as 1, and a set the file doesn't have keeps `0x003FE00070603F00`. Bits: 0–15 body, 16–23 legs, 24–31 hands, 32–39 feet, 40–63 head; each slot's come from the piece in it, or from the body's piece when it replaces that slot (bits 8, 9, 10 clear: legs, hands, head), or from the legs' for the feet (bit 21 clear). The game (functions at 0x448000–0x449C1C, the bits put together at 0x42C0E0; build of 2026-12-01) then switches attributes and shape keys on each model; `wornParts` in `gear.js` is that, bit by bit. The head's bits 41–43 are a number: 1 and 5 hide the top of the hair (`atr_kam`, with `shp_hib` pressing the rest flat; 5 not on Hrothgar and Viera), 2 and 4 the hair (4 the beard too), 3 the whole head, 6 the top and back (`atr_bak`). Bits 50–53 keep the ears (Hyur to Roegadyn, Miqo'te, horns, Viera), 56 and 57 show the hat on a Hrothgar and a Viera at all.
- **Strips of skin over the seams** (0x449C30–0x449F73): a piece with a model of the race's own and one reshaped from another race's don't meet exactly. Where two such neighbours touch, the game shows a strip of skin under them: `atr_cn_waist`, `atr_cn_wrist`, `atr_cn_ankle` of the Hyur's `chara/human/c{0101|0201}/obj/body/b0002/model/c…b0002_top.mdl` (`b0005` for Au Ra, `b0006` for Hrothgar women; c0901 for Hrothgar men), reshaped like gear, and `atr_cn_neck` of the race's own `b0002` when the body's piece isn't the race's own. Hyur (not Highlanders), Roegadyn men and Lalafell have no strips. None either where a long glove, boot, sleeve or trouser leg covers the place, nor at the neck under a helmet that presses the collar flat. (`b0003`, about 500 triangles of a whole body, is always on in the game as a stand-in and isn't drawn here.)
- Not read: a helmet's visor (`atr_vsr` always shows), the option to hide a Viera's ears, hair that stops swaying under a hat (bits 54, 55).
- **Bones of their own:** half the hats and some tops (wide sleeves, coat tails) have bones the body hasn't, `j_ex_met_*` and `j_ex_top_*`. `chara/xls/charadb/extra_met.est` and `extra_top.est` (the hair table's format) give the skeleton's id for the set and the race **the model is for**, not the wearer's; 0 and 1 are none. The file is `chara/human/c{model race}/skeleton/{met/m|top/t}{id}/skl_c{model race}{m|t}{id}.sklb`, and its root has the name of the body bone it hangs from (but `n_ex_top`, on `j_sebo_c`). The game sways them (`.phyb`); the editor doesn't. Nearly all hats' bones hang from the head (a few from the neck or the chest).
- Dyes: the colour table's dye rows name a template (its whole number), a dye channel (bits 27–28) and which values the dye replaces (bits 0–15). `characterlegacy.shpk` reads `chara/base_material/stainingtemplate.stm` (ids 100–612, 5 values: h0–2 colour, h4–6 shine colour, h8–10 glow, h3 gloss, h7 strength), every other shader `stainingtemplate_gud.stm` (ids 1100–1612, 12 values, from h0, 4, 8, 11, 18, 16, 12, 13, 14, 19, 27, 21); formats in `dye.js`. A shine colour of 0 keeps the row's own, any other value the template hasn't becomes 0. Metallic dyes are their shine: Silver on cloth has hardly any colour (0.014) and reflects 0.71. Stain sheet ids: 1 Snow White, 2 Ash Grey, 101 Pure White.

**Minions** (`chara.js`, `buildMinion`): Companion sheet row → its Model is a ModelChara row, which gives the model and body (Gaelikitten: 139 → 988 → `m8117`, `b0001`; Starbird: 427 → 3523 → `m8386`, `b0002`; kept as constants, the sheets aren't read).
- Skeleton `chara/monster/m{model}/skeleton/base/b0001/skl_m{model}b0001.sklb`; model `…/obj/body/b{body}/model/m{model}b{body}.mdl`; materials `…/obj/body/b{body}/material/v{NNNN}/mt_m{model}b{body}_*.mtrl` (`characterlegacy.shpk`). Their `_s` texture is the shine's colour, multiplying the colour table's.
- Animations: all in `chara/monster/m{model}/animation/a0001/bt_common/resident/monster.pap`: `cbnm_id0` hovering, `*_02f_lp0` flying (`cbnm_` or `cbbm_`), `cbnm_idact1/2` what it does now and then while idle.

**Appearance** (`web/game/appearance.js`): the character creator saves `Documents/My Games/FINAL FANTASY XIV - A Realm Reborn/FFXIV_CHARA_NN.dat` (212 bytes: `u32 magic 0x2013FF14, u32 version, u32 checksum, u32 0`, the 26 customize bytes, then voice, timestamp, description). The byte meanings are listed in `appearance.js`. Notes:
- Race code = the race's male code (Hyur 01, Highlander 03, Elezen 05, Miqo'te 07, Roegadyn 09, Lalafell 11, Au Ra 13, Hrothgar 15, Viera 17) + 1 for female, as `c0801`.
- Face model = face + 100 for a race's second tribe (Keeper of the Moon face 4 is `f0104`; Hyur Highlanders have only `f0101`–`f0104`). Not so the Au Ra, Hrothgar and Viera: both tribes share the models, and the second's `f01NN` folders hold only materials (a Xaela's dark scales, `t01NN` their tails'), used in place of the model's own where there is one. Hrothgar men have faces 1–8 (the Lost 5–8), women 5–8.
- A Roegadyn woman's body skin is a Highlander woman's (c0401), though her gear comes from c0201. The Xaela's body skin is `b0101`. A Hrothgar's fur pattern (byte 20, the lip colour of others) is the material version, `v0001`–`v0005`, of the body's skin and the tail.
- Race feature type (byte 22): the tail's number (Miqo'te, Au Ra, Hrothgar); a Viera's ears, models of their own (`chara/human/c{r}/obj/zear/z{id}/model/c{r}z{id}_zer.mdl`, materials without a version folder); for Elezen and Lalafell the ears are part of the face: 1 as it is, 2–4 the shape keys `shp_etc_a`–`_c`.
- Eye colours: byte 9 the right eye, 15 the left.
- A hairstyle may use another race's materials (`c0801h0195_hir.mdl` uses `mt_c0201h0195_hir_a.mtrl`): the material's folder comes from its name.
- Colours: `chara/xls/charamake/human.cmp` is 256-colour blocks of RGBA bytes. Blocks 0–17 are shared (0 eyes, 1 highlights, 2 lips and 4 face paint, each indexed by the whole byte with alpha the strength, 3 feature colours). Then 5 blocks per tribe and gender from block 18 (`18 + 5 × ((tribe − 1) × 2 + female)`): the first is skin, the second hair (pairs: the colour, then its sheen, so the index is twice the byte).
- Size: after the 178 colour blocks (byte 0x2C800), human.cmp holds the racial scaling, 10 rows per race (row (race − 1) × 10 + (tribe − 1) mod 2), each 14 floats: a man's height at height 0 and 100 (customize byte 3), his race feature's size at 0 and 100 (byte 21), a woman's height and race feature, then bust x y z at bust size 0 and 100 (byte 23, the breast bones `j_mune_l`/`_r`, over the animation). Au Ra women 0.93–1.01, men 1.16–1.24; Miqo'te women 0.96–1.04. The race feature: the tail (Miqo'te, Au Ra, Hrothgar), the ears (Elezen, Lalafell, Viera), or muscle tone (Hyur, Roegadyn: no bone, see the skin shader). The whole character scales about its feet. Checked: at height 0, an Au Ra woman and a Miqo'te woman stand as tall as in screenshots of them.
- What the game does with a tail's or ear's size `s` (read from its code, 7.x: the bone names lie in a table, and the function that reads the bones by it applies the sizes after the animation). All of it happens to the bones' placement in the character's space, where a bone's scale reaches the bones below as a scale, but doesn't move them:
  - Miqo'te and Hrothgar: `n_sippo_b` moves to `s` times its distance from `n_sippo_a`, and is scaled (s, 1, 1): along the bone only, so a short tail is as thick as a long one. `n_sippo_c` to `_e` inherit the scale and keep their distances. A Miqo'te woman's tail at 0 (0.6) is 0.59 m long, at 100 (1.0) 0.74 m.
  - Au Ra: the same, but scaled (s, s, s).
  - Elezen, Lalafell: `j_mimi_l`/`_r` are scaled (s, 1, 1).
  - Viera: `j_zer[a-d]_b_l`/`_r` move to `s` times their distance from `j_zer[a-d]_a_l`/`_r`, and both are scaled (s, 1, 1).
  - Checked: a Miqo'te woman with the shortest tail, standing with her tail partly behind her leg, against a screenshot: it goes behind the leg at the same height. A tail of 0.6 times the length doesn't show beside the leg at all.

## 13. Effects (`.avfx`)

Flames, sparks, steam, running water and glows: `avfx.js` reads the file, `fxsim.js` works out what lives at a moment, `fx.js` draws it. 288 effects on about 340 housing items, e.g. `bgcommon/hou/common/vfx_hou_ind1/eff/igene_0675_u.avfx` (Assorted Candles). The tags' names follow VFXEditor (github.com/0ceal0t/Dalamud-VFXEditor, `Formats/AvfxFormat`); what they do was read in the game's program and in its shaders (`apricot_*.shpk`). The model built for an item only holds where an effect stands and what it plays (`extras.fx`); the viewer reads the effect's file itself.

**The file** is a tree of chunks: a tag of four letters (stored reversed), a `u32` size, the data, padded to 4 bytes. At the top: the header's values, `Tex` (a path each; `.atex` is the `.tex` format), `Modl` (`VDrw` vertices of 36 bytes: position 4 halves, normal, tangent, colour 4 bytes each, 4 UV pairs as halves; `VIdx` triangles; `VEmt` and `VNum` the points emitters and sprites start at), `Ptcl` particles, `Emit` emitters, `TmLn` timelines, `Schd` the scheduler. **UVs are about 0** (−0.5 to 0.5).
- Header: `RvP/RvR/RvS/RvR,G,B` a place, turn, size and colour for the whole effect (the fireplaces' fire has size 0.3), `SPFR` the soft edges' depth, `DwLy` the layer it is drawn in, `NCB`/`NCE`, `FCB`/`FCE` with `bOSt` its near and far fade. `bCul` with `CBP`/`CBS` bounds it for culling.
- The scene's instance (type 4) adds, after its path: +0x34 soft depth, +0x3C a colour, +0x40 plays by itself, +0x41 no far fade, +0x44 to +0x50 near and far fade (0 for the effect's own), +0x58 its share of the room's light.

**Time:** frames, 30 a second.

**Curves:** keys of 16 bytes: u16 frame, u16 type, three f32 (a single value is the third, with the spline's slopes after and before it in the first two; a colour is all three). The type of the key that *ends* a stretch says how it is crossed: 0 a spline, 1 straight, 2 not at all. `BvPo`: 1 repeats, 2 repeats and adds up. A tag with an R at its end is a random range, drawn once for each particle (`RanT` 0 plus or minus, 1 plus, 2 minus; 3 to 5 the same each frame). `ACT`/`ACTR` link axes (1 X→Y and Z, 2 X→Y, 3 X→Z, 4 Y→X and Z, 5 Y→X, 6 Y→Z, 7 Z→X and Y, 8 Z→X, 9 Z→Y; with two axes 1 X→Y, 2 Y→X).

**What plays.** The scheduler's own lines start with the effect; its triggers are fired by the scene (C059, section 5). Both name timelines whose items start emitters for a time (`StTm`, `EdTm`, −1 for good).

**Emitters** (`EVT`: 0 a point, 1 a cone, 2 a cone's grid, 3 a sphere, 4 a cylinder, 5 a mesh's points) make particles (`ItPr`) and further emitters (`ItEm`), particles first.
- `CrTm` 0: `CrC` of them at the start and then every `CrI` frames. 1: `CrCn` at once, after `GenD` (with `bGD` each that much after the one before). `CrPr` is the chance in percent. `ClCn` above 0 is how many may live at once: what it would make beyond that is left out, but counted. (Worked out on average: its share by the chances, less what stays for good.)
- An entry is made `StFr` frames old. With `bStN` it has also moved that long, and an emitter has been making things.
- Life: the maker's (`IPbL`), the entry's (`OvrV`, `OvrR` with `bOvr`) or its own (`Life`); its whole clock (curves, way, what it makes) then runs at that pace. An emitter that a timeline starts lives as long as the timeline says, whatever its own `Life`. −1, or a loop (`LpSt`, `LpEd`), never ends. What an emitter has made outlives it.
- Place (`PICd`): 2 within its maker as that is now, 3 as it was at birth, 1 its maker's size, turn and place now, each only if flagged (`ICbS`, `ICbR`, `ICbP`), 0 only where its maker was at birth. `PICo`: times its maker's colour, 1 at birth, 2 now.
- `GeMT` picks the point: odd ones go round the shape's points, one further for each thing made, even ones pick at random; 2, 3, 6 and 7 start at the point and stay on it (`PICd` 1 with `ICbP`: as it is now), the others start in the middle. `IjS` is the speed outward, metres a frame in the world whatever the scales. `LoDr` 1: it faces the way it sets out (from a point: the way that was sent itself; none for one a timeline started). `BIAX/Y/Z`: turned that much further than the one before.
- Own order of turns: `ROT` (emitters), `RoOT` (particles): 0 XYZ, 1 YZX, 2 ZXY, 3 XZY, 4 YXZ, 5 ZYX, the first turning first. `CCOT`: the order of its own size, turn and place (0 SRT, 1 TSR, 2 RTS, 3 TRS, 4 STR, 5 RST); where it starts and its maker's place are added after that.
- `Gra` pulls along the world's upright (plus is up), `ARs` (± `ARsR`) slows the way.

**Particles** (`PrVT`):

| | Type | Drawn as |
|---|---|---|
| 1 | powder | a square to the camera, or with `Smpl` a stream of sprites (below). Its first texture only, as it lies |
| 2 | windmill | four squares round a middle, the same |
| 3 | line | a line one pixel wide for each sprite, ahead of it as long as it moves in a frame |
| 4 | laser | a beam `Len` long and `Wdt` to each side |
| 5, 13 | model, light model | the mesh; 5 with fresnel colours (`FrsT`: `ColB` side on to `ColE` face on, by the power `FrC`) |
| 6 | polyline | a band through points, straight or where the particle has been |
| 8 | quad | a square |
| 10, 11 | decal, ring | thrown onto what is in its box |
| 12 | disc | a ring or part of one between two radii and heights |

- Facing (`RBDT`): 0 to 2 lying in the YZ, XZ, XY plane, 4 and 8 to the camera about the world's upright (4 along its view, 8 to its place), 9 about its own (which keeps its turn: the Miniature Gold Saucer's beams lean out), 5 parallel to the screen, 6 facing the camera itself, 10 not. What turns to the camera, and sparkles and windmills, are first turned in their own axes: about X and Y by their own turn alone, about Z with their makers' too where `ICbR` is set (3b2200; the Dead Man's Chest's glow has a maker lying on its back).
- **Streams (`Smpl`)** are worked out in the vertex shader from the sprite's number and the particle's age: `CCnt` sprites, `BlkN` together, `CrIC` such blocks every `CrI` frames (`CrIR` random), each living `CrIL` (`CrLR`), and born again with `bCrN`. They start within `CrA` of the middle or on a model's points (`SIPT`), go a way by `SIDT` (0 any, 1 a cone, 2 to 4 X, Y, Z, 5 the point's normal) at `VMin` to `VMax`, slowed by `CA` ten times a frame and pulled by `CG`. Size from `SB` to `SE`, by the power `SC`, times a random share `SR`, times the particle's size with `bSnP`, else the effect's. Turn `RI` ± `RB`, `RA` ± `RV` a frame, in whole 1024ths. Four colours at four frames (`Cols`, `Frms`). Cells of the picture `UvCU` × `UvCV`, the next every `UvIv` frames. Sprites stay where they were born unless `bBnP`.

**Pixels.** Textures are read as stored, and the picture holds the light's root while effects are drawn (gamma 2, as the room's G-buffer): the editor turns its picture into roots and back around the effects (`Gamma`).
- A UV set turns the mesh's UVs, scales, then scrolls them. `CUvT` 1 takes the pixel's place on the screen about the particle's middle instead (the Bluefeather Astrolabos' stars). UV set n belongs to the mesh's channel n.
- `TC1` colour, `TC2` to `TC4` further layers: `TCCT` colour 0 multiply, 1 add, 2 subtract, 3 max, 4 min, 5 none, `TCAT` alpha 0 multiply, 1 max, 2 min, 3 none; in `TC1` 0 leaves the colour or alpha out. `bC2A`: the brightness is the alpha, the colour white. `TLst` with `TxN` is a list of pictures over time. `TBUT`/`TBVT`: 0 repeat, 1 clamp, 2 mirror. `bUSC`: the picture behind instead of a texture (heat haze, water). `TD` shifts the UV sets `bT1` to `bT4` by (texture − 0.5) × `DPow`. On models also `TN`, a normal map (with `NPow`, its share against the surface's own normal), and `TR`, a cube map of what the surface mirrors (`TCCT` 0 mixes colour × mirrored in, 1 adds, 3 max, each by `Rate`): Llymlaen's Embrace's water, the Plasma Lamp's ball.
- Times the vertex's, the particle's (`Col`: `RGB` × `Scl` × `Bri`, `A` × `SclA`) and the effect's colour, which may pass 1, and the light where it stands: 1 + (sun − 1) × `DlAR` + room × `EvAR`. Sun and room are roots too: the sun 1.4, 1.37, 1.33 by day and 0.01 at night, the room √(1.48 × (0.1 + 0.9 × light level / 5)) × (0.48, 0.435, 0.384). With `ShT` (both Kinderpunsch, the Chocobo Chick Fountain) the light counts as on a solid thing.
- Soft (`DsSp`): alpha × s², s = the distance to what is behind / the soft depth. `bNea`, `bFar`: fades by the distance to the camera. `DpOf` pulls it towards the camera. `CulT`: 1 the faces turned as their normals, 2 the others.
- Blending (`RMT`): 0 over, 1 multiply, 2 add, 3 subtract, 4 screen, 5 reverse, 6 min, 7 max, 8 solid; 9 to 12 as 1 to 4.
- Order: decals first, then by `DwLy` (4, 10, 2, 1, 0; the picture for `bUSC` is taken before 2). In a layer the effects are drawn from far to near, by the depth of each one's middle (moved away by `SKO`), at the same depth one whole effect after the other, in an effect the particles by `DwPr` from 0 to 15, then as they are made.

A `KILL` or `FADI` clip fades what lives over its frames and with it all it has made; a particle with `PICo` 2 fades with its maker too, so twice as fast.

**Copies.** The game rolls its dice as it goes; the editor takes them from a seed for each placed item and works everything out from the time alone, so nothing is kept from frame to frame. What is switched off fades over half a second (the game's fades are mostly 10 to 30 frames).
