// Character appearance: the game's 26 "customize" bytes, as saved by the character creator in
// Documents/My Games/FINAL FANTASY XIV - A Realm Reborn/FFXIV_CHARA_NN.dat, turned into what chara.js builds.
//
// FFXIV_CHARA_NN.dat: u32 magic 0x2013FF14, u32 version, u32 checksum, u32 0, then the 26 customize bytes, then
// voice, a timestamp and the description text.
//
// Customize bytes: 0 race (1 Hyur, 2 Elezen, 3 Lalafell, 4 Miqo'te, 5 Roegadyn, 6 Au Ra, 7 Hrothgar, 8 Viera),
// 1 gender (0 male, 1 female), 2 body type, 3 height, 4 tribe (1–16, two per race), 5 face, 6 hairstyle,
// 7 highlights (bit 7 on), 8 skin colour, 9 right eye colour, 10 hair colour, 11 highlight colour, 12 facial features
// (bits 0–6: features 1–7, bit 7: legacy tattoo), 13 feature colour, 14 eyebrows, 15 left eye colour, 16 eye shape,
// 17 nose, 18 jaw, 19 mouth (bit 7: lip colour on), 20 lip colour (Hrothgar: the fur's pattern, 1–5), 21 race feature
// size (tail, ears, muscle), 22 race feature type (tail or ear shape), 23 bust, 24 face paint, 25 face paint colour.

const MAGIC = 0x2013FF14;

/** The clans by tribe number (customize byte 4), as the game names them. */
export const CLANS = [null, 'Midlander', 'Highlander', 'Wildwood', 'Duskwight', 'Plainsfolk', 'Dunesfolk', 'Seeker of the Sun',
  'Keeper of the Moon', 'Sea Wolf', 'Hellsguard', 'Raen', 'Xaela', 'Helions', 'The Lost', 'Rava', 'Veena'];

/** `c` is an array of customize bytes of a character there can be: 26 bytes, a known race and gender, a clan of that race. */
export function isCustomize(c) {
  return Array.isArray(c) && c.length === 26 && c.every(b => Number.isInteger(b) && b >= 0 && b < 256)
    && c[0] in MALE && c[1] < 2 && Math.ceil(c[4] / 2) === c[0];
}

/** The customize bytes of an FFXIV_CHARA_NN.dat (an array of 26 numbers), and its description (the player's own note). */
export function readCharaDat(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 42 || v.getUint32(0, true) !== MAGIC) throw new Error('not a character appearance file (FFXIV_CHARA_NN.dat)');
  const customize = Array.from(bytes.subarray(16, 42));
  if (!isCustomize(customize)) throw new Error('not a character this version knows');
  const text = bytes.subarray(48), end = text.indexOf(0);
  return {customize, description: new TextDecoder().decode(text.subarray(0, end < 0 ? text.length : end))};
}

// Race code (as in chara/human/cRRRR) of the male of each race; the female's is the next one. Hyur Highlanders
// (tribe 2) have their own.
const MALE = {1: 1, 2: 5, 3: 11, 4: 7, 5: 9, 6: 13, 7: 15, 8: 17};
/** The race code of customize bytes: 801 for a Miqo'te woman (NaN for a race there isn't). */
export const raceCode = ([race, female, , , tribe]) => ((race === 1 && tribe === 2 ? 3 : MALE[race]) + (female ? 1 : 0)) * 100 + 1;

/** The face's shape keys for customize bytes `c`: a choice of 1, 2, 3… is the key ending a, b, c…, 0 none: eyebrows
 *  (shp_brw_), eye shape (shp_eye_, bit 7: small iris, shp_irs_a), nose (shp_nse_), jaw (shp_chk_), mouth (shp_mth_).
 *  Read off the game (LightDump, an Au Ra with eye shape 3 + small iris and jaw 1: shp_eye_c, shp_irs_a, shp_chk_a).
 *  Elezen and Lalafell ears are part of the face: ear shape 1 is the face as it is, 2–4 the keys shp_etc_a to _c. */
export function faceShapes(c) {
  const key = (part, v) => v > 0 ? [`shp_${part}_${String.fromCharCode(96 + v)}`] : [];
  return [...key('brw', c[14]), ...key('eye', c[16] & 0x7F), ...(c[16] & 0x80 ? ['shp_irs_a'] : []), ...key('nse', c[17]),
          ...key('chk', c[18]), ...key('mth', c[19] & 0x7F), ...(c[0] === 2 || c[0] === 3 ? key('etc', c[22] - 1) : [])];
}

/** The face models customize bytes `c` may mean, the first the game has being the one. A race's second tribe has its own
 *  faces, numbered from 101 (Hyur Highlanders have only those), except the Au Ra's, Hrothgar and Viera, who share their
 *  models and have only materials of their own there (chara.js, `clan`). Hrothgar faces run from 1 to 8: the Helions' men
 *  1–4, the Lost's 5–8, the women 5–8. */
function faceNumbers([race, female, , , tribe, face]) {
  face ||= 1;
  if (race === 7) return [...(female || tribe === 14) && face < 5 ? [face + 4] : [], face];
  return [...tribe % 2 === 0 ? [face + 100] : [], face];
}

/** What chara.js builds for customize bytes `c`: {race, faces, hair, tail or ears, clan, body, fur, features,
 *  shapes, palette}. */
