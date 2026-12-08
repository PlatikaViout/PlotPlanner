# HousingEditor

A cross-platform FFXIV house editor for MakePlace saves that runs in the browser. It reads models, textures and
item data directly from your own game install: nothing from the game is shipped with it or uploaded anywhere.

- `web/index.html`: the editor (three.js). On first start it asks for the game's `game` folder (the one with `ffxivgame.ver` and `sqpack/`; picking the install folder above it works too). Chrome and Edge remember it, and only ask to allow access again on later visits. Firefox and others ask for the folder each visit. **Change…** next to the game version (under **?**) picks another folder. It opens your own MakePlace saves: use **Open…** or drag one in. It starts on an empty design.
  - **Fly** (default): WASD, E/Q up/down, hold the right or middle mouse button to look. The left button is only for items.
  - **Walk** (F): first person with collision and gravity, starting right where the camera is. Looking and editing items work as in fly mode.
  - **?** shows the controls.
  - **Lit** (L): the game's own lamps and windows light the house. Two sliders, as in game: **Room** (house fixtures and ambient light, like the in-game lighting level) and **Furniture** (placed lamps and glowing parts). Flat is even lighting for editing.
- Editing (fly mode): click an item to select it (it turns yellow, red or green), then drag the gizmo arrows to move it.
  - **G** move, **R** rotate (about the vertical axis, as in game), **X** snap to the house's grid: whole 10 cm on the floor plan and whole 15° turns, so items line up with the house and with each other (not with where they started).
  - **Settle (H)**, on by default: as in MakePlace, a floor item (furnishings, tables, rugs) let go within its minimum float height of the floor drops onto it, or rises onto it if sunk in. The selected item is tinted: red if letting go there would move it onto the floor, green if it stays put (on the floor or floating), yellow for other items or with Settle off. That height is half its shorter side, or MakePlace's own value for a few items. Further up it floats. Wall-mounted items settle onto walls the same way: let go less than 30 cm in front of a wall (the house's own or a partition) and facing within 45° of straight out of it, they turn to face straight out and their back goes flat against it, keeping their height and place along the wall. Items recessed into a wall are left there. Items placed on a table (MakePlace "attachments") move with it.
  - **Catalog** tab (right): every indoor housing item in the game with its game icon, by category or name. Click one to place it where the middle of the view meets a surface (floor, table, or wall for wall-mounted items), facing you, then selected for moving. Undo removes it.
  - **Placed** tab (right): every placed item in save order with its icon and dye, items on tables indented under them. Type to filter by name. Click to select, double-click to fly the camera to it. Click the header to hide it.
  - **New** asks for a name and starts an empty design: a medium Mist house with the House panel open, to pick size, style and floors, then add furniture from the Catalog.
  - **House**: the house itself.
    - Interior style (Mist, Lavender Beds, Goblet, Shirogane, Empyreum, Minimalist, Dark Minimalist), size, door and windows.
    - Per floor (Ground, Upper, Basement; Small has no Upper): walls, flooring and ceiling lights.
    - Choices come from the game; "Default" leaves the game's own. Each change rebuilds the house and is one undo step.
  - **Dye**: a dyeable selected item shows its dye. Click it for the game's dye palette; Undye goes back to the item's own colour. Undo works. Saved as MakePlace's `properties.color`.
  - **Del** deletes, **Ctrl+D** duplicates, **Ctrl+Z / Ctrl+Y** undo/redo, **Esc** deselects.
  - **Ctrl+S** / Save suggests `<name> (edited).json` so the original stays as it was. Chrome and Edge show a save dialog, and later saves update the same file. Firefox downloads the file each time. **Save as…** (Ctrl+Shift+S) asks for a new name first. Only edited items' transforms are rewritten; everything else in the save is kept.
  - Unsaved work is safe from an accidental reload or closed tab: leaving asks first, and the work is also kept in the browser a moment after each change. The next start reopens it, still unsaved (undo history starts fresh). Saving, or opening something else, drops it.
- `web/game/`: the importer, in JavaScript, run in a worker. Item models (with their game lights, wallpaper/flooring on partitions), the house interior, the item catalog, house options and icons are built from the game folder when first needed, then kept in the browser's cache per game version (a game patch starts a fresh one).
  - `client.js`: the page's side (requests, remembering the folder). `worker.js`: runs the requests and caches results. `folder.js`: the folder as the browser hands it over.
  - `library.js` (what the editor asks for), `build.js` (glTF builder), `shell.js` (house interior), `encode.js` (PNG/JPEG).
  - `sqpack.js`, `excel.js`, `mdl.js`, `sgb.js`, `textures.js`: game file formats.
- `importer/` and `server.py`: the original Python 3 + Pillow importer and server. The editor no longer needs them; they are the reference the JavaScript importer is checked against (`tools/check_port.mjs`, `tools/build_js.mjs`, `tools/compare_builds.py`).
  - `library.py`: on-demand builds and cache. `python library.py warm <save.json>` pre-builds a save.
  - `house.py`: the glTF builder.
  - `shell.py`: the house interior.
  - `catalog.py`: all housing items.
  - `sqpack.py`, `excel.py`, `mdl.py`, `sgb.py`, `textures.py`: game file formats.
- `docs/FORMATS.md`: every file format, sheet column and path we use, and what to check after a game patch.

## Usage

The editor is a static page: serve `web/` with any web server, for example

```
python -m http.server 8766 -d web
```

and open http://localhost:8766/ (browsers only allow folder access on `localhost` or `https://`, not from `file://`). `python server.py` also still serves it. Choose the game folder; the first visit reads the item list (a few seconds) and builds each model the first time it is needed. After that they load from the browser's cache. Your saves stay your own files, opened and saved by the page.

For the Python importer and the comparison tools, set `FFXIV_SQPACK` if the game isn't at `G:/Steam/steamapps/common/FINAL FANTASY XIV Online/game/sqpack`.

Exported game assets are for personal use; don't redistribute them.
