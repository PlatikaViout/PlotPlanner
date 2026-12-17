// The house interior shell (walls, floors, stairs, lamps) as one glb, with a save's fixtures applied, and the
// options a house can be fitted with.

import {sheet} from './excel.js';
import {parts, envLocations, ambientSh} from './sgb.js';
import {GlbBuilder} from './build.js';
import {itemMoves} from './move.js';

// Apartment: the game's private room (interior 4 of each district: one floor, its own door and windows), which is also
// the Free Company private chamber. MakePlace calls both "Apartment". (5 is the company workshop, 6 the apartment lobby.)
const SIZES = {Small: '1', Medium: '2', Large: '3', Apartment: '4'};
// MakePlace "District" -> interior level prefix. MakePlace's names first (they are what saves contain);
// "The …" spellings are accepted too. "Minimalist" (white, h1i) and "Dark Minimalist" (h2i) are the plain
// interiors, not real districts.
export const DISTRICTS = {Mist: 'ffxiv/sea_s1/ind/s1i', 'Lavender Beds': 'ffxiv/fst_f1/ind/f1i', Goblet: 'ffxiv/wil_w1/ind/w1i',
  Shirogane: 'ffxiv/est_e1/ind/e1i', Empyreum: 'ffxiv/roc_r1/ind/r1i',
  'The Lavender Beds': 'ffxiv/fst_f1/ind/f1i', 'The Goblet': 'ffxiv/wil_w1/ind/w1i',
  Minimalist: 'ffxiv/hou_xx/ind/h1i', 'Dark Minimalist': 'ffxiv/hou_xx/ind/h2i', DarkMinimalist: 'ffxiv/hou_xx/ind/h2i'};
const LEVELS = {b1: 'Basement', f1: 'Ground Floor', f2: 'Upper Floor'};
export const DISTRICT_CHOICES = ['Mist', 'Lavender Beds', 'Goblet', 'Shirogane', 'Empyreum', 'Minimalist', 'Dark Minimalist'];
export const SIZE_LEVELS = {Small: ['Ground Floor', 'Basement'], Medium: ['Ground Floor', 'Upper Floor', 'Basement'],
  Large: ['Ground Floor', 'Upper Floor', 'Basement'], Apartment: ['Ground Floor']};
const SLOT_TYPES = {9: 'Wall', 10: 'Floor', 11: 'Light'};
const SKIP = ['env_room', 'lightgard'];
const k4 = k => String(k).padStart(4, '0');

/** Map "level|Wall/Floor/Light" -> model key, from the save's interiorFixture list. */
async function fixtureKeys(repo, save) {
  const item = await sheet(repo, 'Item'), hi = await sheet(repo, 'HousingInterior'), out = new Map();
  for (const f of save.interiorFixture) {
    if (!f.itemId || !item.has(f.itemId)) continue;
    const add = item.row(f.itemId)[14];  // AdditionalData -> HousingInterior row
    if (!hi.has(add)) continue;
    const [key, typ] = hi.row(add);
    if (typ in SLOT_TYPES) out.set(`${f.level}|${SLOT_TYPES[typ]}`, key);
  }
  return out;
}

const EXTERIOR_PARTS = {Window: [3, 'wid'], Door: [4, 'dor']};  // HousingExterior col1 part type -> dyna folder
// Interior levels place the district's first door/window (s1h0, w1h0, e1h0, …, key 0001) as placeholders;
// the game swaps them for the house's own.
const PLACEHOLDER = /^bgcommon\/hou\/dyna\/([a-z]\dh0)\/(wid|dor)\/0001\/asset\/\1_(c[a-z])_(?:wid|dor)0001\.sgb$/;

/** {wid|dor: [prefix, key]} for the save's Window/Door fixtures. Item[14] points at a HousingExterior row
 *  (district style: its path names prefix + key) or a HousingUnitedExterior row (8 HousingExterior rows with
 *  empty paths; col0 is the key under dyna/com). */
async function exteriorParts(repo, save) {
  const item = await sheet(repo, 'Item'), he = await sheet(repo, 'HousingExterior'), hu = await sheet(repo, 'HousingUnitedExterior');
  const out = {};
  // Older saves keep the door and window with the exterior, newer ones with the interior (level "Main").
  for (const f of [...(save.exteriorFixture ?? []), ...(save.interiorFixture ?? [])]) {
    if (!(f.type in EXTERIOR_PARTS) || !f.itemId || !item.has(f.itemId)) continue;
    const [ptype, folder] = EXTERIOR_PARTS[f.type], add = item.row(f.itemId)[14];
    const rows = hu.has(add) ? hu.row(add).slice(1) : [add];
    for (const rid of rows) {
      if (!he.has(rid) || he.row(rid)[1] !== ptype) continue;
      const [key, , , , path] = he.row(rid);
      const m = new RegExp(`/dyna/([a-z0-9]+)/${folder}/(\\d{4})/`).exec(path);
      out[folder] = m ? [m[1], +m[2]] : ['com', key];
    }
  }
  return out;
}

const UI_WALL = 73, UI_FLOOR = 74, UI_LIGHT = 75, UI_EXTERIOR_WALL = 66, UI_WINDOW = 67, UI_DOOR = 68;  // ItemUICategory

/** What a house can be fitted with, from the game: interior styles and sizes, and per type the items that fit it
 *  ({item, name, icon}). An exterior wall set (HousingUnitedExterior) brings its own door and windows. */
