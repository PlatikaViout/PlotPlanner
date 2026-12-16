// A player character as one .glb: the race's skeleton (body, face and hair parts), skinned body, face, hair and tail
// meshes, and the basic movement animations (idle, walk, run, sprint, jump), all read from the game.
//
// Body, underwear and gear: the game has them for some races only (c0101 male, c0201 female, …); the others wear those of
// the race they descend from in the race deformer's tree (chara/xls/boneDeformer/human.pbd), reshaped by it.
//
// And the two minions a flying friend shows as (buildMinion): a model, skeleton and animations of their own.

import {GlbBuilder, normalMap, opaque} from './build.js';
import {parseMdl, lodMeshes, meshArrays, meshSkin} from './mdl.js';
import {parseMtrl, decodeTex, resize} from './textures.js';
import {readSkeleton, readPap, splineAnimation} from './havok.js';
import {specFromCustomize, paletteColors, bodySize} from './appearance.js';
import {colorTable, dyedRows} from './dye.js';
import {SLOTS, gearPieces, wornParts} from './gear.js';

const utf8 = new TextDecoder();

const ANIMS = [  // [clip name, file, animation name]
  ['idle', 'idle', 'cbnm_id0'], ['walk', 'move_a', 'cbnm_01f_lp0'], ['walkBack', 'move_a', 'cbnm_01b_lp0'],
  ['run', 'move_a', 'cbnm_02f_lp0'], ['sprint', 'move_a', 'cbnm_sprint_lp0'],
  ['jumpStart', 'move_a', 'cbnm_jump_1'], ['jumpAir', 'move_a', 'cbnm_jump_2'], ['jumpLand', 'move_a', 'cbnm_jump_3'],
  ['strafeLeft', 'move_b', 'cbnm_01l_lp0'], ['strafeRight', 'move_b', 'cbnm_01r_lp0'],
  ['runLeft', 'move_b', 'cbnm_02l_lp0'], ['runRight', 'move_b', 'cbnm_02r_lp0'],
  ['turnLeft', 'move_b', 'cbnm_trn_l_lp'], ['turnRight', 'move_b', 'cbnm_trn_r_lp'],
];
// Shaders that take the vertex colour (as glTF COLOR_0): hair.shpk multiplies its colour by it (dark lash roots), the
// two overlays below mix by it.
const VERTEX_COLOUR = new Set(['hair.shpk', 'charactertattoo.shpk', 'characterocclusion.shpk']);
const pad4 = n => String(n).padStart(4, '0');
const srgb = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

// ---------- small matrix helpers (column-major, as glTF) ----------
function compose(t, r, s) {
  const [x, y, z, w] = r, x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  return [(1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
          (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
          (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0, t[0], t[1], t[2], 1];
}
function mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function invert(m) {  // affine inverse
  const [a, b, c, , d, e, f, , g, h, i] = m, t = [m[12], m[13], m[14]];
  const A = e * i - f * h, B = -(b * i - c * h), C = b * f - c * e, det = a * A + d * B + g * C;
  const D = -(d * i - f * g), E = a * i - c * g, F = -(a * f - c * d), G = d * h - e * g, H = -(a * h - b * g), I = a * e - b * d;
  const inv = [A / det, B / det, C / det, 0, D / det, E / det, F / det, 0, G / det, H / det, I / det, 0, 0, 0, 0, 1];
  for (let r = 0; r < 3; r++) inv[12 + r] = -(inv[r] * t[0] + inv[4 + r] * t[1] + inv[8 + r] * t[2]);
  return inv;
}

/** EST table (chara/xls/charadb/*.est): the skeleton id for (set id, race code), or 0. */
function estLookup(d, id, race) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength), n = v.getUint32(0, true);
  for (let i = 0; i < n; i++)
    if (v.getUint16(4 + i * 4, true) === id && v.getUint16(6 + i * 4, true) === race) return v.getUint16(4 + n * 4 + i * 2, true);
  return 0;
}

/** The race's skeleton with the face and hair parts merged in, then the bones the hat and top worn bring along (`gear`:
 *  ['met', 'm', set, race] and ['top', 't', set, race], the race being the one whose model it is: the table and the
 *  skeleton are that race's too): {names, parents, pose, world, bodyBones (how many come first from the body),
 *  faceSkeleton (its id), faceNames (its own bone names, which face animations index)}. */
async function skeleton(repo, race, face, hair, gear = []) {
  const r = pad4(race), sk = readSkeleton(await repo.read(`chara/human/c${r}/skeleton/base/b0001/skl_c${r}b0001.sklb`));
  const names = [...sk.names], parents = [...sk.parents], pose = [...sk.pose], extra = {bodyBones: names.length};
  for (const [kind, letter, id, from = race] of [['face', 'f', face], ['hair', 'h', hair], ...gear]) {
    const table = kind === 'met' || kind === 'top' ? `extra_${kind}` : `${kind}SkeletonTemplate`, c = `c${pad4(from)}`;
    const est = await repo.read(`chara/xls/charadb/${table}.est`).catch(() => null);
    const sid = est && estLookup(est, id, from);
    if (!sid) continue;
    const path = `chara/human/${c}/skeleton/${kind}/${letter}${pad4(sid)}/skl_${c}${letter}${pad4(sid)}.sklb`;
    if (!await repo.exists(path)) continue;  // (the table names one the game hasn't, for many hairstyles without bones of their own)
    const part = readSkeleton(await repo.read(path));
    if (kind === 'face') Object.assign(extra, {faceSkeleton: sid, faceNames: part.names});
    part.names.forEach((n, i) => {
      if (names.includes(n)) return;  // the attachment bones (j_kao, …) are the body skeleton's
      const p = part.parents[i];
      // (Only the Herklaedi's attachment bone has a name of its own, n_ex_top: the game hangs it on the chest bone, where it stands.)
      names.push(n); parents.push(names.indexOf(p < 0 ? 'j_sebo_c' : part.names[p])); pose.push(p < 0 ? {t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1]} : part.pose[i]);
    });
  }
  return {names, parents, pose, world: restWorld(parents, pose), ...extra};
}
/** Each bone's matrix in the rest pose, from the root down. */
function restWorld(parents, pose) {
  const world = [];
  parents.forEach((p, i) => {
    const local = compose(pose[i].t, pose[i].r, pose[i].s);
    world[i] = p < 0 ? local : mul(world[p], local);
  });
  return world;
}
/** Bones as nodes (local rest pose), joint i = node i; the root bones are returned. For a builder without nodes yet. */
function addBones(b, sk) {
  sk.names.forEach((name, i) => {
    const p = sk.pose[i];
    b.nodes.push({name, translation: p.t, rotation: p.r, scale: p.s});
  });
  sk.parents.forEach((p, i) => { if (p >= 0) (b.nodes[p].children ??= []).push(i); });
  return sk.parents.map((_, i) => i).filter(i => sk.parents[i] < 0);
}

/** The race deformer's file (chara/xls/boneDeformer/human.pbd): a tree of races, each with matrices relative to its
 *  parent. {d, v, byRace(race) and parentOf(entry): its entries {race, link, offset}}, or null. */
async function raceTree(repo) {
  let d;
  try { d = await repo.read('chara/xls/boneDeformer/human.pbd'); } catch { return null; }
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength), u16 = o => v.getUint16(o, true), u32 = o => v.getUint32(o, true);
  const treeAt = base => {
    const n = u32(base), links = base + 4 + n * 12;
    const head = i => ({race: u16(base + 4 + i * 12), link: u16(base + 6 + i * 12), offset: base + v.getInt32(base + 8 + i * 12, true)});
    const byRace = r => Array.from({length: n}, (_, i) => head(i)).find(h => h.race === r);
    const parentOf = h => { const pl = u16(links + h.link * 8); return pl === 0xFFFF ? null : head(u16(links + pl * 8 + 6)); };
    return {d, v, byRace, parentOf};
  };
  // Hats have deformers of their own on Hrothgar and Viera: a flatbuffer after the tree ('EPBD', u32 1, u32 size, u32 0,
  // then the buffer), its third field a list of {race, the race it descends from, the kinds of hat (.eqp bits 41-43),
  // a tree like the file's own with the kind for a race}.
  let end = 0; { const n = u32(0); for (let i = 0; i < n; i++) end = Math.max(end, u32(8 + i * 12)); }
  const tag = d.findIndex((x, i) => i >= end && x === 0x45 && d[i + 1] === 0x50 && d[i + 2] === 0x42 && d[i + 3] === 0x44 && u32(i + 4) === 1);
  const hats = (race, kind) => {
    if (tag < 0) return null;
    try { return hatTree(race, kind); } catch { return null; }  // (another layout after a patch: hats as they come)
  };
  const hatTree = (race, kind) => {
    const ref = o => o + u32(o), field = (t, k) => { const vt = t - v.getInt32(t, true), o = 4 + k * 2 < u16(vt) ? u16(vt + 4 + k * 2) : 0; return o ? t + o : 0; };
    const list = ref(field(ref(tag + 16), 2));
    for (let i = 0; i < u32(list); i++) {
      const t = ref(list + 4 + i * 4), kinds = ref(field(t, 2));
      if (u16(field(t, 0)) === race && Array.from({length: u32(kinds)}, (_, k) => u32(kinds + 4 + k * 4)).includes(kind)) return treeAt(ref(field(t, 3)) + 4);
    }
    return null;
  };
  return {...treeAt(0), hats};
}

/** `race` and the races it descends from, nearest first: whose models and skins it wears when it has none of its own.
 *  A Lalafell woman 1201, 1101, 101; a Hrothgar man 1501, 901, 101; a Miqo'te woman 801, 201, 101. */
async function raceLine(repo, race) {
  const tree = await raceTree(repo), line = [];
  for (let h = tree?.byRace(race); h; h = tree.parentOf(h)) line.push(h.race);
  return [race, ...line, ...(Math.floor(race / 100) % 2 || line.length ? [] : [201]), 101].filter((r, i, a) => a.indexOf(r) === i);
}

/** The race deformer from race `from`'s models to race `to`: per joint of `sk`, a 3×4 row-major matrix to apply to
 *  rest-pose vertices weighted to it, or null if the tree has no path between them. A bone a level leaves out uses its
 *  nearest listed ancestor's. */
async function raceDeformer(repo, from, to, sk, kind = 0) {
  const all = await raceTree(repo), tree = kind && all?.hats(to, kind) || all, hat = tree !== all;
  if (!tree) return null;
  const {d, v, byRace, parentOf} = tree;
  const path = [];  // deformers from `to` up to (not including) `from`
  for (let h = byRace(hat ? kind : to); h && h.race !== from; h = parentOf(h)) path.push(h);
  if (!path.length || !byRace(from) || parentOf(path.at(-1))?.race !== from) return null;
  const levels = path.reverse().map(({offset: o}) => {
    const count = v.getInt32(o, true), at = (o + 4 + count * 2 + 3) & ~3, map = new Map();
    for (let i = 0; i < count; i++) {
      const s = o + v.getUint16(o + 4 + i * 2, true);
      map.set(utf8.decode(d.subarray(s, d.indexOf(0, s))), Array.from({length: 12}, (_, k) => v.getFloat32(at + i * 48 + k * 4, true)));
    }
    return map;
  });
  const lookup = (map, j) => { for (; j >= 0; j = sk.parents[j]) if (map.has(sk.names[j])) return map.get(sk.names[j]); return null; };
  // Compose 3×4 matrices: a then b (b · a).
  const then = (a, b) => Array.from({length: 12}, (_, k) => {
    const r = k >> 2, c = k & 3;
    return b[r * 4] * a[c] + b[r * 4 + 1] * a[4 + c] + b[r * 4 + 2] * a[8 + c] + (c === 3 ? b[r * 4 + 3] : 0);
  });
  return sk.names.map((_, j) => levels.reduce((m, map) => { const x = lookup(map, j); return x ? (m ? then(m, x) : x) : m; }, null));
}

