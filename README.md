# HousingEditor

A cross-platform FFXIV house viewer for MakePlace saves. It reads models, textures and item data
directly from your own game install.

- `server.py`: a small local server. It serves the editor and builds game assets on demand: each item's model (with its game lights), the house interior and the item catalog. Everything is cached per game version under `cache/`. The browser can't read the game install itself, so this is the part that does.
- `web/index.html`: the editor (three.js). It opens MakePlace saves directly: pick one from the list, use "Open file…", or drag one in. Saves are only read, never changed.
  - **Fly** (default): WASD, E/Q up/down, drag to look.
  - **Walk** (F): first person with collision.
  - **Lit** (L): the game's own lamps and windows light the house. Two sliders, as in game: **Room** (house fixtures and ambient light, like the in-game lighting level) and **Furniture** (placed lamps and glowing parts). Flat is even lighting for editing.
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
