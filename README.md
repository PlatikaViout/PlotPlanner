# HousingEditor

A cross-platform FFXIV house viewer for MakePlace saves. It reads models, textures and item data
directly from your own game install.

- `server.py`: a small local server. It serves the editor and builds game assets on demand: each item's model (with its game lights), the house interior and the item catalog. Everything is cached per game version under `cache/`. The browser can't read the game install itself, so this is the part that does.
- `web/index.html`: the editor (three.js). It opens MakePlace saves directly: pick one from the list, use "Open file…", or drag one in. Saves are only read, never changed.
  - **Fly** (default): WASD, E/Q up/down, drag to look.
  - **Walk** (F): first person with collision.
  - **Lit** (L): the game's own lamps and windows light the house. Two sliders, as in game: **Room** (house fixtures and ambient light, like the in-game lighting level) and **Furniture** (placed lamps and glowing parts). Flat is even lighting for editing.
- Editing (fly mode): click an item to select it (it turns yellow, red or green), then drag the gizmo arrows to move it.
  - **G** move, **R** rotate (about the vertical axis, as in game), **X** snap to a 10 cm grid and 15° steps.
  - **Settle (H)**, on by default: as in MakePlace, a floor item (furnishings, tables, rugs) let go within its minimum float height of the floor drops onto it, or rises onto it if sunk in. The selected item is tinted: red if letting go there would move it onto the floor, green if it stays put (on the floor or floating), yellow for other items or with Settle off. That height is half its shorter side, or MakePlace's own value for a few items. Further up it floats. Items placed on a table (MakePlace "attachments") move with it.
  - **Catalog** tab (right): every indoor housing item in the game with its game icon, by category or name. Click one to place it where the middle of the view meets a surface (floor, table, or wall for wall-mounted items), facing you, then selected for moving. Undo removes it.
  - **Placed** tab (right): every placed item in save order with its icon and dye, items on tables indented under them. Type to filter by name. Click to select, double-click to fly the camera to it. Click the header to hide it.
  - **New** starts an empty design: a medium Mist house with the House panel open, to pick size, style and floors, then add furniture from the Catalog. The first save asks for a name and writes `<name>.json` in the saves folder (never over an existing file).
  - **House**: the house itself.
    - Interior style (Mist, Lavender Beds, Goblet, Shirogane, Empyreum, Minimalist, Dark Minimalist), size, door and windows.
    - Per floor (Ground, Upper, Basement; Small has no Upper): walls, flooring and ceiling lights.
    - Choices come from the game; "Default" leaves the game's own. Each change rebuilds the house and is one undo step.
  - **Dye**: a dyeable selected item shows its dye. Click it for the game's dye palette; Undye goes back to the item's own colour. Undo works. Saved as MakePlace's `properties.color`.
  - **Del** deletes, **Ctrl+D** duplicates, **Ctrl+Z / Ctrl+Y** undo/redo, **Esc** deselects.
  - **Ctrl+S** / Save writes `<name> (edited).json` next to the original (never over it; a taken name gets " 2", " 3", …). Later saves in the same session update that copy. Only edited items' transforms are rewritten; everything else in the save is kept. Without a saves folder the copy is downloaded instead.
- `importer/`: Python 3 + Pillow, reads the game's SqPack archives.
  - `library.py`: on-demand builds and cache. `python library.py warm <save.json>` pre-builds a save.
  - `house.py`: the glTF builder.
  - `shell.py`: the house interior.
  - `catalog.py`: all housing items.
  - `sqpack.py`, `excel.py`, `mdl.py`, `sgb.py`, `textures.py`: game file formats.
- `docs/FORMATS.md`: every file format, sheet column and path we use, and what to check after a game patch.

Set `FFXIV_SQPACK` if the game isn't at `G:/Steam/steamapps/common/FINAL FANTASY XIV Online/game/sqpack`.

## Usage

```
python server.py --saves "D:/Development/3dparty/remakeplace-windows/MakePlace/Save"
```

Then open http://localhost:8766/. The first time a house is opened, its models are built (a few seconds). After that they load from the cache.

Exported game assets are for personal use; don't redistribute them.