// Characters are seen up close: their textures keep the game's size (up to this), where furniture's are shrunk.
const CHARA_TEX_SIZE = 4096;  // the game's own sizes (2048 at most for characters): nothing is shrunk

/** Whether a submesh with these attributes shows. Facial features (atr_fv_a … atr_fv_g: scars, markings and the
 *  like, chosen in character creation) show only when `features` lists their letter. A gear piece's own optional
 *  parts (atr_mv_a … atr_mv_j on a hat, atr_tv_a … on a body's piece, gv, dv, sv) show when its variant's .imc entry sets
 *  their bit. `off`: what other gear hides (gear.js wornParts). Everything else shows. */
const shown = (attributes, features, imcMask = 0x3FF, off = []) => attributes.every(a => {
  if (off.includes(a)) return false;
  if (a.startsWith('atr_fv_')) return features.includes(a.slice(7));
  const m = /^atr_[a-z]v_([a-j])$/.exec(a);
  return !m || !!(imcMask >> (m[1].charCodeAt(0) - 97) & 1);
});
const srgbOf = c => Math.round(255 * Math.min(1, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
// srgbOf without a power per pixel channel (a third of a character's build): the least value that gives each of 0-255, and
// for each 4096th from 0 to 1 the one it gives.
const SRGB_FROM = Float64Array.from({length: 257}, (_, k) => {
  if (k === 0 || k === 256) return k ? Infinity : 0;
  let a = 0, b = 1;  // srgbOf(a) < k <= srgbOf(b), down to neighbouring doubles
  for (let m = 0.5; m > a && m < b; m = (a + b) / 2) if (srgbOf(m) < k) a = m; else b = m;
  return b;
});
const SRGB_AT = Uint8Array.from({length: 4096}, (_, i) => srgbOf(i / 4096));
/** A linear value (1 and over: 1) as an sRGB byte. */
function toSrgb(c) {
  if (c >= 1) return 255;
  if (!(c >= 0)) return srgbOf(c);
  let k = SRGB_AT[c * 4096 | 0];
  while (c >= SRGB_FROM[k + 1]) k++;
  return k;
}
const mix = (a, b, t) => a + (b - a) * t;
const luma = c => 0.29891 * c[0] + 0.58661 * c[1] + 0.11448 * c[2];  // the game's weights (its shaders use these)
const squared = c => c.slice(0, 3).map(x => x * x);
// iris.shpk's material values: the white of the eye's colour (squared in the shader) and how far it takes on the skin
// colour, from the first value at black skin to the second at white (0.3 and 0 on the eyes read).
const C_SCLERA = 0x11C90091, C_SCLERA_TINT = 0x1A60F60E;
const SKIN_SHINE_MAX = 1.5;  // the skin's shine map holds shine / this, so (0.7 + 0.8 × brightness) × mask can pass 1
// skin.shpk's material values: the layer of its tile textures (chara/common/texture/tile_orb_array.tex and
// tile_norm_array.tex, 64 layers of 64²), how much of the tile the skin takes, and the lips' roughness factor. Every
// skin material read (faces and bodies) has layer 63, 1 and 0.7 (the shader's defaults: 0, 1, 0.7).
const C_TILE_INDEX = 0x4255F2F4, C_TILE_ALPHA = 0x12C6AC9F, C_LIP_ROUGHNESS = 0x3632401A;
const F_SEE_THROUGH = 0x10;  // a material's shader flag: drawn in the see-through passes too
const C_ALPHA_APERTURE = 0xD62BF368, C_ALPHA_OFFSET = 0xD07A6A65;
const C_VERTEX_ALPHA_OFF = 0xAD94E254;  // 1: the vertex alpha isn't the cloth's (a Grisly Bear Suit's patches have 0)
const GLASS_BACKDROP = 0.5;  // how light what's behind tinted glass is taken to be
const GLASS = 'characterglass.shpk', TIGHTS = 'characterstockings.shpk';
/** The alpha at which a see-through gear material is solid: the cut-out threshold, in the two shaders that divide by it
 *  (characterglass and charactertransparency take the alpha as it is, whatever the threshold says). */
const solidAt = m => m.alpha > 0 && /^character(legacy)?\.shpk$/.test(m.shader) ? m.alpha : 1;
/** Its alpha for its normal map's blue (0-255): over solidAt, plus g_AlphaOffset x (1 - |N.V|)^g_AlphaAperture, denser
 *  edge-on (here its mean over a round shape). */
function sheerAlpha(m) {
  const off = m.constants.get(C_ALPHA_OFFSET)?.[0] ?? 0, p = m.constants.get(C_ALPHA_APERTURE)?.[0] ?? 2, edge = off * 2 / ((p + 1) * (p + 2)), top = solidAt(m);
  return v => { const a = v / 255; return Math.min(1, (a + edge * Math.min(1, a * 10 / 3)) / top); };
}
// skin.shpk's version key, and the version on a Hrothgar's body: fur, coloured as the hair (its face has the face's version).
const K_SKIN_KIND = 0x380CAED0, V_SKIN_FUR = 0x57FF3B64;
const K_DECAL = 0xD2777173, V_DECAL_RGBA = 0xF35F5131;  // GetDecalColor: the gear shows its variant's emblem
// skin.shpk's G-buffer pass blends the mask's green (roughness) with the tile's green as a soft light: 0.5 keeps it,
// above it rises toward √roughness, below toward roughness². Layer 63's green is 0.99, so skin is rougher than its mask.
const GEAR_SHADER = /^character(?!tattoo|occlusion)/;  // (those two are the face's overlays)
/** The indices of a mesh's submeshes that `show`. */
function partsShown(m, idx, show) {
  if (m.submeshes.every(show)) return idx;
  const runs = m.submeshes.filter(show).map(s => idx.subarray(s.start - m.start, s.start - m.start + s.count)), out = new Uint16Array(runs.reduce((n, r) => n + r.length, 0));
  runs.reduce((at, r) => (out.set(r, at), at + r.length), 0);
  return out;
}
const softLight = (g, t) => t <= 0.5 ? 2 * g * t + (1 - 2 * t) * g * g : 2 * g * (1 - t) + (2 * t - 1) * Math.sqrt(g);

/** A file that couldn't be read just now (the browser's DOMException; one the game hasn't is another error): the build
 *  fails, so the character isn't kept without it, and the next one asks for it again. */
const unread = e => { if (e instanceof DOMException) throw e; };
const tileFiles = new WeakMap();
/** A layer of tile_orb_array.tex, decoded. The file is kept: gear asks for several layers a piece. */
async function tileLayer(repo, layer) {
  if (!tileFiles.has(repo)) {
    const file = repo.read('chara/common/texture/tile_orb_array.tex', {allLods: true});
    tileFiles.set(repo, file); file.catch(() => tileFiles.delete(repo));
  }
  return decodeTex(await tileFiles.get(repo), 64, layer).data;
}
/** A texture enlarged without mixing its pixels. */
function enlarged({width, height, data}, w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
    const from = (Math.floor(y * height / h) * width + Math.floor(x * width / w)) * 4;
    for (let c = 0; c < 4; c++) out[i + c] = data[from + c];
  }
  return {width: w, height: h, data: out};
}
const sheerSeen = new WeakMap();  // by repo: how each model's materials are seen through (seeThrough), once measured

class CharaBuilder extends GlbBuilder {
  constructor(repo, opts, colors, features) { super(repo, opts); this.colors = colors; this.features = features; this.named = true; this.shapes = []; this.boneScale = new Map(); this.boneMove = new Map(); this.sized = new Map(); this.headTop = -Infinity; }

  /** The skin tile's layer as its average (red, green, blue, alpha, 0-1): the game tiles it 20 times over a face and
   *  100 over a body (on the second UV set), and layer 63, the one skin uses, is flat to within 1-2%, so its average
   *  stands for it. Unreadable: the neutral tile (1, 0.5, 1, 1). */
  tileOrb(layer) {
    return (this.tiles ??= new Map()).get(layer) ?? this.tiles.set(layer, (async () => {
      try {
        const d = await tileLayer(this.repo, layer), s = [0, 0, 0, 0];
        for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 4; c++) s[c] += d[i + c];
        return s.map(x => x / (d.length / 4) / 255);
      } catch (e) { unread(e); this.warnings.push(`skin tile ${layer}: ${e.message}`); return [1, 0.5, 1, 1]; }
    })()).get(layer);
  }

  /** As GlbBuilder.image, at full size; normal maps are lossless (JPEG blocks show as dents up close). */
  image(path, mode) {
    return this._texture(`${path}|${mode}|full`, async () => {
      const img = decodeTex(await this.repo.read(path), CHARA_TEX_SIZE);
      return mode === 'normal' ? normalMap(img, CHARA_TEX_SIZE) : mode === 'rgb' ? opaque(img) : img;
    }, mode === 'rgb' ? 'png' : 'png');
  }

  /** Character shaders, as the game's materials describe them: colours from the character's settings and the gear's
   *  colour table, and from the textures' masks each pixel's shine, roughness, metal and shading (put in glTF's
   *  occlusion/roughness/metal texture and KHR_materials_specular). Channels, per shader:
   *  - skin: normal blue the skin tone, normal alpha the lips; mask red shine, green roughness, blue soft (lit through).
   *  - hair: normal blue the highlights, normal alpha the cut-out; mask red shine, green roughness, alpha strand shade.
   *  - iris: mask blue the iris.
   *  - gear: id red the colour-table row pair, green the blend; mask red the shine's strength, green the roughness (in the
   *    legacy shader the shine's colour), blue the colour. Rows (32 values): 0–2 colour, 4–6 shine colour, 8–10 glow, 16 roughness, 18 metal,
   *    24 the effect; legacy rows: 3 gloss, 7 shine strength (older 16-value tables the other way round). */
  async material(path, dyes = [], left = false, sheer = null, decal = 0) {
    const mat = {name: path.slice(path.lastIndexOf('/') + 1), pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.6}};
    let m;
    let raw, table;
    try { raw = await this.repo.read(path); m = parseMtrl(raw); } catch (e) { this.warnings.push(`material ${path}: ${e.message}`); return mat; }
    const find = (...ends) => m.textures.find(t => ends.some(e => t.endsWith(e)));
    const norm = find('_norm.tex', '_n.tex'), base = find('_base.tex', '_d.tex'), mask = find('_mask.tex', '_m.tex');
    mat.extras = {shader: m.shader};
    const lin = c => [...c.map(srgb), 1];
    const tex = (path, size) => this.repo.read(path).then(b => decodeTex(b, size ?? CHARA_TEX_SIZE));
    const fit = async (path, w, h) => resize(await tex(path), w, h).data;
    if (norm && m.shader !== 'iris.shpk') {
      try { mat.normalTexture = {index: await this.image(norm, 'normal')}; } catch (e) { this.warnings.push(`normal ${norm}: ${e.message}`); }
    }
    // The masks' maps: `make()` bakes {orm, spec} (each {width, height, data}) once for both textures. `plain`: no
    // shading (red) and no metal (blue) in the orm map, so the viewer binds it for roughness only (extras.plainOrm):
    // a texture unit each, and the Au Ra's face with its paint ran out of them.
    const maps = (key, make, intensity = 0, plain = false) => {
      let baked;
      const get = () => (baked ??= make());
      return Promise.all([
        this._texture(`${key}|orm`, async () => (await get()).orm, 'png'),
        this._texture(`${key}|spec`, async () => (await get()).spec, 'png'),
      ]).then(([orm, spec]) => {
        if (orm !== null) {
          mat.pbrMetallicRoughness.metallicRoughnessTexture = {index: orm};
          Object.assign(mat.pbrMetallicRoughness, {metallicFactor: plain ? 0 : 1, roughnessFactor: 1});
          if (plain) mat.extras.plainOrm = true;
          else mat.occlusionTexture = {index: orm};
        }
        // As a colour it scales the reflectance head-on only; as an intensity (its alpha × the factor) the whole
        // highlight, grazing angles too, as the game's character passes scale theirs.
        // 'f0': rgb the reflectance head-on / the alpha, alpha the highlight's strength (also the reflectance at grazing angles);
        // three.js has F0 = min(0.04 x factor x rgb, 1) x alpha, so a factor of 25 (glTF sets no limit) makes rgb the F0 itself.
        if (spec !== null) this.extend(mat, 'KHR_materials_specular', intensity === 'f0'
          ? {specularTexture: {index: spec}, specularColorTexture: {index: spec}, specularColorFactor: [25, 25, 25]} : intensity ? {specularTexture: {index: spec}, specularFactor: intensity}
                                                                               : {specularColorTexture: {index: spec}});
      });
    };
    // Mask-only maps (skin, hair): red shine, green roughness, `ao(px)` the shading.
    const maskMaps = (ao = null, shine = 1) => mask && maps(`${mask}|${m.shader}|${shine}`, async () => {
      const img = await tex(mask, CHARA_TEX_SIZE / 2), d = img.data, n = d.length;
      const orm = new Uint8Array(n), spec = new Uint8Array(n);
      for (let i = 0; i < n; i += 4) {
        orm[i] = ao ? ao(d, i) : 255; orm[i + 1] = Math.max(10, d[i + 1]); orm[i + 2] = 0; orm[i + 3] = 255;
        spec[i] = spec[i + 1] = spec[i + 2] = toSrgb(d[i] / 255 * shine); spec[i + 3] = 255;
      }
      return {orm: {...img, data: orm}, spec: {...img, data: spec}};
    }, 0, !ao);

    if (m.shader === 'skin.shpk') {
      // As the game's skin shader (skin.shpk, disassembled): texture² × lerp(1, skin colour², normal map's blue), then on
      // the face lerp to the lip colour² by the normal map's alpha × the lip colour's own alpha, all × the material's
      // colour² (g_DiffuseColor, 1.4 on every skin material). Squared: the game's own conversion to linear (its colour
      // buffer holds the palette's colours squared). Skin is the blue at full; Au Ra scales and horns at about half
      // keep most of their own colour.
      // Cut out where the texture's alpha is under the material's threshold (0.5 on every face, none on bodies): the
      // pointed scale pieces beside an Au Ra's brows are cards, shaped by it.
      const sq = c => c.slice(0, 3).map(x => x * x), cut = m.alpha > 0;
      const f = [...sq(this.colors.skin), 1], gain = sq(m.color);
      const lips = path.includes('/obj/face/') ? this.colors.lips : null;
      // A Hrothgar's fur, by the version's own rule: the normal map's alpha takes the hair's colour² on (toward the
      // highlights' by the mask's alpha, the pattern) instead of the lips, under the skin tone.
      const fur = m.keys.some(([k, v]) => k === K_SKIN_KIND && v === V_SKIN_FUR) && mask ? [sq(this.colors.hair), sq(this.colors.highlights ?? this.colors.hair)] : null;
      const furKey = fur ? `|fur|${fur}` : '';
      /** The colour (channel `c`, before the gain and the tile) for the textures' values 0–1: base, normal blue and alpha, mask alpha. */
      const tone = (bc, nb, na, ma, c) => {
        if (!fur) return bc * bc * (1 + nb * (f[c] - 1));
        const x = 1 + na * (fur[0][c] + (fur[1][c] - fur[0][c]) * ma - 1);
        return bc * bc * (x + nb * (f[c] - x));
      };
      // The skin tile (see tileOrb), as the G-buffer pass mixes it in: by the normal map's blue (the skin) × the
      // material's tile share (× the vertex alpha, 1 here), its blue on the colour, alpha on the shine, green on the
      // roughness (softLight); its red goes to the skin blur's share, its normal map (flat on layer 63) to the relief.
      const tile = await this.tileOrb(Math.trunc(m.constants.get(C_TILE_INDEX)?.[0] ?? 0)), tileShare = m.constants.get(C_TILE_ALPHA)?.[0] ?? 1;
      const lipRough = m.constants.get(C_LIP_ROUGHNESS)?.[0] ?? 0.7, tileW = nb => Math.min(1, Math.max(0, nb * tileShare));
      const tk = `${tile.map(x => x.toFixed(3))}|${tileShare}`;
      if (base && norm) {
        mat.pbrMetallicRoughness.baseColorTexture = {index: await this._texture(`${base}|${norm}|skin|${f}|${lips}|${gain}|${cut}|${tk}${furKey ? `|${mask}${furKey}` : ''}`, async () => {
          const img = await tex(base), d = img.data, nm = await fit(norm, img.width, img.height), mk = fur ? await fit(mask, img.width, img.height) : null;
          const lc = lips ? sq(lips) : null;
          for (let i = 0; i < d.length; i += 4) {
            const nb = nm[i + 2] / 255, t = lips ? nm[i + 3] / 255 * lips[3] : 0, tb = 1 + tileW(nb) * (tile[2] - 1);
            for (let c = 0; c < 3; c++) {
              const skin = tone(d[i + c] / 255, nb, nm[i + 3] / 255, mk ? mk[i + 3] / 255 : 0, c);
              d[i + c] = toSrgb(gain[c] * tb * (skin + (t ? (lc[c] - skin) * t : 0)));
            }
            // Alpha: 0 cut out; else 0.75 to 1, how much is skin, for the skin blur (scales and horns stay sharp).
            d[i + 3] = cut && d[i + 3] < 128 ? 0 : Math.round(255 * (0.75 + 0.25 * Math.max(0, 2 * nb - 1)));
          }
          return img;
        }, 'png')};
        if (cut) { mat.alphaMode = 'MASK'; mat.alphaCutoff = 0.5; }
      } else {
        if (base) mat.pbrMetallicRoughness.baseColorTexture = {index: await this.image(base, 'rgb')};
        mat.pbrMetallicRoughness.baseColorFactor = [...f.slice(0, 3).map((x, c) => x * gain[c]), 1];
      }
      mat.pbrMetallicRoughness.roughnessFactor = 0.55;  // without a mask
      // Roughness as skin.shpk's G-buffer pass writes it: the mask's green, × lerp(1, 0.7, the lips), soft-lit by the
      // tile's green (on skin about its square root: rougher than the mask). Shine as its second pass scales it: the
      // mask's red × the tile's alpha × the vertex colour's blue (1 over the face's skin) × (0.7 + 0.8 × the colour's
      // brightness), on the whole highlight. The face's relief at full, as the game has it (the vertex colour's red, ~0
      // on the face, would flatten it toward the muscle setting).
      if (mask) await maps(`${mask}|${base}|${norm}|skin|${f}|${lips}|${gain}|${tk}|${lipRough}${furKey}`, async () => {
        const img = await tex(mask, CHARA_TEX_SIZE / 2), d = img.data, n = d.length;
        const bs = base ? await fit(base, img.width, img.height) : null, nm = norm ? await fit(norm, img.width, img.height) : null;
        const lc = lips ? sq(lips) : null, orm = new Uint8Array(n), spec = new Uint8Array(n), al = [0, 0, 0];
        for (let i = 0; i < n; i += 4) {
          const nb = nm ? nm[i + 2] / 255 : 1, t = lips && nm ? nm[i + 3] / 255 * lips[3] : 0, w = tileW(nb), tb = 1 + w * (tile[2] - 1);
          for (let c = 0; c < 3; c++) {
            const skin = tone(bs ? bs[i + c] / 255 : 1, nb, nm ? nm[i + 3] / 255 : 0, d[i + 3] / 255, c);
            al[c] = gain[c] * tb * (skin + (t ? (lc[c] - skin) * t : 0));
          }
          const rough = softLight(d[i + 1] / 255 * (1 + t * (lipRough - 1)), 0.5 + w * (tile[1] - 0.5));
          orm[i] = 255; orm[i + 1] = Math.max(10, Math.round(255 * rough)); orm[i + 2] = 0; orm[i + 3] = 255;
          // The shine's colour channels are unused (an intensity reads only alpha): red carries the mask's blue, how
          // much the skin blur takes (skin.shpk's G-buffer passes it on for the blur pass).
          spec[i] = d[i + 2]; spec[i + 1] = spec[i + 2] = 255;
          spec[i + 3] = Math.round(255 * Math.min(1, d[i] / 255 * (1 + w * (tile[3] - 1)) * (0.7 + 0.8 * luma(al)) / SKIN_SHINE_MAX));
        }
        return {orm: {...img, data: orm}, spec: {...img, data: spec}};
      }, SKIN_SHINE_MAX, true);
      // Muscle tone: how strong the body's relief is (skin.shpk: the normal's x and y × lerp(1, the setting, the vertex
      // colour's red), which is about 1 on bodies but for the seams, 0 on faces).
      if (this.muscle && mat.normalTexture && path.includes('/obj/body/')) mat.normalTexture.scale = this.muscle;
      mat.extras.soft = true;  // lit through (the mask's blue): the viewer softens the light on it
      // Face paint, as skin.shpk draws it: lerp(colour, paint colour², the decal's red × the colour's alpha) on the
      // face's second UV set, before × g_DiffuseColor² (so the paint colour carries the gain here, as the map does).
      // The viewer mixes it in (material extras.decal, see maskCharacter); mirrored paints by 1 - u (a guess).
      const paint = this.facePaint, pc = this.colors.facePaint;
      if (paint && pc && path.includes('/obj/face/')) {
        const index = await this._texture(`decal_face|${paint.id}`, () => tex(`chara/common/texture/decal_face/_decal_${paint.id}.tex`), 'png')
          .catch(e => { this.warnings.push(`face paint ${paint.id}: ${e.message}`); return null; });
        if (index !== null) mat.extras.decal = {texture: index, color: [...pc.slice(0, 3).map((x, c) => x * x * gain[c]), pc[3]], flip: paint.flip};
      }
    } else if (m.shader === 'hair.shpk') {
      // Hair, tail, brows and lashes, as hair.shpk has it: mask alpha² × lerp(hair colour², highlight colour², t), t the
      // normal map's blue (saturate((b - 0.015) × 1.015)), when the character has highlights, × the vertex colour (1 on
      // the hair read) × the material's g_DiffuseColor² (1.4², as the factor: light hair passes 1); cut out by the
      // normal map's alpha. Its shine runs along the strands (anisotropic, as hair's highlights do).
      mat.pbrMetallicRoughness.roughnessFactor = 0.45;
      const hair = this.colors.hair, hl = this.colors.highlights ?? hair;
      if (norm) {
        mat.pbrMetallicRoughness.baseColorTexture = {index: await this._texture(`${norm}|${mask}|hair|${hair}|${hl}`, async () => {
          const img = await tex(norm), d = img.data;
          const shade = mask ? await fit(mask, img.width, img.height) : null;
          for (let i = 0; i < d.length; i += 4) {
            const a = shade ? shade[i + 3] / 255 : 1, t = Math.min(1, Math.max(0, (d[i + 2] / 255 - 0.015) * 1.015));
            for (let c = 0; c < 3; c++) d[i + c] = toSrgb(a * a * (hair[c] ** 2 + (hl[c] ** 2 - hair[c] ** 2) * t));
          }
          return img;
        }, 'png')};
        mat.pbrMetallicRoughness.baseColorFactor = [...squared(m.color), 1];
        // Brows and lashes are soft strokes, mostly under half opacity: blended. Hair is cut out. One-sided, as in the
        // game: hair is layered shells, and their back faces show through the gaps as dark panels. Brows and lashes
        // shine as hair.shpk's G-buffer has it: the mask's red² (about 0.1 on lashes), as an intensity, so that it scales
        // the edge-on shine too (three.js's default lit their edge-on cards white); roughness the mask's green.
        if (path.includes('/obj/face/')) {
          mat.alphaMode = 'BLEND';
          if (mask) await maps(`${mask}|${m.shader}|face`, async () => {
            const img = await tex(mask, CHARA_TEX_SIZE / 2), d = img.data, n = d.length;
            const orm = new Uint8Array(n), spec = new Uint8Array(n).fill(255);
            for (let i = 0; i < n; i += 4) {
              orm[i] = 255; orm[i + 1] = Math.max(10, d[i + 1]); orm[i + 2] = 0; orm[i + 3] = 255;
              spec[i + 3] = Math.round(d[i] * d[i] / 255);
            }
            return {orm: {...img, data: orm}, spec: {...img, data: spec}};
          }, 1, true);
        } else {
          mat.alphaMode = 'MASK'; mat.alphaCutoff = 0.5;
          await maskMaps();  // the strand shade (mask alpha) is already in the colour
          // The tail's fur runs another way on its texture: its shine stays plain.
          if (!path.includes('/obj/tail/')) this.extend(mat, 'KHR_materials_anisotropy', {anisotropyStrength: 0.6, anisotropyRotation: Math.PI / 2});
        }
      }
    } else if (m.shader === 'charactertattoo.shpk') {
      // A decal on the G-buffer's colour (charactertattoo.shpk): lerp(vertex colour, the feature colour², the normal
      // map's blue) × g_DiffuseColor², blended in by the normal map's alpha × the vertex alpha. Faces use it on the
      // lash texture with a black vertex colour: the dark lash line. The viewer draws it (extras.overlay, see
      // charaOverlays): the texture carries the blue (as colour) and the alpha.
      delete mat.normalTexture;
      if (norm) mat.pbrMetallicRoughness.baseColorTexture = {index: await this._texture(`${norm}|tattoo`, async () => {
        const img = await tex(norm), d = img.data;
        for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = toSrgb(d[i + 2] / 255);
        return img;
      }, 'png')};
      mat.alphaMode = 'BLEND';
      Object.assign(mat.extras, {overlay: 'tattoo', tattoo: squared(this.colors.feature ?? [0, 0, 0]), gain: squared(m.color)});
    } else if (m.shader === 'characterocclusion.shpk') {
      // Shade under the eyelids (characterocclusion.shpk, chara/common/texture/eye/eyelids_shadow.tex): multiplies the
      // G-buffer's colour by lerp(1, vertex green, a) (stored as a square root: the colour × that²) and its shine by
      // lerp(1, vertex blue, a); a = the texture's alpha × the vertex alpha. The viewer multiplies the lit picture.
      delete mat.normalTexture;
      const t = m.textures[0];
      if (t) mat.pbrMetallicRoughness.baseColorTexture = {index: await this._texture(`${t}|occlusion`, () => tex(t), 'png')};
      mat.alphaMode = 'BLEND';
      mat.extras.overlay = 'occlusion';
    } else if (m.shader === 'iris.shpk') {
      // As iris.shpk has it: texture² × lerp(white, eye colour², the mask's blue (the iris)), the white of the eye
      // being the material's colour² × lerp(1, skin colour², t), t from the material's pair by the skin's brightness;
      // its second pass multiplies by g_DiffuseColor² (1.4², the factor). Roughness the mask's green (about 0.27 on
      // the eyes read). Shine: by eye.
      const eye = left ? this.colors.eyeLeft : this.colors.eyes, skin = this.colors.skin.slice(0, 3).map(x => x * x);
      const white = (m.constants.get(C_SCLERA) ?? [1, 1, 1]).map(x => x * x), [t0, t1] = m.constants.get(C_SCLERA_TINT) ?? [0, 0];
      const ts = t0 + (t1 - t0) * luma(skin), sclera = white.map((w, c) => w * (1 + ts * (skin[c] - 1)));
      if (base) mat.pbrMetallicRoughness.baseColorTexture = {index: await this._texture(`${base}|${mask}|iris|${eye}|${sclera}`, async () => {
        const img = opaque(await tex(base)), d = img.data;
        const iris = mask ? await fit(mask, img.width, img.height) : null;
        for (let i = 0; i < d.length; i += 4) {
          const t = iris ? iris[i + 2] / 255 : 1;
          for (let c = 0; c < 3; c++) d[i + c] = toSrgb((d[i + c] / 255) ** 2 * (sclera[c] + (eye[c] ** 2 - sclera[c]) * t));
        }
        return img;
      }, 'png')};
      mat.pbrMetallicRoughness.baseColorFactor = [...squared(m.color), 1];
      mat.pbrMetallicRoughness.roughnessFactor = 0.08;  // without a mask
      if (mask) await maps(`${mask}|iris`, async () => {
        const img = await tex(mask, CHARA_TEX_SIZE / 2), d = img.data, orm = new Uint8Array(d.length);
        for (let i = 0; i < d.length; i += 4) { orm[i] = 255; orm[i + 1] = Math.max(10, d[i + 1]); orm[i + 2] = 0; orm[i + 3] = 255; }
        return {orm: {...img, data: orm}, spec: null};
      }, 0, true);
      this.extend(mat, 'KHR_materials_specular', {specularFactor: 1, specularColorFactor: [2, 2, 2]});
    } else if (m.shader.startsWith('character') && (table = colorTable(raw)) && (find('_id.tex') || norm)) {
      // Gear: each pixel's colour from the colour table (rows picked by the id texture: red / 17 the pair, green
      // from its second row (0) to its first (255); older materials without one by the normal map's alpha), dyed
      // rows taking the dye's values (dyedRows), times the diffuse texture² if there is one (squared, as character.shpk and
      // characterlegacy.shpk read it; the table's colours are linear). Its shine, roughness, metal and
      // glow from the same rows, with the mask.
      const glass = m.shader === GLASS, alphaOf = sheer ? sheerAlpha(m) : null;
      const id = find('_id.tex'), cut = !sheer && m.alpha > 0, legacy = m.shader === 'characterlegacy.shpk' || !table.wide;
      const F = await dyedRows(this.repo, table, dyes, m.shader), glow = Math.max(0, ...F.flatMap(r => [r[8], r[9], r[10]]));
      // The row's tile, as its average (see tileOrb), by its share (26): green on the roughness (softLight), blue on the
      // colour, alpha on the shine.
      const tiles = await Promise.all(F.map(async f => {
        const w = table.wide ? Math.min(1, Math.max(0, f[26])) : 0, t = w ? await this.tileOrb(Math.trunc(f[25] * 64)) : [1, 0.5, 1, 1];
        return [0.5 + w * (t[1] - 0.5), 1 + w * (t[2] - 1), 1 + w * (t[3] - 1)];
      }));
      // characterlegacy.shpk with a diffuse texture: no shading in the mask, and an `_s` is the shine's colour (× the
      // row's), unless a material key has it as a mask (red the strength, green the colour).
      const old = legacy && !!base, shineMap = mask ? null : find('_s.tex'), tinted = old && shineMap && !m.keys.some(([k, v]) => k === 0xC8BD1DEF && v === 0xA02F4828);
      const key = `${path}|${dyes}|gear${sheer ? '|sheer' : ''}`;
      Object.defineProperty(mat, 'fade', {value: 1 - (m.constants.get(C_VERTEX_ALPHA_OFF)?.[0] ?? 0)});  // how far the vertex alpha counts
      Object.defineProperty(mat, 'full', {value: sheer ? solidAt(m) : 1});  // the alpha that is solid
      // The variant's emblem, which the viewer draws on the second UV set where it lies in 0-1 (maskCharacter).
      if (decal && m.keys.some(([k, v]) => k === K_DECAL && v === V_DECAL_RGBA)) {
        const index = await this._texture(`decal_equip|${decal}`, () => tex(`chara/common/texture/decal_equip/-decal_${String(decal).padStart(3, '0')}.tex`), 'png')
          .catch(err => { unread(err); this.warnings.push(`emblem ${decal}: ${err.message}`); return null; });
        if (index !== null) mat.extras.decal = {texture: index, emblem: true};
      }
      let baked;
      const bake = () => (baked ??= (async () => {
        const tights = sheer && m.shader === TIGHTS ? await this.tightsMix(m, F) : null;
        let src = await tex(id ?? norm);
        // (A plain 4-pixel id texture under a whole print, the Neotunics': at the print's size.)
        const print = id && src.width < 16 && (base ?? (cut || sheer ? norm : null));
        if (print) { const {width, height} = await tex(print); src = enlarged(src, width, height); }
        const s = src.data, w = src.width, h = src.height;
        const dif = base ? await fit(base, w, h) : null;
        // Cut out by the normal map's blue, as character.shpk and characterlegacy.shpk both do (not the diffuse's alpha,
        // nor the normal map's: the pyjamas' round buttons are a circle in its blue, on a square card).
        const opacity = (cut || sheer) && norm ? (id ? await fit(norm, w, h) : s) : null;
        const mk = mask ?? shineMap ? await fit(mask ?? shineMap, w, h) : null;
        const out = new Uint8Array(s.length), orm = new Uint8Array(s.length), spec = new Uint8Array(s.length);
        const emit = glow > 0 ? new Uint8Array(s.length) : null, last = F.length - 1, f0 = [0, 0, 0];
        for (let i = 0; i < s.length; i += 4) {
          let ia, ib, t;
          if (id) { const p = Math.min(last >> 1, Math.round(s[i] / 17)); ia = 2 * p + 1; ib = 2 * p; t = s[i + 1] / 255; }
          else { const x = s[i + 3] / 255 * last, k = Math.floor(x); ia = k; ib = Math.min(last, k + 1); t = x - k; }
          const fa = F[ia], fb = F[ib], ta = tiles[ia], tb = tiles[ib];  // value k here: mix(fa[k], fb[k], t)
          const m0 = mk ? mk[i] / 255 : 1, m1 = mk ? mk[i + 1] / 255 : 1, m2 = mk ? mk[i + 2] / 255 : 1;
          // F0 = f0 x shine head-on, shine at grazing angles; `lit` the colour's share.
          let rough, shine, lit = mix(ta[1], tb[1], t);
          if (legacy) {
            // characterlegacy.shpk: a Phong highlight, (R.L)^gloss x strength x mask red squared, its F0 the row's shine colour x
            // mask green squared, with no 0.04 and the colour not darkened for it. As GGX: the roughness and scale that fit its
            // lobe best (gloss 1-100, seen at 18 to 66 degrees).
            const g = table.wide ? 3 : 7, gloss = Math.max(0.2, mix(fa[g], fb[g], t)), strength = mix(fa[10 - g], fb[10 - g], t);
            rough = (0.4 / (gloss + 0.85)) ** 0.25;
            shine = strength * (tinted ? 1 : m0 * m0) * mix(ta[2], tb[2], t) * 1.75 / (gloss + 0.75);
            for (let c = 0; c < 3; c++) f0[c] = mix(fa[4 + c], fb[4 + c], t) * (tinted ? (mk[i + c] / 255) ** 2 : m1 * m1);
            if (!old) lit *= m2 * m2;
          } else {
            // character.shpk: GGX, its F0 lerp(0.04, colour, metal), and everything it shines x the row's shine colour x
            // mask red squared (above 1 on metallic dyes: their silver is 0.04 x 4.4).
            const h = mix(fa[16], fb[16], t), metal = Math.min(1, Math.max(0, mix(fa[18], fb[18], t))), fx = fa[24];
            rough = softLight(h < 0.5 ? 2 * h * m1 : m1 + (2 * h - 1) * (1 - m1), mix(ta[0], tb[0], t));
            if (fx === 0 || fx === 7 || fx === 10 || fx === 12 || fx >= 17) lit *= m2 * m2;
            const k = m0 * m0 * mix(ta[2], tb[2], t);
            shine = Math.min(1, k * Math.max(mix(fa[4], fb[4], t), mix(fa[5], fb[5], t), mix(fa[6], fb[6], t)));
            for (let c = 0; c < 3; c++) {
              const colour = Math.max(0, mix(fa[c], fb[c], t)) * lit * (dif ? (dif[i + c] / 255) ** 2 : 1);
              f0[c] = shine > 0 ? (0.04 + (colour - 0.04) * metal) * mix(fa[4 + c], fb[4 + c], t) * k / shine : 0;
            }
            lit *= (1 - metal) * mix(fa[11], fb[11], t);
          }
          for (let c = 0; c < 3; c++) {
            out[i + c] = toSrgb(Math.max(0, mix(fa[c], fb[c], t)) * lit * (dif ? (dif[i + c] / 255) ** 2 : 1));
            spec[i + c] = toSrgb(Math.max(0, f0[c]));
            if (emit) emit[i + c] = toSrgb(Math.max(0, mix(fa[8 + c], fb[8 + c], t)) / glow);
          }
          orm[i] = 255; orm[i + 1] = Math.round(255 * Math.max(0.04, rough)); orm[i + 2] = 0;
          out[i + 3] = !opacity ? 255 : alphaOf ? Math.round(255 * alphaOf(opacity[i + 2])) : opacity[i + 2];
          if (tights && opacity) {
            const [cloth, skin] = tights(opacity[i + 2], t > 0.5 ? fb : fa), al = Math.max(1 / 255, 1 - skin);
            for (let c = 0; c < 3; c++) out[i + c] = toSrgb(srgb(out[i + c] / 255) * cloth / al);
            out[i + 3] = Math.round(255 * al);
          }
          if (glass) glassPixel(out, i, [0, 1, 2].map(c => Math.max(0, mix(fa[c], fb[c], t) * mix(fa[11], fb[11], t))));
          orm[i + 3] = 255; spec[i + 3] = Math.round(255 * Math.min(1, Math.max(0, shine)));
          if (emit) emit[i + 3] = 255;
        }
        const half = img => w > CHARA_TEX_SIZE / 2 ? resize(img, w >> 1, h >> 1) : img;
        return {base: {width: w, height: h, data: out}, orm: half({width: w, height: h, data: orm}),
                spec: half({width: w, height: h, data: spec}), emit: emit && half({width: w, height: h, data: emit})};
      })());
      mat.pbrMetallicRoughness.baseColorTexture = {index: await this._texture(key, async () => (await bake()).base, cut ? 'png' : 'png')};
      if (sheer) { mat.alphaMode = 'BLEND'; mat.extras.sheer = glass ? 'glass' : 'cloth'; }
      else if (cut) { mat.alphaMode = 'MASK'; mat.alphaCutoff = Math.min(0.9, m.alpha); }
      await maps(key, async () => { const {orm, spec} = await bake(); return {orm, spec}; }, 'f0', true);
      if (glow > 0) {
        mat.emissiveTexture = {index: await this._texture(`${key}|emit`, async () => (await bake()).emit, 'png')};
        mat.emissiveFactor = [0, 1, 2].map(() => Math.min(1, glow));  // (the texture holds the glow / its brightest)
        if (glow > 1) this.extend(mat, 'KHR_materials_emissive_strength', {emissiveStrength: glow});
      }
    } else if (base) {
      mat.pbrMetallicRoughness.baseColorTexture = {index: await this.image(base, 'rgba')};
    } else {
      mat.pbrMetallicRoughness.baseColorFactor = lin(this.colors.cloth);  // the colour is in the material's colour table
      mat.pbrMetallicRoughness.roughnessFactor = 0.75;
    }
    return mat;
  }

  /** Adds a glTF material extension (and lists it as used). */
  extend(mat, name, value) {
    (mat.extensions ??= {})[name] = value;
    this.ext.add(name);
  }

  /** The character's body skin, for a material named `/mt_cRRRRbNNNN{end}`: gear names the skin of the race its model is
   *  for (mostly Hyur), and the game uses the character's own (Au Ra scales, a Viera's), else the nearest race's that has
   *  one; a Roegadyn woman's is a Highlander woman's. `this.line`: the race and those it descends from; `this.body`: its own skin's number (the Xaela's is 101);
   *  `this.fur`: its version (a Hrothgar's fur pattern). */
  async bodySkin(end) {
    for (const r of (this.race === '1001' ? [1001, 401, ...this.line] : this.line).map(pad4)) for (const b of r === this.race ? [...new Set([this.body, 1])] : [1]) for (const v of r === this.race ? [...new Set([this.fur, 1])] : [1]) {
      const path = `chara/human/c${r}/obj/body/b${pad4(b)}/material/v${pad4(v)}/mt_c${r}b${pad4(b)}${end}`;
      if (await this.repo.exists(path)) return path;
    }
    return null;
  }

  /** characterstockings.shpk's mix of cloth and skin: cloth x a + skin x (1 - a)^2 (it darkens the skin twice), a the normal
   *  map's blue x the alpha of the row's knit (tile_orb_array.tex: layer half 25 x 64, strength half 26), denser edge-on. The
   *  knit is finer than a pixel here, so its shares are averaged: (blue 0-255, the row) -> [cloth, skin]. */
  async tightsMix(m, rows) {
    const off = m.constants.get(C_ALPHA_OFFSET)?.[0] ?? 0, p = m.constants.get(C_ALPHA_APERTURE)?.[0] ?? 2, memo = new Map(), layerOf = row => Math.trunc((row[25] ?? 0) * 64);
    const edges = Array.from({length: 8}, (_, i) => off * (1 - Math.sqrt((i + 0.5) / 8)) ** p), knit = new Map();
    for (const l of new Set(rows.map(layerOf))) { const d = await tileLayer(this.repo, l).catch(e => { unread(e); return null; }); knit.set(l, Float32Array.from({length: 256}, (_, i) => d ? d[(i * 37 % 4096) * 4 + 3] / 255 : 1)); }
    return (blue, row) => {
      const l = layerOf(row), k = Math.min(1, Math.max(0, row[26] ?? 0)), key = `${blue}|${l}|${k.toFixed(2)}`;
      let v = memo.get(key);
      if (!v) {
        let cloth = 0, skin = 0;
        for (const t of knit.get(l)) for (const e of edges) { const x = blue / 255 * (1 + k * (t - 1)), a = Math.min(1, x + e * Math.min(1, x * 10 / 3)); cloth += a; skin += (1 - a) ** 2; }
        memo.set(key, v = [cloth / 2048, skin / 2048]);
      }
      return v;
    };
  }

  /** How a gear material of a model is seen through: null (solid, or only cut out), 'blend', 'part' (solid parts too) or 'tights'.
   *  Measured on its meshes, the parts that `show`, by area: the alpha at four points of each triangle. */
  async seeThrough(path, data, info, lod, mat, show) {
    let m; try { m = parseMtrl(await this.repo.read(path)); } catch (e) { unread(e); return null; }
    if (m.shader === GLASS) return 'blend';
    if (m.shader === TIGHTS) return 'tights';
    if (!GEAR_SHADER.test(m.shader) || !(m.flags & F_SEE_THROUGH)) return null;
    const norm = m.textures.find(t => t && /_(n|norm)\.tex$/.test(t)); if (!norm) return null;
    const fade = 1 - (m.constants.get(C_VERTEX_ALPHA_OFF)?.[0] ?? 0);
    const {width: w, height: h, data: px} = resize(decodeTex(await this.repo.read(norm), 1024), 256, 256), alpha = sheerAlpha(m), al = Float32Array.from({length: w * h}, (_, i) => alpha(px[i * 4 + 2]));
    let all = 0, solid = 0, part = 0;
    for (const i of lodMeshes(info)) {
      const me = info.meshes[i]; if (me.mat !== mat) continue;
      const {pos, uv, col, idx: every} = meshArrays(data, me, lod), idx = partsShown(me, every, show); if (!uv) continue;
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const v = [idx[t], idx[t + 1], idx[t + 2]], e = k => [0, 1, 2].map(c => pos[v[k] * 3 + c] - pos[v[0] * 3 + c]), [a, b] = [e(1), e(2)];
        const area = Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
        for (const q of [[1 / 3, 1 / 3, 1 / 3], [2 / 3, 1 / 6, 1 / 6], [1 / 6, 2 / 3, 1 / 6], [1 / 6, 1 / 6, 2 / 3]]) {
          const at = (arr, n, c) => q.reduce((s, x, k) => s + x * arr[v[k] * n + c], 0), wrap = (x, n) => Math.min(n - 1, Math.floor((x - Math.floor(x)) * n));
          const x = al[wrap(at(uv, 2, 1), h) * w + wrap(at(uv, 2, 0), w)] * (col ? Math.min(1, (1 - fade * (1 - at(col, 4, 3))) / solidAt(m)) : 1);
          all += area; if (x >= 0.97) solid += area; else if (x > 0.03 || !(m.alpha > 0)) part += area;
        }
      }
    }
    return part < 0.03 * all ? null : solid < 0.02 * all ? 'blend' : 'part';
  }

  /** A few variants have their material for one sex only: the other's then, or the set's first variant's. */
  async gearMaterial(path) {
    if (!path?.startsWith('chara/equipment/') || await this.repo.exists(path)) return path;
    for (const v of [path, path.replace(/\/v\d{4}\//, '/v0001/')]) for (const c of [null, '0101', '0201']) {
      const p = c ? v.replace(/mt_c\d{4}e/, `mt_c${c}e`) : v;
      if (await this.repo.exists(p)) return p;
    }
    return path;
  }

  /** A skinned mesh node for a .mdl; `skin` is the glTF skin index, `joint(name)` its joint index for a bone name.
   *  Gear: `variant` (material folder), `imcMask` (its optional parts), `decal` (its emblem) and `dyes` ([first, second] stain ids).
   *  `off`, `shapes`: what the rest of the gear hides or presses flat, `hat`: it's on the head (gear.js wornParts). */
  async skinnedMesh(path, skin, joint, deform = null, {variant = 1, imcMask = 0x3FF, decal = 0, dyes = [], off = [], shapes = [], hat} = {}) {
    const data = await this.repo.read(path), info = parseMdl(data), lod = info.lods[0], show = s => shown(s.attributes, this.features, imcMask, off);
    const seen = sheerSeen.get(this.repo) ?? sheerSeen.set(this.repo, new Map()).get(this.repo);
    const firm = new Map(), matIndex = [], leftEye = new Map();  // leftEye: an iris material's index -> the left eye's, in its own colour
    for (const name of info.materials) {
      const skinName = /^\/mt_c\d{4}b\d{4}(_.+)$/.exec(name), clanName = this.clan === 2 ? name.replace(/^(\/mt_c\d{4}[ft])00/, '$101') : name;
      const mp = skinName && this.line ? await this.bodySkin(skinName[1]) ?? materialPath(name, variant)
        : clanName !== name && await this.repo.exists(materialPath(clanName)) ? materialPath(clanName) : await this.gearMaterial(materialPath(name, variant, this.fur));
      if (!mp) this.warnings.push(`material ${name}: unknown path`);
      const kind = `${mp}|${path}|${matIndex.length}|${imcMask}|${off}|${this.features}`;
      if (mp && !seen.has(kind)) seen.set(kind, await this.seeThrough(mp, data, info, lod, matIndex.length, show));
      const sheer = seen.get(kind) ?? null;
      this.mats.push(await this.material(mp ?? name, name.includes('b0001') ? [] : dyes, false, sheer, decal));
      matIndex.push(this.mats.length - 1);
      // Partly solid: the solid parts drawn as any other cloth first (they hide what's behind and cast shadows).
      if (sheer === 'part') {
        const thin = this.mats.at(-1), {sheer: _, ...extras} = thin.extras;
        thin.extras.sheer = 'part';
        firm.set(this.mats.length - 1, this.mats.push({...thin, alphaMode: 'MASK', alphaCutoff: 0.97, extras}) - 1);
      }
      if (sheer === 'tights') {  // the character's own skin under them
        const skinPath = this.line && await this.bodySkin('_a.mtrl');
        if (skinPath) firm.set(this.mats.length - 1, this.mats.push(await this.material(skinPath)) - 1);
      }
      if (this.colors.eyeLeft && this.mats.at(-1).extras?.shader === 'iris.shpk') {
        leftEye.set(this.mats.length - 1, this.mats.length);
        this.mats.push(await this.material(mp, [], true));
      }
    }
    const prims = [];
    for (const i of lodMeshes(info)) {
      const m = info.meshes[i];
      const arrays = meshArrays(data, m, lod), {pos, nrm, uv, bin} = arrays;
      let idx = arrays.idx;
      // The shape keys switched on (the face's chosen eye shape, nose, mouth…): their indices point at other vertices.
      for (const shape of info.shapes ?? []) {
        if (!this.shapes.includes(shape.name) && !shapes.includes(shape.name)) continue;
        for (const sm of shape.meshes) if (sm.indexOffset === m.start) {
          if (idx === arrays.idx) idx = idx.slice();
          for (const [at, vtx] of sm.values) idx[at] = vtx;
        }
      }
      idx = partsShown(m, idx, show);
      const sk = meshSkin(data, m, lod);
      if (!pos || !idx.length || !sk) continue;
      // Up to 4 influences per vertex (what three.js draws): the strongest, renormalised.
      const table = info.boneTables[m.boneTable] ?? [], n = sk.n;
      const J = new Uint16Array(m.vc * 4), W = new Uint8Array(m.vc * 4);
      for (let v = 0; v < m.vc; v++) {
        const inf = [];
        for (let k = 0; k < n; k++) {
          const w = sk.weights[v * n + k];
          if (w) inf.push([joint(info.bones[table[sk.joints[v * n + k]]]), w]);
        }
        if (deform) deformVertex(deform, inf, pos, nrm, v, bin);
        inf.sort((a, b) => b[1] - a[1]); inf.length = Math.min(inf.length, 4);
        const total = inf.reduce((s, x) => s + x[1], 0) || 1;
        let left = 255;
        inf.forEach(([j, w], k) => {
          const q = k === inf.length - 1 ? left : Math.round(w * 255 / total);
          J[v * 4 + k] = j; W[v * 4 + k] = q; left -= q;
        });
      }
      if (/_(fac|hir|zer|met)\.mdl$/.test(path) || hat !== undefined) for (let v = 0; v < m.vc; v++) {
        const [x, y, z] = pos.subarray(v * 3, v * 3 + 3);
        let top = 0;
        for (let k = v * 4; k < v * 4 + 4; k++) { const s = this.sized.get(J[k]); top += W[k] / 255 * (s ? s[1] * x + s[5] * y + s[9] * z + s[13] : y); }
        this.headTop = Math.max(this.headTop, top);
      }
      const attributes = {POSITION: this._add(pos, 5126, 'VEC3', 34962, true), JOINTS_0: this._add(J, 5123, 'VEC4', 34962),
                          WEIGHTS_0: this._add(W, 5121, 'VEC4', 34962)};
      this.accs[attributes.WEIGHTS_0].normalized = true;
      if (nrm) attributes.NORMAL = this._add(nrm, 5126, 'VEC3', 34962);
      if (uv) attributes.TEXCOORD_0 = this._add(uv, 5126, 'VEC2', 34962);
      if (nrm && bin) attributes.TANGENT = this._add(tangents(nrm, bin, m.vc), 5126, 'VEC4', 34962);
      if (arrays.uv1 && this.mats[matIndex[m.mat]]?.extras?.decal) attributes.TEXCOORD_1 = this._add(arrays.uv1.map(x => Number.isFinite(x) ? x : -1), 5126, 'VEC2', 34962);  // the face paint's, an emblem's (with NaNs where there's none)
      if (arrays.col && VERTEX_COLOUR.has(this.mats[matIndex[m.mat]]?.extras?.shader)) {
        const rgb = new Float32Array(m.vc * 3);
        for (let v = 0; v < m.vc; v++) rgb.set(arrays.col.subarray(v * 4, v * 4 + 3), v * 3);
        attributes.COLOR_0 = this._add(rgb, 5126, 'VEC3', 34962);
      }
      const material = matIndex[m.mat], left = leftEye.get(material), under = firm.get(material), gear = this.mats[material];
      let fade = null;  // the vertex alpha, which fades gear or cuts it out too
      if (arrays.col && gear.fade > 0 && gear.alphaMode && GEAR_SHADER.test(gear.extras.shader) && arrays.col.some((x, i) => (i & 3) === 3 && x < 0.99)) {
        fade = new Float32Array(m.vc * 4).fill(1);
        for (let v = 0; v < m.vc; v++) fade[v * 4 + 3] = Math.min(1, (1 - gear.fade * (1 - arrays.col[v * 4 + 3])) / gear.full);
        attributes.COLOR_0 = this._add(fade, 5126, 'VEC4', 34962);
      }
      // Triangles it takes away altogether are left out: shadows and AO are drawn without it.
      const prim = (attributes, idx, material) => {
        const {alphaMode, alphaCutoff} = this.mats[material], least = alphaMode === 'MASK' ? alphaCutoff : alphaMode ? 1 / 255 : 0;
        if (fade && least) idx = idx.filter((_, i) => { const t = i - i % 3; return [0, 1, 2].some(k => fade[idx[t + k] * 4 + 3] >= least); });
        if (idx.length) prims.push({attributes, indices: this._add(idx, 5123, 'SCALAR', 34963), material});
      };
      if (under !== undefined) {
        const {COLOR_0, TANGENT, ...plain} = attributes, tights = gear.extras.shader === TIGHTS;
        if (!tights || arrays.uvSkin) prim(tights ? {...plain, TEXCOORD_0: this._add(arrays.uvSkin, 5126, 'VEC2', 34962)} : attributes, idx, under);
      }
      // Two eye colours: the vertex colour says which eye it is, red the left, green the right (as iris.shpk mixes them).
      const parts = left === undefined || !arrays.col ? [[idx, material]]
        : [true, false].map(l => [idx.filter((_, i) => arrays.col[idx[i - i % 3] * 4] > 0.5 === l), l ? left : material]);
      for (const [x, mat] of parts) prim(attributes, x, mat);
    }
    if (!prims.length) return null;
    this.meshes.push({name: path.slice(path.lastIndexOf('/') + 1), primitives: prims});
    this.nodes.push({name: this.meshes.at(-1).name, mesh: this.meshes.length - 1, skin});
    return this.nodes.length - 1;
  }
}

/** Glass (characterglass.shpk): what's behind x colour x (1 - a) + light x colour x a, a (in out's alpha) its milkiness.
 *  Blending can't tint what's behind: its alpha takes the darkest channel's share away, and the colour gives the other
 *  channels theirs back, as over something of GLASS_BACKDROP's brightness. Clear glass: alpha 0. */
function glassPixel(out, i, C) {
  const a = out[i + 3] / 255, T = C.map(c => (1 - a) * Math.min(1, c)), lo = Math.min(...T), al = 1 - lo;
  for (let c = 0; c < 3; c++) out[i + c] = toSrgb(al > 0.002 ? Math.min(1, (a * C[c] + (T[c] - lo) * GLASS_BACKDROP) / al) : 1);
  out[i + 3] = Math.round(255 * al);
}

/** A gear variant's .imc entry (chara/equipment/eNNNN/eNNNN.imc: u16 count, u16 part mask, then 5 slots × 6 bytes
 *  for the default and each variant: u8 material folder, u8 decal (the emblem), u16 attribute mask (10 bits) …). */
async function imcEntry(repo, e, slot, variant) {
  try {
    const d = await repo.read(`chara/equipment/${e}/${e}.imc`), v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const at = 4 + variant * 30 + SLOTS.indexOf(slot) * 6;
    if (at + 6 > d.length) return null;
    return {material: d[at] || 1, decal: d[at + 1], attributes: v.getUint16(at + 2, true) & 0x3FF};
  } catch { return null; }
}

/** Moves vertex `v` (and turns its normal) by the deformer matrices of its bones, blended by weight. */
function deformVertex(deform, inf, pos, nrm, v, bin) {
  const total = inf.reduce((s, x) => s + x[1], 0);
  if (!total) return;
  const p = [0, 0, 0], q = [0, 0, 0], x = pos.slice(v * 3, v * 3 + 3), nx = nrm?.slice(v * 3, v * 3 + 3);
  const bq = [0, 0, 0], bx = bin && [0, 1, 2].map(c => bin[v * 4 + c] * 2 - 1);
  for (const [j, w] of inf) {
    const m = deform[j] ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], f = w / total;
    for (let r = 0; r < 3; r++) {
      p[r] += f * (m[r * 4] * x[0] + m[r * 4 + 1] * x[1] + m[r * 4 + 2] * x[2] + m[r * 4 + 3]);
      if (nx) q[r] += f * (m[r * 4] * nx[0] + m[r * 4 + 1] * nx[1] + m[r * 4 + 2] * nx[2]);
      if (bx) bq[r] += f * (m[r * 4] * bx[0] + m[r * 4 + 1] * bx[1] + m[r * 4 + 2] * bx[2]);
    }
  }
  pos.set(p, v * 3);
  if (nx) { const l = Math.hypot(...q) || 1; nrm.set(q.map(c => c / l), v * 3); }
  if (bx) { const l = Math.hypot(...bq) || 1; bin.set(bq.map(c => (c / l + 1) / 2), v * 4); }
}

