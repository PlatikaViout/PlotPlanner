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
// 17 nose, 18 jaw, 19 mouth (bit 7: lip colour on), 20 lip colour, 21 race feature size (tail, ears, muscle),
// 22 race feature type (tail shape), 23 bust, 24 face paint, 25 face paint colour.

const MAGIC = 0x2013FF14;

/** The customize bytes of an FFXIV_CHARA_NN.dat (an array of 26 numbers), and its description. */
export function readCharaDat(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 42 || v.getUint32(0, true) !== MAGIC) throw new Error('not a character appearance file (FFXIV_CHARA_NN.dat)');
  const customize = Array.from(bytes.subarray(16, 42));
  const text = bytes.subarray(48), end = text.indexOf(0);
  return {customize, description: new TextDecoder().decode(text.subarray(0, end < 0 ? text.length : end))};
}

// Race code (as in chara/human/cRRRR) of the male of each race; the female's is the next one. Hyur Highlanders
// (tribe 2) have their own.
const MALE = {1: 1, 2: 5, 3: 11, 4: 7, 5: 9, 6: 13, 7: 15, 8: 17};

/** What chara.js builds for customize bytes `c`: {race, face, hair, tail, features, palette}. */
export function specFromCustomize(c) {
  const [race, female, , , tribe, face, hair] = c;
  const male = race === 1 && tribe === 2 ? 3 : MALE[race];
  if (!male) throw new Error(`unknown race ${race}`);
  const features = [...'abcdefg'].filter((_, i) => c[12] >> i & 1);
  return {
    race: (male + (female ? 1 : 0)) * 100 + 1,
    // The second tribe of a race has its own faces, numbered from 101 (Hyur Highlanders are a race of their own).
    face: face + (tribe % 2 === 0 && race !== 1 ? 100 : 0),
    hair, tail: c[22] || 1, features,
    palette: {tribe, female: !!female, skin: c[8], hair: c[10], highlights: c[7] & 0x80 ? c[11] : null, eyes: c[9],
              lips: c[19] & 0x80 ? c[20] : null},
  };
}

/** Colours (sRGB, 0–1) for a spec's palette indices, from chara/xls/charamake/human.cmp: 256-colour blocks of RGBA;
 *  blocks 0–17 are shared (0 eyes, 1 highlights, 2 dark lips, 4 light lips, …), then 5 per tribe and gender (from block 18, tribe 1 male
 *  first): hair, …, skin (the fourth). */
export async function paletteColors(repo, p) {
  const d = await repo.read('chara/xls/charamake/human.cmp');
  // Skin, eyes and lip colours are lighter than their bytes read as sRGB (pale skin came out tan), but not by
  // the whole sRGB curve (chalky): Hair's, read that way, came out far too light (dark grey as silver): kept as they are.
  const srgb = c => c ** (1 / 1.6);  // part way: the full sRGB curve made skin chalky
  const at = (block, i, raw = false) => { const o = (block * 256 + i) * 4, v = [d[o] / 255, d[o + 1] / 255, d[o + 2] / 255]; return raw ? v : v.map(srgb); };
  const group = 18 + 5 * ((p.tribe - 1) * 2 + (p.female ? 1 : 0));
  // Lip colours: dark ones (0–95) in block 2, light ones (128–223) in block 4; their alpha is how strongly they show.
  const lips = p.lips === null || p.lips === undefined ? null
    : [...at(p.lips < 128 ? 2 : 4, p.lips & 127), d[((p.lips < 128 ? 2 : 4) * 256 + (p.lips & 127)) * 4 + 3] / 255];
  return {skin: at(group + 3, p.skin), hair: at(group, p.hair, true), eyes: at(0, p.eyes),
          highlights: p.highlights === null ? null : at(1, p.highlights, true), lips, skinPalette: true};
}