export async function fixtureOptions(repo) {
  const [item, hi, he, hu] = await Promise.all(['Item', 'HousingInterior', 'HousingExterior', 'HousingUnitedExterior'].map(n => sheet(repo, n)));
  const opts = {Wall: [], Floor: [], Light: [], Window: [], Door: []};
  for (const iid of item.rows.keys()) {
    const v = item.row(iid), [name, icon, add, ui] = [v[9], v[10], v[14], v[15]];
    if (!name) continue;
    const e = {item: iid, name, icon};
    if ([UI_WALL, UI_FLOOR, UI_LIGHT].includes(ui) && hi.has(add) && hi.row(add)[1] in SLOT_TYPES) opts[SLOT_TYPES[hi.row(add)[1]]].push(e);
    else if (ui === UI_WINDOW && he.has(add) && he.row(add)[1] === 3) opts.Window.push(e);
    else if (ui === UI_DOOR && he.has(add) && he.row(add)[1] === 4) opts.Door.push(e);
    else if (ui === UI_EXTERIOR_WALL && hu.has(add)) { opts.Window.push(e); opts.Door.push(e); }
  }
  // Sorted by code point, so the order doesn't depend on the browser's locale.
  for (const v of Object.values(opts)) v.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  // Which sizes each style has in the game (the Minimalist styles have no apartment), so the rest can't be picked.
  const sizesOf = {};
  for (const d of DISTRICT_CHOICES) {
    sizesOf[d] = [];
    for (const [z, n] of Object.entries(SIZES)) if (await repo.exists(`bg/${DISTRICTS[d]}${n}/level/bg.lgb`)) sizesOf[d].push(z);
  }
  return {districts: DISTRICT_CHOICES, sizes: Object.keys(SIZE_LEVELS), levels: SIZE_LEVELS, sizesOf, options: opts};
}

async function swapExterior(repo, path, ext) {
  const m = PLACEHOLDER.exec(path);
  if (!m || !(m[2] in ext)) return path;
  const [, , folder, side] = m, [pre, key] = ext[folder];
  const alt = `bgcommon/hou/dyna/${pre}/${folder}/${k4(key)}/asset/${pre}_${side}_${folder}${k4(key)}.sgb`;
  return await repo.exists(alt) ? alt : path;
}

class ShellBuilder extends GlbBuilder {
  constructor(repo, fixtures, opts) { super(repo, opts); this.fixtures = fixtures; this.level = null; }
  mesh(path) {
    const k = Object.keys(LEVELS).find(k => path.includes(`_${k}_`));
    this.level = k ? LEVELS[k] : null;
    return super.mesh(path);
  }
  material(name) {
    if (this.level) {
      const wall = this.fixtures.get(`${this.level}|Wall`), floor = this.fixtures.get(`${this.level}|Floor`);
      if (name.includes('/dyna/mat/wl/') && wall !== undefined) name = `bgcommon/hou/dyna/mat/wl/${k4(wall)}/material/rom_wl_2${k4(wall)}a.mtrl`;
      else if (name.includes('/dyna/mat/fl/') && floor !== undefined) name = `bgcommon/hou/dyna/mat/fl/${k4(floor)}/material/rom_fl_2${k4(floor)}a.mtrl`;
    }
    return super.material(name);
  }
}

/** What the interior level of a MakePlace save places, with the save's own lamps, door and windows put in: {list: as
 *  parts() gives them, data: the level file, lgb: its path, district, fixtures}. */
export async function shellParts(repo, save) {
  const district = save.interiorFixture.find(f => f.type === 'District')?.name ?? 'Mist';
  const size = SIZES[save.houseSize] ?? '2';
  let lgb = `bg/${DISTRICTS[district] ?? DISTRICTS.Mist}${size}/level/bg.lgb`;
  if (!await repo.exists(lgb)) lgb = `bg/${DISTRICTS.Mist}${size}/level/bg.lgb`;  // the Minimalist styles have no apartment
  const fixtures = await fixtureKeys(repo, save), ext = await exteriorParts(repo, save);
  const list = [], data = await repo.read(lgb);
  for (const part of parts(data)) {
    let p = part.path;
    if (SKIP.some(x => p.includes(x))) continue;
    if (p.includes('/lmp/')) {  // ceiling lamp: swap for the floor's chosen light fixture
      const lvl = part.t[1] < 0 ? 'Basement' : part.t[1] < 7 ? 'Ground Floor' : 'Upper Floor';
      const k = fixtures.get(`${lvl}|Light`);
      if (k !== undefined) {
        const alt = `bgcommon/hou/dyna/lmp/lp/${k4(k)}/asset/lmp_s0_m${k4(k)}.sgb`;
        if (await repo.exists(alt)) p = alt;
      }
    }
    list.push({...part, path: await swapExterior(repo, p, ext)});
  }
  return {list, data, lgb, district, fixtures};
}

/** The house interior for a MakePlace save (houseSize + interiorFixture, door/window): {glb, log, warnings}. */
export async function buildShell(repo, save, opts = {}) {
  const {list, data, lgb, district, fixtures} = await shellParts(repo, save), b = new ShellBuilder(repo, fixtures, opts), kids = [];
  // (Some ceiling lamps turn.)
  for (const {path, t, r, s} of list) kids.push(await b.movingNode(path.includes('/lmp/') ? await itemMoves(repo, path).catch(() => null) : null, path, t, r, s));
  const root = {name: 'shell', children: kids};
  // The level's environment probe: the game's ambient ("bounce") light for the interior.
  const envs = envLocations(data);
  if (envs.length) {
    const sh = ambientSh(await repo.read(envs[0].amb));
    if (sh) root.extras = {ambientSH: sh, envMap: envs[0].tex};
  }
  b.nodes.push(root);
  return {glb: b.write(b.nodes.length - 1), warnings: b.warnings,
          log: `shell: ${district} -> ${lgb}`};
}