/** glTF tangents from the game's vertex data, as its vertex shaders build the frame: the stored bitangent B (×2 − 1,
 *  w its handedness h) and T = h × cross(B, N); the normal map's green goes along B. three.js takes its bitangent as
 *  cross(N, T) × w = h·w·B, and normalMap() flips the green, so w = −h. (Left to three.js, the frame was guessed from
 *  the UVs, which turned the face's relief inside out: its stored frame runs the other way.) */
function tangents(nrm, bin, n) {
  const out = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    const N = nrm.subarray(v * 3, v * 3 + 3), B = [0, 1, 2].map(c => bin[v * 4 + c] * 2 - 1), h = bin[v * 4 + 3] > 0.5 ? 1 : -1;
    let t = [h * (B[1] * N[2] - B[2] * N[1]), h * (B[2] * N[0] - B[0] * N[2]), h * (B[0] * N[1] - B[1] * N[0])], l = Math.hypot(...t);
    if (l < 1e-6) { t = Math.abs(N[0]) < 0.9 ? [0, -N[2], N[1]] : [N[2], 0, -N[0]]; l = Math.hypot(...t) || 1; }  // no bitangent: any frame
    out.set([t[0] / l, t[1] / l, t[2] / l, -h], v * 4);
  }
  return out;
}

