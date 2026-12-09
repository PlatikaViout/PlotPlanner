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
// chara/base_material/stainingtemplate_gud.stm (Dawntrail tables; template id = 1000 + the dye table's):
// u16 magic 'MS', u16 version, u16 count, u16 ?, count × u32 template id, count × u32 offset (in u16s, from the
// end of these tables). A template: 12 × u16 property ends (in u16s, from after the ends), then per property
// either nothing, one value, or a palette followed by 254 index bytes (byte s for dye s: a 1-based palette index,
// 0 or 255 = no change). Property 0 is the diffuse colour (3 halves).

const half = h => {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
  return e === 0 ? s * f * 2 ** -24 : e === 31 ? 0 : s * (1 + f / 1024) * 2 ** (e - 15);
};

/** A material's colour table: {rows: [[r, g, b] linear diffuse], dyes: [{template, channel, diffuse} | null]}, or
 *  null if it has none. */
export function colorTable(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength), u16 = o => v.getUint16(o, true);
  const dss = u16(6), sts = u16(8), ntex = d[12], nuv = d[13], ncs = d[14], adsz = d[15];
  const at = 16 + ntex * 4 + (nuv + ncs) * 4 + sts + adsz;
  const wide = dss >= 2048, nrows = wide ? 32 : 16, rowBytes = wide ? 64 : 32;
  if (dss < nrows * rowBytes) return null;
  const rows = Array.from({length: nrows}, (_, r) => [0, 1, 2].map(c => half(u16(at + r * rowBytes + c * 2))));
  // Every value of each row (Dawntrail: 32 halves: 0-2 diffuse, 4-6 specular, 8-10 emissive, 16 roughness,
  // 18 metalness, 24 the effect; older tables 16).
  const full = Array.from({length: nrows}, (_, r) => Float32Array.from({length: rowBytes / 2}, (_, k) => half(u16(at + r * rowBytes + k * 2))));
  const dyeAt = at + nrows * rowBytes, dyes = rows.map(() => null);
  if (wide && dss >= 2048 + 128) {
    for (let r = 0; r < 32; r++) {
      const x = v.getUint32(dyeAt + r * 4, true), template = (x >>> 16) & 0x7FF;
      if (template) dyes[r] = {template: 1000 + template, channel: (x >>> 27) & 3, diffuse: !!(x & 1)};
    }
  } else if (!wide && dss >= 512 + 32) {
    for (let r = 0; r < 16; r++) {
      const x = u16(dyeAt + r * 2), template = x >>> 5;
      if (template) dyes[r] = {template, channel: 0, diffuse: !!(x & 1), legacy: true};
    }
  }
  return {rows, full, dyes, wide};
}

/** Diffuse colour (linear) of `stain` in a Dawntrail staining template, or null. */
export async function stainDiffuse(repo, template, stain) {
  const stm = await stainingTemplates(repo);
  const at = stm.templates.get(template);
  if (at === undefined || !stain) return null;
  const v = stm.view, d = stm.bytes, len = v.getUint16(at, true) * 2, data = at + 24;
  if (len === 6) return [0, 1, 2].map(c => half(v.getUint16(data + c * 2, true)));
  const np = (len - 254) / 6;
  if (np < 1 || !Number.isInteger(np)) return null;
  const i = d[data + np * 6 + stain];
  if (!i || i === 255 || i > np) return null;
  return [0, 1, 2].map(c => half(v.getUint16(data + (i - 1) * 6 + c * 2, true)));
}

const cache = new WeakMap();
function stainingTemplates(repo) {
  if (!cache.has(repo)) cache.set(repo, repo.read('chara/base_material/stainingtemplate_gud.stm').then(bytes => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), n = view.getUint16(4, true), base = 8 + n * 8;
    const templates = new Map();
    for (let i = 0; i < n; i++) templates.set(view.getUint32(8 + i * 4, true), base + view.getUint32(8 + n * 4 + i * 4, true) * 2);
    return {bytes, view, templates};
  }));
  return cache.get(repo);
}
