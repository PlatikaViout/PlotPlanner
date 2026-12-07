# HousingEditor

A cross-platform FFXIV house viewer for MakePlace saves. It reads models, textures and item data
directly from your own game install.

- `importer/`: Python 3 + Pillow scripts that read the game's SqPack archives.
  - `catalog.py`: all housing items, default dyes and the game version → `web/catalog.json`. Re-run it after each patch.
  - `house.py <save.json> <outdir>`: furniture models (`models/<itemId>.glb`) and `scene.json` for a save.
  - `shell.py <save.json> <outdir>`: the house interior (walls, floors, stairs and lamps with the save's fixtures) → `shell.glb`.
  - Set `FFXIV_SQPACK` if the game is not at `G:/Steam/steamapps/common/FINAL FANTASY XIV Online/game/sqpack`.
- `web/index.html?scene=<name>`: a three.js viewer for `web/scenes/<name>/`. It has a free-fly camera (WASD, drag to look) and a first-person walk mode with collision (F toggles).
- `docs/FORMATS.md`: every file format, sheet column and path we use, plus a re-import checklist for game patches.

## Usage

```
cd importer
python house.py "D:/Development/3dparty/remakeplace-windows/MakePlace/Save/Cuties_0.7.json" ../web/scenes/Cuties_0.7
python shell.py "D:/Development/3dparty/remakeplace-windows/MakePlace/Save/Cuties_0.7.json" ../web/scenes/Cuties_0.7
cd ../web && python -m http.server 8766
```

Then open http://localhost:8766/index.html?scene=Cuties_0.7.

Exported game assets are for personal use; don't redistribute them.
