// What the editor asks the game for: the item catalog, house options, icons, item models and house shells.
// No caching here: worker.js keeps the results.

import {sheet} from './excel.js';
import {furnitureSgb, defaultStain} from './sgb.js';
import {itemSwitch} from './switch.js';
import {itemMoves} from './move.js';
import {GlbBuilder, glbImages, WALL_SLOT, FLOOR_SLOT} from './build.js';
import {buildShell, fixtureOptions} from './shell.js';
import {decodeTex} from './textures.js';
import {buildCharacter, buildMinion} from './chara.js';
import {gearList} from './gear.js';
import {itemCollision, shellCollision} from './collision.js';

// Column indices verified by hand (see docs/FORMATS.md, "Excel sheets"). Re-check after big patches.
const HF_MODEL_KEY = 0, HF_CATEGORY = 1, HF_TALK = 6, HF_ITEM = 7;   // HousingFurniture (TALK: the script it runs when touched)
const HY_MODEL_KEY = 0, HY_CATEGORY = 1, HY_TALK = 5, HY_ITEM = 6;   // HousingYardObject
const ITEM_NAME = 9, ITEM_ICON = 10;                    // Item
const STAIN_COLOR = 0, STAIN_NAME = 5;                  // Stain
const SOURCES = [['HousingFurniture', HF_MODEL_KEY, HF_CATEGORY, HF_ITEM, false, HF_TALK], ['HousingYardObject', HY_MODEL_KEY, HY_CATEGORY, HY_ITEM, true, HY_TALK]];

export class GameLibrary {
  /** `encodeImage(img, kind)`: see build.js. */
  constructor(repo, {encodeImage, log = () => {}} = {}) {
    this.repo = repo; this.encodeImage = encodeImage; this.log = log;
    this.images = new Map();  // encoded textures, shared by every model built here
    this.textureSize = 512;  // largest colour texture, see GlbBuilder
    this._keys = null;
  }

  version() { return this.repo.version(); }

  /** Map itemId -> [model key, outdoor, script] for every housing item. */
  keys() {
    return this._keys ??= (async () => {
      const k = new Map();
      for (const [name, kcol, , icol, outdoor, tcol] of SOURCES) {
        const s = await sheet(this.repo, name);
        for (const rid of s.rows.keys()) {
          const v = s.row(rid);
          if (v[icol] && !k.has(v[icol])) k.set(v[icol], [v[kcol], outdoor, v[tcol]]);
        }
      }
      return k;
    })();
  }

  /** Every housing item (indoor + outdoor) and the dyes. */
  async catalog() {
    const item = await sheet(this.repo, 'Item'), stain = await sheet(this.repo, 'Stain');
    const stains = [];
    for (const rid of stain.rows.keys()) {
      const v = stain.row(rid);
      if (v[STAIN_NAME]) stains.push({id: rid, name: v[STAIN_NAME], color: v[STAIN_COLOR].toString(16).padStart(6, '0')});
    }
    // Each row's scene file is read for its default dye: thousands of small reads, 32 at a time (one after another,
    // a first visit spent most of its start here), kept in the sheets' order.
    const rows = [];
    for (const [name, kcol, ccol, icol, outdoor] of SOURCES) {
      const s = await sheet(this.repo, name);
      for (const rid of s.rows.keys()) rows.push([s.row(rid), rid, kcol, ccol, icol, outdoor]);
    }
    const out = new Array(rows.length);
    let next = 0;
    const one = async ([v, rid, kcol, ccol, icol, outdoor]) => {
      const key = v[kcol], iid = v[icol], path = furnitureSgb(key, outdoor);
      if (!iid || !item.has(iid) || !await this.repo.exists(path)) return null;
      const it = item.row(iid), ds = defaultStain(await this.repo.read(path));
      return {item: iid, name: it[ITEM_NAME], icon: it[ITEM_ICON], outdoor, housingRow: rid, category: v[ccol],
              modelKey: key, sgb: path, defaultStain: ds || null};
    };
    await Promise.all(Array.from({length: 32}, async () => { while (next < rows.length) { const i = next++; out[i] = await one(rows[i]); } }));
    const furniture = out.filter(Boolean), skipped = rows.length - furniture.length;
    this.log(`${furniture.length} items, ${skipped} rows skipped`);
    return {gameVersion: await this.version(), generated: new Date().toISOString().slice(0, 19), stains, furniture};
  }

