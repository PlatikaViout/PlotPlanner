# PlotPlanner

A house editor for Final Fantasy XIV that runs in the browser and opens and saves MakePlace designs.

PlotPlanner gets the furniture and house models, textures and item data straight from your own game installation. The game
files are only read, never changed, and they never leave your computer. No game files are included in this repository.
Your designs stay on your computer too, unless you share one with friends (Together, below).

![Walk mode: the Miqo'te runs up to a floor cushion that lies out of place, and it is slid back in line and turned to match the others](docs/walk.gif)

## Getting started

Open **https://platikaviout.github.io/PlotPlanner/** in Chrome, Edge or Firefox. Nothing to install.

To run the editor yourself instead: it is a static page, so serve the `web/` folder with any web server, for example

```
python -m http.server 8766 -d web
```

and open http://localhost:8766/. Browsers only allow folder access on `localhost` or `https://`, so opening
`index.html` directly from disk doesn't work.

On first start, choose the game's `game` folder (the one containing `ffxivgame.ver` and `sqpack`), for example
`C:\Program Files (x86)\SquareEnix\FINAL FANTASY XIV - A Realm Reborn\game` or, on Steam,
`steamapps\common\FINAL FANTASY XIV Online\game`. On Linux with XIVLauncher it is `~/.xlcore/ffxiv/game`, a hidden
folder (Ctrl+H shows it in the folder window, Ctrl+L lets you type the path). Picking the installation folder above
the `game` folder works too.

- Chrome and Edge remember the folder. Later visits only ask for permission again.
- Chrome and Edge refuse every folder inside `C:\Program Files (x86)` and `C:\Program Files`, and on Linux inside
  `~/.local/share` ("Can't open this folder"). If your game is there, choose the folder with **Open a refused folder**
  instead, again on each visit.
- Firefox can't keep folder access, so it asks for the folder on every visit.
- Firefox, and **Open a refused folder** in Chrome and Edge, ask whether to upload the files. Choose **Upload**:
  that is only the browser's wording, the files are read on your computer and never leave it.

The first start prepares everything behind a loading screen (the item list, the house, the characters, the lighting),
which can take up to a minute; later starts take a few seconds. The Graphics settings are on that screen too, to turn
down on a slower computer. Other models are built the first time they are needed. What is built from the game is
cached in the browser for that game version; after a game patch the cache starts over.

## Features

- **Works with MakePlace saves.** Open a design, change it, save it. Only the items you touched are rewritten, and
  Save suggests a new file name, so the original stays as it was.
- **Everything comes from your game.** Every indoor housing item, with its icon, searchable and by category. The house
  interiors for every district and size, including apartments and Free Company private chambers, with their walls,
  floors, ceiling lights, doors and windows. Nothing is downloaded, so items and houses are current the day a patch
  lands.
- **Looks like the game.** The game's materials, for furniture and the characters alike, and its lighting: lamps
  and windows light the room and cast soft shadows, light falls through the windows in shafts, and corners get the
  game's ambient occlusion. Dyes, and wallpaper and flooring on partitions. Items have the game's effects: fires burn,
  waterfalls run, trophies spark. Their parts move as there, too: mobiles turn, pendulums swing, clocks show Eorzea
  time, ceiling fans spin. (A Settings switch holds all of this still but the clocks.) A warmth slider matches the
  light to how it looks on your screen in game.
- **Switches.** Lamps, trophies and the other items you can touch in game switch on and off, with their light, glow,
  effect and movement: an icebox opens, a propeller starts to turn. Meals can be served or eaten.
- **Placing like in game.** Move items with arrows and turn them with a ring, snap to the house's grid, and settle
  items onto the floor, from as far up as in the game, or flat against a wall. Items on a table move with the table.
  Exact positions can be typed in. Undo, redo, duplicate.
- **Walk through the house.** Walk mode, first or third person as a Miqo'te or an Au Ra built from the game, or as
  [your own character](#your-own-character), with the game's Standard or Legacy movement, autorun, gravity and doors
  that open as you come near. You bump into what stops you in the game, stairs are as smooth as there, and banners let
  you through. Your character looks at the item you select.
- **Together.** Edit one house with friends, each in their own browser with their own game folder: send an invite link
  and they're in. You see each other walk around, with name tags, or fly around as a minion (a Gaelikitten or a
  Starbird), and what the others have selected is outlined in their colour. A short drop of the connection mends
  itself, with nothing lost. Your friends get the house's layout and what they see of you (your name, character and
  minion, where you are and what you have selected), never game files. The house goes from your browser straight to
  theirs, or encrypted through a relay where a network doesn't allow a direct connection. A free connection service
  introduces the browsers; codes swapped by hand work without the service, but need swapping again when the connection
  drops.
- **Preview** catalog items one at a time on a plain stage, with their size, and try dyes on them before placing.
- **Runs in the browser, on modest PCs too.** No install. When the graphics card can't keep up, the 3D view is drawn at a
  lower resolution, then enlarged and sharpened with AMD FSR, as in the game. You can also set the resolution yourself:
  **Settings**, **Graphics**, **3D resolution scaling**. Work you haven't saved survives a reload.

| | |
|---|---|
| ![The editor: a living room with the House, Lighting and placed-item panels](docs/editor.png) | ![Preview: the Everkeep Platform Bed alone on a plain stage, dyed Ruby Red, with its name and size](docs/preview.png) |
| The editor, with the game's lighting | Preview, with Ruby Red tried on |
| ![Together, as the host sees it: Moon beside the floor cushion she is moving, her friend Sun opposite with her name over her head, the cushion Sun has selected outlined in Sun's blue, and the Together panel listing who is here](docs/together-host.png) | ![Together, as the friend sees it in her own browser: Sun beside the cushion she is moving, and Moon opposite with hers outlined in Moon's gold](docs/together-friend.png) |
| Together: Moon and her friend Sun each move a cushion | The same moment in Sun's browser |