/** Where a character material lives, from its name: `/mt_c0201h0195_hir_a.mtrl` is in
 *  chara/human/c0201/obj/hair/h0195/material/v0001/ (a hairstyle may use another race's materials), face and ear (zear)
 *  materials have no version folder, a Hrothgar's tail has one per fur pattern (`fur`), gear's are under chara/equipment,
 *  and a minion's beside its model, under chara/monster. */
function materialPath(name, variant = 1, fur = 1) {
  let m = /^\/mt_c(\d{4})([bfhtz])(\d{4})_/.exec(name);
  if (m) {
    const kind = {b: 'body', f: 'face', h: 'hair', t: 'tail', z: 'zear'}[m[2]];
    return `chara/human/c${m[1]}/obj/${kind}/${m[2]}${m[3]}/material${m[2] === 'f' || m[2] === 'z' ? '' : `/v${pad4(m[2] === 't' ? fur : 1)}`}${name}`;
  }
  m = /^\/mt_m(\d{4})b(\d{4})_/.exec(name);
  if (m) return `chara/monster/m${m[1]}/obj/body/b${m[2]}/material/v${pad4(variant)}${name}`;
  m = /^\/mt_c\d{4}e(\d{4})_/.exec(name);
  return m ? `chara/equipment/e${m[1]}/material/v${pad4(variant)}${name}` : null;
}