  fixtures() { return fixtureOptions(this.repo); }

  /** Every piece of gear a character can wear: see gear.js. */
  gear() { return gearList(this.repo); }

  /** An item icon (the game's high-resolution icon where there is one), encoded as PNG, or null. */
  async icon(iconId) {
    const base = `ui/icon/${String(Math.floor(iconId / 1000) * 1000).padStart(6, '0')}/${String(iconId).padStart(6, '0')}`;
    for (const tex of [base + '_hr1.tex', base + '.tex'])
      if (await this.repo.exists(tex)) return this.encodeImage(decodeTex(await this.repo.read(tex), 80), 'png');
    return null;
  }

  /** Wallpaper/flooring item (MakePlace 'material' property) -> builder swaps. */
  async swaps(materialItem) {
    const item = await sheet(this.repo, 'Item'), hi = await sheet(this.repo, 'HousingInterior');
    if (!materialItem || !item.has(materialItem)) return {};
    const add = item.row(materialItem)[14];
    if (!hi.has(add)) return {};
    const [key, typ] = hi.row(add);
    return typ === 9 ? {[WALL_SLOT]: key} : typ === 10 ? {[FLOOR_SLOT]: key} : {};
  }

  /** Cache name of an item's model ("<item>[_wl<key>|_fl<key>]"), or null if it isn't a housing item. */
  async modelName(itemId, materialItem = null) {
    if (!(await this.keys()).has(itemId)) return null;
    const swaps = await this.swaps(materialItem);
    return String(itemId) + Object.entries(swaps).map(([s, k]) => `_${s === WALL_SLOT ? 'wl' : 'fl'}${k}`).join('');
  }

  /** The .glb of a housing item, optionally with a wallpaper/flooring applied, or null. */
  async model(itemId, materialItem = null, textureSize = this.textureSize) {
    const keys = await this.keys();
    if (!keys.has(itemId)) return null;
    const [key, outdoor, talk] = keys.get(itemId), path = furnitureSgb(key, outdoor);
    const b = new GlbBuilder(this.repo, {swaps: await this.swaps(materialItem), encodeImage: this.encodeImage, images: this.images, textureSize});
    const sw = await itemSwitch(this.repo, path, talk).catch(e => { b.warnings.push(`switch: ${e.message}`); return null; });
    const moves = await itemMoves(this.repo, path, !!sw?.kind).catch(e => { b.warnings.push(`moving parts: ${e.message}`); return null; });
    const glb = b.write(await b.itemNode(path, sw, moves));
    for (const w of b.warnings) this.log(`  ${itemId}: ${w}`);
    return glb;
  }

  /** What a character walks on and bumps into: a housing item's (null if it isn't one) or a house's, see collision.js. */
  async collision(itemId) { const k = (await this.keys()).get(itemId); return k ? itemCollision(this.repo, ...k) : null; }
  shellCollision(spec) { return shellCollision(this.repo, spec); }

  /** The images of a character built before (its .glb): the next one with the same face, hair or gear takes them. */
  addImages(glb) { for (const [key, image] of glbImages(glb)) if (!this.images.has(key)) this.images.set(key, Promise.resolve(image)); }

  /** The .glb of a player character, or of a minion (skinned, with their animations): see chara.js for `spec`. */
  async character(spec) {
    const {glb, warnings} = await (spec.minion ? buildMinion : buildCharacter)(this.repo, spec, {encodeImage: this.encodeImage, images: this.images});
    for (const w of warnings) this.log('  ' + w);
    return glb;
  }

  /** The .glb of a house interior. Only houseSize, interiorFixture and the door/window are used. */
  async shell(save, textureSize = this.textureSize) {
    const spec = {houseSize: save.houseSize, interiorFixture: save.interiorFixture ?? [],
                  exteriorFixture: (save.exteriorFixture ?? []).filter(f => f.type === 'Window' || f.type === 'Door')};
    const {glb, warnings, log} = await buildShell(this.repo, spec, {encodeImage: this.encodeImage, images: this.images, textureSize});
    this.log(log); for (const w of warnings) this.log('  ' + w);
    return glb;
  }
}