## Your own character

Walk through the house as your own character from the game, any race, with your face, hair, height and colours:

1. In the game, on the character selection screen, right-click your character and choose **Save Appearance Data**.
2. In PlotPlanner, open **Settings**, **Character** and choose **Load your own character…** (or drop the file onto the
   page). The files are in `Documents\My Games\FINAL FANTASY XIV - A Realm Reborn`, named `FFXIV_CHARA_01.dat` and
   so on (on Linux with XIVLauncher: `~/.xlcore/ffxivConfig`, a hidden folder). You can load several and switch between
   them.

The file has your character's appearance but not the gear: pick an outfit in the same tab, or make your own from the
game's gear with **Make your own outfit…**, dyes included. First person looks from
your character's own eye height. Your characters stay in your browser; in Together, your friends see the character you walk
as, but not the comment you saved with the file.

## Controls

The **Controls** button shows these lists in the editor too, for the mode you are in.

**Editing** (flying and walking alike)

| | |
|---|---|
| Click | Select an item, then drag the arrows |
| G / R | Move mode / rotate mode |
| X / H | Snap / settle on or off |
| Del, Ctrl+D | Delete, duplicate |
| Ctrl+Z, Ctrl+Y | Undo, redo (Ctrl+Shift+Z too) |
| Ctrl+S, Ctrl+Shift+S | Save, save as |
| Esc | Deselect |
| L | Game lighting |
| P | Preview catalog items |

**Flying**

| | |
|---|---|
| WASD, E / Space, Q / C | Fly; up; down. Hold Shift to go faster |
| Left or right mouse button (drag) | Look around |
| Wheel | Forward and back |
| Double-click | A row in the Placed list: look at the item |
| F | Walk mode |

**Walking** (Standard movement, the game's default; Settings switches to Legacy, where WASD run the way you
press, relative to the camera)

| | |
|---|---|
| W / S, Space | Run forward / back up, jump. Hold Shift to walk |
| A / D, Q / E | Turn, strafe. With the right mouse button held, A / D strafe too |
| Right mouse button | Look around; your character turns with the camera while you hold the button |
| Left mouse button (drag) | Look around without turning your character; while held, A / D leave the camera still |
| Left + right mouse button | Run the way the camera faces |
| Middle mouse button, Num Lock | Autorun on or off (W or S stops it too; Settings can turn these keys off) |
| V, wheel | First or third person; camera closer or further |
| F | Back to flying |

**Preview**

| | |
|---|---|
| Left / right mouse button, wheel | Turn around the item, move the view, closer or further |
| Arrow keys, click a catalog row | Previous or next item, or the item you click |
| Enter | Place the item, with the dye tried on |
| Esc, P | Back to the house |

## How it works

`web/game/` reads the game's archives (SqPack), sheets, models, materials and textures in JavaScript and turns
furniture and houses into glTF models, in web workers. The editor itself (`web/index.html`) uses
[three.js](https://threejs.org/), and draws the plain pieces of a house together (`web/batch.js`), so that full houses
stay fast. Together (`web/together.js`) connects the browsers directly with WebRTC, through
[PeerJS](https://peerjs.com/).

- `client.js`, `worker.js`, `folder.js`: talking to the workers, caching, and the game folder as the browser hands it over.
- `library.js`, `build.js`, `shell.js`, `encode.js`: what the editor asks for, the glTF builder, the house interior, image encoding.
- `collision.js`: what a character walks on and bumps into, the game's own shapes, and from how far an item settles.
- `chara.js`, `appearance.js`, `havok.js`, `gear.js`, `dye.js`: the characters (body, face, hair, gear, skeleton and
  animations) and the minions, appearance settings, the gear there is and what worn pieces hide, and dyes.
- `sqpack.js`, `excel.js`, `mdl.js`, `sgb.js`, `avfx.js`, `textures.js`: game file formats.
- `switch.js`, `move.js`, `fxsim.js`, `fx.js`: what touching an item in game switches, how its parts move,
  what an effect shows at a moment, and drawing the effects.

`docs/FORMATS.md` documents every file format, sheet column and path used, and what to check after a game patch.

## License

Licensed under the [GNU General Public License v3.0 or later](LICENSE).

## Credits

- [three.js](https://threejs.org/) and [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) (MIT)
- [PeerJS](https://peerjs.com/) (MIT)
- [Bootstrap](https://getbootstrap.com/) (MIT)
- [Font Awesome Free](https://fontawesome.com/) (icons CC BY 4.0, fonts SIL OFL 1.1, code MIT)
- The ambient occlusion shaders (in `web/index.html`) follow Intel's [XeGTAO](https://github.com/GameTechDev/XeGTAO)
  (MIT), as the game's own do.
- The upscaling (`web/fsr.js`) is a port of AMD's
  [FidelityFX Super Resolution 1](https://github.com/GPUOpen-Effects/FidelityFX-FSR) (MIT), the game's "AMD FSR".
- The Havok skeleton and animation readers (`web/game/havok.js`) are based on [physis](https://github.com/redstrate/Physis)'
  Havok code (Inseok Lee, MIT) and [HavokLib](https://github.com/PredatorCZ/HavokLib)'s spline decoder (Lukas Cone, GPL-3.0-or-later).
- [MakePlace](https://makeplace.app/), whose save format this editor reads and writes.

## Disclaimer

PlotPlanner is an unofficial fan project and is not affiliated with or endorsed by Square Enix or MakePlace.
FINAL FANTASY is a registered trademark of Square Enix Holdings Co., Ltd. Game data stays on your computer; please
don't redistribute files built from it.