/** The first of `list` that `test` (async) accepts, or null. */
async function firstOf(list, test) {
  for (const x of list) if (await test(x)) return x;
  return null;
}

/** The .glb of a character: {race (e.g. 801), face (or faces: numbers to try), hair, tail, ears (a Viera's), clan (2:
 *  the race's second, whose faces and tails may have materials of their own, numbered 100 up), body (its skin's number), fur (a
 *  Hrothgar's pattern), colors, features (facial feature letters, 'a'–'g'), gear},
 *  or {customize: the game's 26 appearance bytes (appearance.js)}, which the other fields then override. */
export async function buildCharacter(repo, spec, {encodeImage, images} = {}) {
  let size = null;  // the height and the bust's, tail's … size the game gives these customize bytes
  if (spec.customize) {
    const {customize, ...over} = spec, from = specFromCustomize(customize);
    size = await bodySize(repo, customize);
    spec = {...from, ...over, colors: {...await paletteColors(repo, from.palette), ...over.colors}};
  }
  const race = spec.race ?? 801, r = pad4(race), tail = spec.tail ?? 1, line = await raceLine(repo, race);
  const human = (kind, letter, id) => `chara/human/c${r}/obj/${kind}/${letter}${pad4(id)}`;
  const faceModel = id => `${human('face', 'f', id)}/model/c${r}f${pad4(id)}_fac.mdl`, hairModel = id => `${human('hair', 'h', id)}/model/c${r}h${pad4(id)}_hir.mdl`;
  const faces = spec.face ? [spec.face] : spec.faces ?? [1];
  const face = await firstOf(faces, id => repo.exists(faceModel(id))) ?? faces[0], hair = spec.hair ?? 1;
  // The models of each slot: the race's own if the game has one, else the nearest's it descends from, reshaped. `gear`:
  // whose body it has.
  const wearer = (e, slot) => firstOf(line, c => repo.exists(`chara/equipment/${e}/model/c${pad4(c)}${e}_${slot}.mdl`));
  const gear = await wearer('e0000', 'top') ?? 101;
  const colors = {skin: [1, 1, 1], hair: [0.32, 0.2, 0.14], eyes: [0.45, 0.7, 0.35], cloth: [0.85, 0.85, 0.85], ...spec.colors};
  const b = new CharaBuilder(repo, {encodeImage, images}, colors, spec.features ?? ['a']);  // a: the brows
  Object.assign(b, {race: r, line, clan: spec.clan, body: spec.body ?? 1, fur: spec.fur ?? 1, muscle: size?.muscle});
  b.shapes = spec.shapes ?? [];
  b.facePaint = spec.facePaint ?? null;
  // Gear (spec.gear: [item id, first dye, second dye] per piece) replaces the smallclothes of its slot.
  const worn = await gearPieces(repo, spec.gear ?? [], b.warnings, async (piece, slot) => await wearer(`e${pad4(piece.set)}`, slot) !== null);
  const made = {};  // slot -> the race whose model is in it
  for (const slot of SLOTS) made[slot] = await wearer(`e${pad4(worn.get(slot)?.set ?? 0)}`, slot);
  const parts = await wornParts(repo, Object.fromEntries([...worn].map(([slot, piece]) => [slot, piece.set])), race, Object.fromEntries(SLOTS.map(slot => [slot, made[slot] === race])));
  const own = [['met', 'm'], ['top', 't']].filter(([slot]) => worn.has(slot) && made[slot] !== null && !parts[slot].hidden);
  const sk = await skeleton(repo, race, face, hair, own.map(([slot, letter]) => [slot, letter, worn.get(slot).set, made[slot]]));

  const roots = addBones(b, sk);
  // Bust size scales the breasts' bones, over whatever the animations do (their scale tracks are multiplied by it too).
  if (size?.bust) sk.names.forEach((n, i) => { if (/^j_mune_[lr]$/.test(n)) { b.nodes[i].scale = b.nodes[i].scale.map((s, k) => s * size.bust[k]); b.boneScale.set(i, size.bust); } });
  // Tail and ear size, as the game's code has it: the second bone of a tail or of a Viera's ear sits at `size` times its
  // distance from the first, and the mesh on the bones is scaled along them (a bone's x axis) only, so a short tail is as
  // thick as a long one; an Au Ra's tail is scaled every way. The distances between the bones after that stay. `flesh`:
  // what a bone does to the mesh on it, in the bone's own space (in its inverse bind matrix, so no bone below inherits it).
  const flesh = new Map(), auRa = race === 1301 || race === 1401, viera = race === 1701 || race === 1801;
  const stretch = (bones, second, by) => sk.names.forEach((n, i) => {
    if (bones.test(n)) flesh.set(i, by);
    if (second?.test(n)) { b.nodes[i].translation = b.nodes[i].translation.map(x => x * by[0]); b.boneMove.set(i, by[0]); }
  });
  if (size?.tail) stretch(/^n_sippo_[b-e]$/, /^n_sippo_b$/, auRa ? Array(3).fill(size.tail) : [size.tail, 1, 1]);
  if (size?.ears) stretch(viera ? /^j_zer[a-d]_[ab]_[lr]$/ : /^j_mimi_[lr]$/, viera ? /^j_zer[a-d]_b_[lr]$/ : null, [size.ears, 1, 1]);
  const jointOf = name => { const j = sk.names.indexOf(name); return j < 0 ? sk.names.indexOf('j_kao') : j; };

  // The body and gear of another race: the race deformer reshapes them to this one, after which everything binds to the
  // race's own rest pose. Without a deformer, a second skin binds them to the other race's rest pose instead (close,
  // but seams open at the neck).
  const deform = gear === race ? null : await raceDeformer(repo, gear, race, sk);
  const gsk = gear === race || deform ? sk : await skeleton(repo, gear, 0, 0);
  const sized = (i, m) => { const by = flesh.get(i); return by ? m.map((x, k) => (k & 3) < 3 ? x * by[k & 3] : x) : m; };
  // Where the sizes put the mesh on a bone, standing as modelled (for how high the ears reach).
  const rest = restWorld(sk.parents, sk.pose.map((p, i) => ({...p, t: b.nodes[i].translation})));
  for (const i of flesh.keys()) b.sized.set(i, mul(rest[i], sized(i, invert(sk.world[i]))));
  const ibm = worlds => {
    const out = new Float32Array(sk.names.length * 16);
    sk.names.forEach((n, i) => {
      const gi = worlds === sk.world ? i : gsk.names.indexOf(n);
      out.set(sized(i, invert(gi >= 0 ? worlds[gi] : sk.world[i])), i * 16);
    });
    return out;
  };
  const joints = sk.names.map((_, i) => i);
  const skinOwn = {joints, inverseBindMatrices: b._addMat(ibm(sk.world))}, skinGear = {joints, inverseBindMatrices: b._addMat(ibm(gsk.world))};
  b.skins = [skinOwn, skinGear];

  const meshNodes = [];
  const add = n => { if (n !== null) meshNodes.push(n); };
  const deformers = new Map([[gear, deform]]);
  const deformerOf = async (from, hat = 0) => {
    const key = hat ? `${from} ${hat}` : from;
    if (!deformers.has(key)) deformers.set(key, from === race ? null : await raceDeformer(repo, from, race, sk, hat));
    return deformers.get(key);
  };
  for (const slot of ['met', 'top', 'dwn', 'glv', 'sho']) {
    const piece = worn.get(slot);
    if (!piece && slot === 'met' || parts[slot].hidden) continue;
    const e = `e${pad4(piece?.set ?? 0)}`, from = made[slot];
    if (from === null) { b.warnings.push(`no model for ${e} ${slot}`); continue; }
    const df = await deformerOf(from, parts[slot].hat), imc = piece ? await imcEntry(repo, e, slot, piece.variant) : null;
    add(await b.skinnedMesh(`chara/equipment/${e}/model/c${pad4(from)}${e}_${slot}.mdl`,
      df || from === race ? 0 : 1, jointOf, df,
      {variant: imc?.material ?? 1, imcMask: imc?.attributes ?? 0x3FF, decal: imc?.decal ?? 0, dyes: piece?.dyes ?? [], ...parts[slot]}));
  }
  // The strips of skin over the seams between pieces made for different races (gear.js): at the neck the race's own, at the
  // waist, wrists and ankles the Hyur's, reshaped (a Hrothgar man: a Roegadyn man's).
  const man = Math.floor(race / 100) % 2, hyur = race === 901 || race === 1501 ? 901 : race === 1101 || race === 1201 ? race : man ? 101 : 201;
  const number = race === 1301 || race === 1401 ? 5 : race === 1601 ? 6 : 2;
  for (const [from, id, all] of [[race, 2, ['atr_cn_neck']], [hyur, number, ['atr_cn_waist', 'atr_cn_wrist', 'atr_cn_ankle']]]) {
    const path = `chara/human/c${pad4(from)}/obj/body/b${pad4(id)}/model/c${pad4(from)}b${pad4(id)}_top.mdl`;
    // (The game has none for a Hyur, a Roegadyn man or a Lalafell, whatever they wear.)
    if (race === hyur || !all.some(a => parts.strips.includes(a)) || !await repo.exists(path)) continue;
    const df = await deformerOf(from);
    add(await b.skinnedMesh(path, df || from === race ? 0 : 1, jointOf, df, {off: all.filter(a => !parts.strips.includes(a))}));
  }
  if (!parts.face.hidden) add(await b.skinnedMesh(faceModel(face), 0, jointOf, null, parts.face));
  if (!parts.hair.hidden) add(await b.skinnedMesh(hairModel(hair), 0, jointOf, null, parts.hair));
  const ears = spec.ears && `${human('zear', 'z', spec.ears)}/model/c${r}z${pad4(spec.ears)}_zer.mdl`;  // a Viera's
  if (ears && !parts.ears.hidden && await repo.exists(ears)) add(await b.skinnedMesh(ears, 0, jointOf));
  if (!parts.tail.hidden && await repo.exists(`${human('tail', 't', tail)}/model/c${r}t${pad4(tail)}_til.mdl`))
    add(await b.skinnedMesh(`${human('tail', 't', tail)}/model/c${r}t${pad4(tail)}_til.mdl`, 0, jointOf));

  // Animations: every track sampled per frame.
  b.animations = [];
  const paps = new Map();
  // A race without its own (strafes and turns) borrows them the way the game does: from the skeletons its .sklb names
  // as its fallbacks, nearest first (an Au Ra woman: the Miqo'te woman's, then the Hyur man's), retargeted to its own.
  // Lalafell women have none at all, and move as the men do (their .sklb names them too, but the Miqo'te woman's nearer).
  const fallbacks = [r, ...(race === 1201 ? ['1101'] : []), ...(await sklbParents(repo, r)).reverse().map(pad4), '0101'].filter((c, i, a) => a.indexOf(c) === i);
  const bases = new Map();
  for (const [clip, file, name] of ANIMS) {
    for (const c of fallbacks) {
      const path = `chara/human/c${c}/animation/a0001/bt_common/resident/${file}.pap`;
      if (!paps.has(path)) paps.set(path, await repo.read(path).then(readPap).catch(() => null));
      const pap = paps.get(path), info = pap?.anims.find(a => a.name === name);
      if (!info) continue;
      if (c !== r && !bases.has(c)) {
        const src = await skeleton(repo, +c, 0, 0), hips = k => k.world[k.names.indexOf('j_kosi')]?.[13];
        // (Bones by name: the animation's are numbered as in its own race's skeleton, and not every race has tail bones.)
        bases.set(c, {src: src.pose, dst: sk.pose, scale: hips(sk) && hips(src) ? hips(sk) / hips(src) : 1, node: src.names.map(n => sk.names.indexOf(n))});
      }
      const base = c !== r ? bases.get(c) : null;
      addClip(b, clip, splineAnimation(pap.container.bindings[info.index]), base ? bone => base.node[bone] ?? -1 : bone => bone, null, base);
      break;
    }
  }

  // The blink, from the face's animations (chara/human/cRRRR/animation/fNNNN/resident/face.pap, NNNN the face
  // skeleton). Face animations are additive (offsets on the rest pose) and index the face skeleton's own bones;
  // the bones the body owns (the head) are left alone. The neutral face, cfxf_base, adds nothing.
  const facePap = sk.faceSkeleton ? await repo.read(`chara/human/c${r}/animation/f${pad4(sk.faceSkeleton)}/resident/face.pap`).then(readPap).catch(() => null) : null;
  const blink = facePap?.anims.find(a => a.name === 'cfxb_blink1');
  if (blink) addClip(b, 'blink', splineAnimation(facePap.container.bindings[blink.index]),
    bone => { const n = sk.names.indexOf(sk.faceNames[bone]); return n >= sk.bodyBones ? n : -1; }, sk.pose);

  // How high the eyes and the top of the head (hair, ears and hat) are above the feet, standing (the idle's first frame):
  // where first person looks from, and the name floats.
  const tall = size?.height ?? 1, stand = restWorld(sk.parents, sk.pose.map((p, i) => b.standing?.get(i) ?? p));
  const at = name => { const i = sk.names.indexOf(name); return i < 0 ? null : stand[i][13]; }, head = sk.names.indexOf('j_kao');
  const top = b.headTop + (head < 0 ? 0 : stand[head][13] - sk.world[head][13]);
  const extras = {eye: (at('j_f_eye_l') ?? at('j_kao') ?? 1.5) * tall, top: (Number.isFinite(top) ? top : 1.6) * tall};
  // Height: the whole character scaled about its feet, as the game scales the draw object.
  b.nodes.push({name: `c${r}`, extras, children: [...roots, ...meshNodes], ...(size ? {scale: [tall, tall, tall]} : {})});
  return {glb: b.write(b.nodes.length - 1), warnings: b.warnings, bones: sk.names.length};
}

