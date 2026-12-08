# PlotPlanner

A house editor for Final Fantasy XIV that runs in the browser and opens and saves MakePlace designs.

It gets the furniture and house models, textures and item data straight from your own game installation. The game
files are only read, never changed. No game files are included in this repository, and nothing is uploaded
anywhere: everything happens on your computer.

![PlotPlanner with a house open and a table selected: the toolbar, the House, Lighting and Dye panels, and the list of placed items](docs/screenshot.png)

## Getting started

Open **https://platikaviout.github.io/PlotPlanner/** in Chrome, Edge or Firefox. Nothing to install.

To run it yourself instead: the editor is a static page, so serve the `web/` folder with any web server, for example

```
python -m http.server 8766 -d web
```

and open http://localhost:8766/. Browsers only allow folder access on `localhost` or `https://`, so opening
`index.html` directly from disk doesn't work.

On first start, choose the game's `game` folder (the one containing `ffxivgame.ver` and `sqpack`), for example
`C:\Program Files (x86)\SquareEnix\FINAL FANTASY XIV - A Realm Reborn\game` or, on Steam,
`steamapps\common\FINAL FANTASY XIV Online\game`. On Linux with XIVLauncher it is `~/.xlcore/ffxiv/game`, a hidden
folder (Ctrl+H shows it in the folder window, Ctrl+L lets you type the path). Picking the installation folder above
it works too.

- Chrome and Edge remember the folder. Later visits only ask for permission again.
- Firefox can't keep folder access, so it asks for the folder on every visit.

The first visit reads the item list, which takes a few seconds. Each model is built the first time it is needed
and then cached in the browser for that game version. After a game patch the cache starts over.

## Features

- **Open and save MakePlace files.** Use Open or drop a save onto the page. Save suggests `<name> (edited).json`
  so the original stays untouched. Only the items you changed are rewritten; everything else in the file is kept
  as it was. In Chrome and Edge, later saves update the same file; Firefox downloads a new copy each time.
  A house opens with the view just inside its front door, as when you walk in.
- **New house.** Starts an empty medium house, ready to set up in the House panel.
- **House panel** (left sidebar). Interior style (Mist, Lavender Beds, Goblet, Shirogane, Empyreum, Minimalist, Dark Minimalist),
  size (small, medium or large house, or an apartment / Free Company private chamber: the game's single private room,
  with the building's own door and windows), door and windows, and per floor the walls, flooring and ceiling lights.
  The choices come from the game; style and size combinations the game doesn't have (a Minimalist apartment) can't be
  picked.
- **Catalog.** Every indoor housing item, with its game icon, searchable and by category. Click an item to place it
  where you are looking.
- **Preview** (P): look at items one at a time on a plain stage, turned with the mouse, with their size. The arrows
  step through the list on the right (catalog or placed, as filtered); catalog items can be placed from there.
- **Placed list.** Every item in the house, items standing on tables indented under them. Double-click to fly to one.
- **Editing.** Move and rotate with the gizmo, delete, duplicate, undo and redo. Items on a table move with it.
- **Exact positions.** The Position panel shows the selected item's place in metres and its turn in degrees; type
  new values and press Enter. Undo works as for the gizmo.
- **Snap** to the house grid: 10 cm steps and 15° turns, measured from the house, not from where the item started.
- **Settle**, as in MakePlace: floor items let go close to the floor drop onto it, wall-mounted items let go close
  to a wall (or a partition) turn to face out of it and sit flat against it. Items recessed into a wall stay there.
  The selected item shows red when letting go would move it, green when it stays where it is.
- **Dyes** from the game's palette.
- **Wallpaper and flooring on items** that take one, such as partitions: pick any interior wall or flooring from the game.
- **Lighting** with the game's own lamps and windows, and sliders for room and furniture light. Windows glow softly into the
  room, and the house's ceiling lamps near you cast soft shadows (a Settings switch turns them off). Materials use the game's roughness and metalness maps and
  reflect the room's own reflection map, so gold, brass and polished floors look like it; two-layer materials (the
  Valentione cake's icing, Queen's Rest) blend their layers as in the game.
- **Walk mode** with collision and gravity, in first person or third person as a Miqo'te built from the game (models, gear and dyes),
  with the game's idle, run, walk and jump animations. Partition doors and the like open as you come near and close
  behind you. Walking out of the house puts you back inside (a Settings
  switch turns that off, for nightclubs and other out-of-bounds builds). Items can still be selected and moved.
