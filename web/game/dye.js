// Gear colours: a material's colour table (rows of colours chosen per pixel by the id texture) and dyes (staining
// templates: per template, colour palettes indexed by dye).
//
// Colour table (in the material's data set): 32 rows × 32 half floats (Dawntrail; older materials 16 rows × 16),
// diffuse colour (linear) in halves 0–2. Then the dye table: per row a u32 (Dawntrail: bits 0–15 which properties
// take the dye, bit 0 = diffuse; bits 16–26 template; bits 27–28 dye channel, 0 = first dye) or a u16 (older:
// bits 0–4 properties, bits 5–15 template).
//
// The id texture picks rows: red / 17 is the row pair p; green blends from row 2p + 1 (0) to row 2p (255).
//
// Staining templates, chara/base_material/: the game takes stainingtemplate.stm for materials of characterlegacy.shpk
// (templates 100-612) and stainingtemplate_gud.stm for the rest (1100-1612), by the id as the dye table has it
// (ffxiv_dx11.exe 0x42BD20). u16 magic 'MS', u16 version, u16 count, u16 ?, count x u32 template id, count x u32 offset
// (in u16s, from the end of these tables). A template: a u16 end per property (5 or 12; in u16s, from after the ends),
// then per property either nothing, one value, or a palette followed by 254 index bytes (byte s for dye s: a 1-based
// palette index, 0 = all zero). The first three properties are colours (3 halves), the rest one half.

const half = h => {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
  return e === 0 ? s * f * 2 ** -24 : e === 31 ? 0 : s * (1 + f / 1024) * 2 ** (e - 15);
};

/** A material's colour table: {full: its rows, every value of each, dyes: [{template, channel, props: bits of the
 *  properties that take the dye} | null] a row, wide: 32 rows of 32 values}, or null if it has none. */
export function colorTable(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength), u16 = o => v.getUint16(o, true);
  const dss = u16(6), sts = u16(8), ntex = d[12], nuv = d[13], ncs = d[14], adsz = d[15];
  const at = 16 + ntex * 4 + (nuv + ncs) * 4 + sts + adsz;
  const wide = dss >= 2048, nrows = wide ? 32 : 16, rowBytes = wide ? 64 : 32;
  if (dss < nrows * rowBytes) return null;
  // Every value of each row (Dawntrail: 32 halves: 0-2 diffuse, 4-6 specular, 8-10 emissive, 16 roughness,
  // 18 metalness, 24 the effect; older tables 16).
  const full = Array.from({length: nrows}, (_, r) => Float32Array.from({length: rowBytes / 2}, (_, k) => half(u16(at + r * rowBytes + k * 2))));
  const dyeAt = at + nrows * rowBytes, dyes = new Array(nrows).fill(null);
  if (wide && dss >= 2048 + 128) {
    for (let r = 0; r < 32; r++) {
      const x = v.getUint32(dyeAt + r * 4, true), template = (x >>> 16) & 0x7FF;
      if (template) dyes[r] = {template, channel: (x >>> 27) & 3, props: x & 0xFFFF};
    }
  }  // (the older tables' dyes aren't read: no gear has one any more)
  return {full, dyes, wide};
}

// Each property's place in a row (ffxiv_dx11.exe 0x28BBA30 and 0x28BB9D0): colour, shine colour, glow, then the legacy
// shader's gloss and shine strength, or 11, metal, roughness, three of the sheen, 19, 27 and 21.
const OLD = {file: 'stainingtemplate.stm', to: [0, 4, 8, 3, 7]};
const NEW = {file: 'stainingtemplate_gud.stm', to: [0, 4, 8, 11, 18, 16, 12, 13, 14, 19, 27, 21]};

/** The colour table's rows (table.full) with the dyes `stains` (one a channel) on them: every property a row's dye
 *  table names takes the template's value. Rows without a dye are the same arrays. */
export async function dyedRows(repo, table, stains, shader) {
  if (!table.wide || !table.dyes.some(d => d && stains[d.channel])) return table.full;
  const {file, to} = shader === 'characterlegacy.shpk' ? OLD : NEW, stm = await stainingTemplates(repo, file);
  return table.full.map((row, r) => {
    const dye = table.dyes[r], stain = dye && stains[dye.channel], at = stain && stm.templates.get(dye.template);
    if (!at) return row;
    const out = Float32Array.from(row);
    to.forEach((k, p) => {
      if (!(dye.props >> p & 1)) return;
      const v = property(stm, at, to.length, p, stain);
      if (p !== 1 || v.some(x => x)) out.set(v, k);  // a shine colour of all zero leaves the row's own
    });
    return out;
  });
}

function property({view: v, bytes: d}, at, count, p, stain) {
  const width = p < 3 ? 3 : 1, size = width * 2, end = k => v.getUint16(at + k * 2, true) * 2;
  const from = p ? end(p - 1) : 0, len = end(p) - from, data = at + count * 2 + from;
  const read = o => Array.from({length: width}, (_, c) => half(v.getUint16(o + c * 2, true)));
  if (len === size) return read(data);
  const n = (len - 254) / size, i = n >= 1 ? d[data + n * size + stain] : 0;
  return i && i <= n ? read(data + (i - 1) * size) : new Array(width).fill(0);
}

const cache = new WeakMap();
function stainingTemplates(repo, file) {
  if (!cache.has(repo)) cache.set(repo, new Map());
  const files = cache.get(repo);
  if (!files.has(file)) files.set(file, repo.read(`chara/base_material/${file}`).then(bytes => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), n = view.getUint16(4, true), base = 8 + n * 8;
    const templates = new Map();
    for (let i = 0; i < n; i++) templates.set(view.getUint32(8 + i * 4, true), base + view.getUint32(8 + n * 4 + i * 4, true) * 2);
    return {bytes, view, templates};
  }));
  return files.get(file);
}