// The minions (Companion sheet: Gaelikitten row 139, Starbird 427; their Model is a ModelChara row: 988 and 3523, which
// give the model and its body). middle: how high the middle of the body hovers over the model's origin in its idle.
const MINIONS = {gaelikitten: {model: 8117, body: 1, middle: 0.28}, starbird: {model: 8386, body: 2, middle: 0.17}};
const MINION_ANIMS = [['idle', 'id0'], ['move', '02f_lp0'], ['act1', 'idact1'], ['act2', 'idact2']];  // clip, the animation name's end (cbnm_ or cbbm_ before it)

/** The .glb of a minion ({minion: a key of MINIONS}): its idle, its flight and what it does now and then while idle. Its
 *  origin is the middle of its body, and it faces +z, as the characters do. */
export async function buildMinion(repo, {minion}, {encodeImage, images} = {}) {
  const {model, body, middle} = MINIONS[minion] ?? {};
  if (!model) throw new Error(`no minion ${minion}`);
  const m = `m${pad4(model)}`, o = `b${pad4(body)}`, dir = `chara/monster/${m}`;
  const b = new CharaBuilder(repo, {encodeImage, images}, {cloth: [0.85, 0.85, 0.85]}, []);
  const sk = readSkeleton(await repo.read(`${dir}/skeleton/base/b0001/skl_${m}b0001.sklb`)), roots = addBones(b, sk);
  const bind = new Float32Array(sk.names.length * 16);
  restWorld(sk.parents, sk.pose).forEach((w, i) => bind.set(invert(w), i * 16));
  b.skins = [{joints: sk.names.map((_, i) => i), inverseBindMatrices: b._addMat(bind)}];
  const mesh = await b.skinnedMesh(`${dir}/obj/body/${o}/model/${m}${o}.mdl`, 0, name => Math.max(0, sk.names.indexOf(name)));
  b.animations = [];
  const pap = readPap(await repo.read(`${dir}/animation/a0001/bt_common/resident/monster.pap`));
  for (const [clip, end] of MINION_ANIMS) {
    const info = pap.anims.find(a => a.name.endsWith('_' + end));
    if (info) addClip(b, clip, splineAnimation(pap.container.bindings[info.index]), bone => bone);
  }
  b.nodes.push({name: m, children: [...roots, ...(mesh === null ? [] : [mesh])], translation: [0, -middle, 0]});
  b.nodes.push({name: minion, children: [b.nodes.length - 1]});
  return {glb: b.write(b.nodes.length - 1), warnings: b.warnings, bones: sk.names.length};
}