- **Settings** (gear in the toolbar): the accent colour (eight themes), first or third person for walk mode, a
  frame rate limit (30, 60 by default, 120 or 144 fps, or off) to keep the computer cooler, texture detail (Standard, or Full: the
  game's own sizes, so sharper surface relief for more video memory) and sharp textures at an angle (anisotropic
  filtering, on by default) and lamp shadows (on by default). The choices are remembered.
- **Easy on the computer.** With nothing happening for two seconds the view is drawn only a few times a second
  (the bottom bar says "idle"); any input brings the full frame rate back. High-DPI screens render at most at 2×.
  Lighting shaders are compiled in the background (the view keeps its last picture meanwhile), so opening a house
  or switching Lighting on doesn't freeze the page. Lamps and windows are a table the shaders loop over, not one piece of
  shader code each, so the lighting prepares in a couple of seconds (also in Firefox, which can't prepare it in the
  background) and placing or deleting lamps never makes it prepare again. Game materials share their shaders (every
  material has all its texture slots, neutral ones where the game has none), so a house needs about a third as many.
  A pill under the toolbar shows what is loading or being prepared.
- **Slower graphics cards.** Ambient occlusion is computed at a reduced resolution (three quarters of the screen, half
  on high-DPI screens); textures go to the graphics card a few at
  a time after loading instead of all on the first look around; and when the frame rate can't keep up, the view
  renders at a lower resolution (down to half, shown in the bottom bar) and goes back up once it can. A Settings
  switch turns that off.
- **Folding sidebars.** Both sidebars fold away to a thin strip with an arrow for more room.
- **Unsaved work survives a reload.** Leaving the page asks first, and unsaved changes are restored on the next
  start.

## Controls

| | |
|---|---|
| WASD, E / Space, Q / C | Fly; up; down. Hold Shift to go faster |
| Right mouse button | Look around |
| Left click | Select an item, then drag the arrows |
| G / R | Move mode / rotate mode |
| X / H | Snap / settle on or off |
| Del, Ctrl+D | Delete, duplicate |
| Ctrl+Z, Ctrl+Y | Undo, redo |
| Ctrl+S, Ctrl+Shift+S | Save, save as |
| F / L | Walk mode / game lighting |
| V | First or third person (walk mode); Shift walks instead of running |
| Left + right mouse button | Walk forward the way the camera faces; turning steers (walk mode) |
| Esc | Deselect |

## How it works

`web/game/` reads the game's archives (SqPack), sheets, models, materials and textures in JavaScript and turns
furniture and houses into glTF models, in a web worker. The editor itself (`web/index.html`) uses
[three.js](https://threejs.org/).

- `client.js`, `worker.js`, `folder.js`: talking to the worker, caching, and the game folder as the browser hands it over.
- `library.js`, `build.js`, `shell.js`, `encode.js`: what the editor asks for, the glTF builder, the house interior, image encoding.
- `sqpack.js`, `excel.js`, `mdl.js`, `sgb.js`, `textures.js`: game file formats.

`docs/FORMATS.md` documents every file format, sheet column and path used, and what to check after a game patch.

## License

Licensed under the [GNU General Public License v3.0 or later](LICENSE).

## Credits

- [three.js](https://threejs.org/) and [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) (MIT)
- [Bootstrap](https://getbootstrap.com/) (MIT)
- [Font Awesome Free](https://fontawesome.com/) (icons CC BY 4.0, fonts SIL OFL 1.1, code MIT)
- The Havok skeleton and animation readers (`web/game/havok.js`) are based on [physis](https://github.com/redstrate/Physis)'
  Havok code (Inseok Lee, MIT) and [HavokLib](https://github.com/PredatorCZ/HavokLib)'s spline decoder (Lukas Cone, GPL-3.0-or-later).
- [MakePlace](https://makeplace.app/), whose save format this editor reads and writes. `web/minfloat.json` holds
  MakePlace's minimum float heights for a few dozen items.

## Disclaimer

PlotPlanner is an unofficial fan project and is not affiliated with or endorsed by Square Enix or MakePlace.
FINAL FANTASY is a registered trademark of Square Enix Holdings Co., Ltd. Game data stays on your computer; please
don't redistribute files built from it.