export function specFromCustomize(c) {
  const [race, female, , , tribe, , hair] = c, code = raceCode(c);
  if (!code) throw new Error(`unknown race ${race}`);
  const features = [...'abcdefg'].filter((_, i) => c[12] >> i & 1);
  return {
    race: code,
    faces: faceNumbers(c), hair, features, shapes: faceShapes(c),
    ...(race === 4 || race === 6 || race === 7 ? {tail: c[22] || 1} : race === 8 ? {ears: c[22] || 1} : {}),
    clan: tribe % 2 === 0 ? 2 : 1,
    ...(tribe === 12 ? {body: 101} : {}),         // the Xaela's dark scales: a body skin of their own (the Raen's is 1)
    ...(race === 7 ? {fur: c[20] || 1} : {}),     // its pattern: a material version of the body's skin and the tail
    // Face paint: its number (chara/common/texture/decal_face/_decal_{n}.tex), the top bit mirroring it.
    facePaint: c[24] & 0x7F ? {id: c[24] & 0x7F, flip: !!(c[24] & 0x80)} : null,
    palette: {tribe, female: !!female, skin: c[8], hair: c[10], highlights: c[7] & 0x80 ? c[11] : null, eyes: c[9], eyeLeft: c[15],
              lips: c[19] & 0x80 && race !== 7 ? c[20] : null, facePaint: c[24] & 0x7F ? c[25] : null, feature: c[13]},
  };
}

/** Size for customize bytes `c` (3 height, 21 race feature, 23 bust, 0–100), from the game's racial scaling table:
 *  human.cmp after the colour blocks (18 shared + 5 per tribe and gender), 10 rows per race (its two tribes first), each
 *  14 floats: a man's height at 0 and 100, his race feature's, a woman's height and feature, then bust x y z at 0 and at
 *  100. E.g. Au Ra women 0.93–1.01, men 1.16–1.24; Viera women 1.111–1.189. Checked against the game: an Au Ra woman at
 *  height 0 and a Miqo'te at 0 stood as tall as in screenshots of them (LightDump + rig.py match).
 *  {height: the whole body's scale, bust: the breast bones' scale [x, y, z] (women; null for men), and the race feature's
 *  size: muscle (Hyur, Roegadyn: the body's relief, 0.4–2.5), tail (Miqo'te, Au Ra, Hrothgar) or ears (Elezen, Lalafell,
 *  Viera), both as chara.js applies them}, or null. */
export async function bodySize(repo, c) {
  const d = await repo.read('chara/xls/charamake/human.cmp');
  const [race, female, , height, tribe] = c, bust = c[23];
  const at = (18 + 5 * 32) * 1024 + ((race - 1) * 10 + (tribe - 1) % 2) * 56;
  if (!race || !tribe || at + 56 > d.length) return null;
  const v = new DataView(d.buffer, d.byteOffset + at, 56), f = i => v.getFloat32(i * 4, true);
  const lerp = (a, b, t) => a + (b - a) * Math.min(1, Math.max(0, t / 100));
  const h = female ? lerp(f(4), f(5), height) : lerp(f(0), f(1), height);
  if (!(h > 0.5 && h < 1.5)) return null;  // not the table this reads: the layout moved
  const size = female ? lerp(f(6), f(7), c[21]) : lerp(f(2), f(3), c[21]);
  return {height: h, [{1: 'muscle', 5: 'muscle', 4: 'tail', 6: 'tail', 7: 'tail'}[race] ?? 'ears']: size,
          bust: female ? [0, 1, 2].map(i => lerp(f(8 + i), f(11 + i), bust)) : null};
}

/** Colours (0–1, as stored) for a spec's palette indices, from chara/xls/charamake/human.cmp: 256-colour blocks of
 *  RGBA. Shared blocks: 0 eyes, 1 highlights, 2 lips (index: the whole byte; alpha: how strongly they show), 3 feature
 *  colours (customize byte 13; checked: the game's g_CustomizeParameter[6] holds it squared; the eyes too, [4] and
 *  [5]: 3 → 0.702, held as 0.493), 4 face paint (as the lips); then 5 per tribe and gender (from block 18, tribe 1 male first): skin (index: the byte), hair (pairs:
 *  colour, then its sheen; index: twice the byte), …. Checked against the game's own values (LightDump: the
 *  CustomizeParameter buffer holds each colour squared, e.g. skin 244 → 0.916). */
export async function paletteColors(repo, p) {
  const d = await repo.read('chara/xls/charamake/human.cmp');
  const raw = (block, i) => { const o = (block * 256 + i) * 4; return [d[o] / 255, d[o + 1] / 255, d[o + 2] / 255]; };
  const group = 18 + 5 * ((p.tribe - 1) * 2 + (p.female ? 1 : 0));
  const withAlpha = (block, i) => i === null || i === undefined ? null : [...raw(block, i), d[(block * 256 + i) * 4 + 3] / 255];
  return {skin: raw(group, p.skin), hair: raw(group + 1, p.hair * 2), eyes: raw(0, p.eyes),
          eyeLeft: (p.eyeLeft ?? p.eyes) === p.eyes ? null : raw(0, p.eyeLeft),  // (only where it isn't the right one's)
          highlights: p.highlights === null ? null : raw(1, p.highlights), lips: withAlpha(2, p.lips),
          facePaint: withAlpha(4, p.facePaint), feature: p.feature === undefined ? null : raw(3, p.feature), skinPalette: true};
}