/** An animation clip from a Havok animation, every track sampled per frame; `node(bone)` maps the animation's bone
 *  index to a node (-1: skip the track). With `rest` (poses by node), the animation is additive: translation added,
 *  rotation applied after the rest rotation, scale multiplied. */
function addClip(b, clip, an, node, rest = null, retarget = null) {
  {
    const frames = an.frames, times = new Float32Array(frames);
    for (let f = 0; f < frames; f++) times[f] = an.duration * f / (frames - 1);
    const samples = Array.from(times, t => an.sample(t));
    const input = b._add(times, 5126, 'SCALAR');
    b.accs[input].min = [0]; b.accs[input].max = [an.duration];
    const channels = [], samplers = [];
    if (clip === 'idle') b.standing = new Map();  // its first frame's pose, by node
    an.bones.forEach((bone, k) => {
      const target = node(bone);
      if (target < 0) return;
      if (clip === 'idle') { const p = k2 => retarget ? retargetPose(retarget, bone, target, samples[0][k], k2) : samples[0][k][k2]; b.standing.set(target, {t: p('t'), r: p('r'), s: p('s')}); }
      for (const [path, key, size] of [['translation', 't', 3], ['rotation', 'r', 4], ['scale', 's', 3]]) {
        const out = new Float32Array(frames * size);
        samples.forEach((pose, f) => out.set(rest ? addPose(rest[target], pose[k], key)
          : retarget ? retargetPose(retarget, bone, target, pose[k], key) : pose[k][key].slice(0, size), f * size));
        const bust = key === 's' && b.boneScale?.get(target), move = key === 't' && b.boneMove?.get(target);  // sizes, kept under the animation
        if (bust) for (let i = 0; i < out.length; i++) out[i] *= bust[i % 3];
        if (move) for (let i = 0; i < out.length; i++) out[i] *= move;
        samplers.push({input, output: b._add(out, 5126, size === 4 ? 'VEC4' : 'VEC3'), interpolation: 'LINEAR'});
        channels.push({sampler: samplers.length - 1, target: {node: target, path}});
      }
    });
    if (channels.length) b.animations.push({name: clip, channels, samplers});
  }
}

/** The skeletons a race's animations fall back to, from its .sklb header (version 0031: u32 at 20 its own id, then up
 *  to four fallback ids, -1 for none; e.g. Au Ra woman 1401: 101, 801). */
async function sklbParents(repo, r) {
  try {
    const d = await repo.read(`chara/human/c${r}/skeleton/base/b0001/skl_c${r}b0001.sklb`), v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    if (utf8.decode(d.subarray(4, 8)) !== '0031') return [];
    const out = [];
    for (let o = 24; o < 40; o += 4) { const id = v.getInt32(o, true); if (id > 0) out.push(id); }
    return out;
  } catch { return []; }
}

/** Another race's animation on this one, as the game borrows them: each bone's turn from its rest pose applied to this
 *  skeleton's rest pose, its move from rest scaled to this one's size (the hips' sway and bob), its size as this one's.
 *  Taken as they are, a Hyur man's bone lengths stretched smaller races. */
function retargetPose({src, dst, scale}, bone, target, p, key) {
  const a = src[bone], b = dst[target];
  if (!a || !b) return p[key].slice(0, key === 'r' ? 4 : 3);
  if (key === 's') return b.s.slice(0, 3);
  if (key === 't') return [0, 1, 2].map(i => b.t[i] + (p.t[i] - a.t[i]) * scale);
  const [x, y, z, w] = a.r;
  return mulQ(mulQ(p.r, [-x, -y, -z, w]), b.r);  // (animated · source rest⁻¹) · own rest
}
const mulQ = ([ax, ay, az, aw], [bx, by, bz, bw]) =>
  [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];

function addPose(base, add, key) {
  if (key === 't') return [0, 1, 2].map(i => base.t[i] + add.t[i]);
  if (key === 's') return [0, 1, 2].map(i => base.s[i] * add.s[i]);
  const [ax, ay, az, aw] = base.r, [bx, by, bz, bw] = add.r;  // base · add
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
          aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

// glTF additions the furniture builder doesn't need: matrices, skins and animations.
GlbBuilder.prototype._addMat = function (arr) {
  const off = this._append(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
  this.views.push({buffer: 0, byteOffset: off, byteLength: arr.byteLength});
  this.accs.push({bufferView: this.views.length - 1, componentType: 5126, count: arr.length / 16, type: 'MAT4'});
  return this.accs.length - 1;
};
