// Models (.mdl, as rebuilt by sqpack.js): meshes of LOD 0 with positions, normals, UVs and vertex colours, and for
// character models the bone names, bone tables and per-vertex bone weights.

const utf8 = new TextDecoder();

export function parseMdl(data) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const ndecl = v.getUint16(12, true);
  let p = 0x44;
  const decls = [];
  for (let d = 0; d < ndecl; d++, p += 136) {
    const els = [];
    for (let e = 0; e < 17; e++) {
      const o = p + e * 8, stream = v.getUint8(o);
      if (stream === 0xFF) break;
      els.push({stream, offset: v.getUint8(o + 1), type: v.getUint8(o + 2), usage: v.getUint8(o + 3), usageIndex: v.getUint8(o + 4)});
    }
    decls.push(els);
  }
  const ssize = v.getUint32(p + 4, true); p += 8;
  const strings = data.subarray(p, p + ssize); p += ssize;
  const hdr = p;
  // header: radius f32, mesh, attribute, submesh, material, bone, bone table, shape, shape mesh, shape value (u16 ×9),
  // LOD count u8, flags1 u8, element u16, terrain shadow mesh u8, flags2 u8, …
  const radius = v.getFloat32(p, true);
  const nmesh = v.getUint16(p + 4, true), nattr = v.getUint16(p + 6, true), nsub = v.getUint16(p + 8, true), nmatl = v.getUint16(p + 10, true);
  const nbone = v.getUint16(p + 12, true), nbt = v.getUint16(p + 14, true);
  const flags1 = v.getUint8(p + 23), nelem = v.getUint16(p + 24, true), nterr = v.getUint8(p + 26), f2 = v.getUint8(p + 27);
  const nterrsub = v.getUint16(hdr + 38, true);
  p += 0x38 + nelem * 32;
  const lods = [];
  // LOD: mesh index u16, mesh count u16, 2 floats, 4 u16 ranges (water, shadow, terrain shadow, vertical fog: index and
  // count each), then u32s: …, vb size (+44), ib size, vertex offset, index offset
  for (let i = 0; i < 3; i++, p += 60)
    lods.push({meshIndex: v.getUint16(p, true), meshCount: v.getUint16(p + 2, true),
               vbSize: v.getUint32(p + 44, true), ibSize: v.getUint32(p + 48, true),
               vtxOff: v.getUint32(p + 52, true), idxOff: v.getUint32(p + 56, true),
               extra: {water: [v.getUint16(p + 12, true), v.getUint16(p + 14, true)]}});  // water: pools, fountains, bathtubs
  // Extra mesh ranges per LOD (flags2 & 0x10): (index, count) pairs for light shaft, glass, material change
  // (swappable wallpaper/flooring surfaces), crest change, and 6 unknown.
  if (f2 & 0x10) for (let i = 0; i < 3; i++, p += 40)
    ['lightShaft', 'glass', 'materialChange', 'crestChange'].forEach((name, j) =>
      lods[i].extra[name] = [v.getUint16(p + j * 4, true), v.getUint16(p + j * 4 + 2, true)]);
  const meshes = [];
  for (let i = 0; i < nmesh; i++, p += 36)
    meshes.push({vc: v.getUint16(p, true), ic: v.getUint32(p + 4, true), mat: v.getUint16(p + 8, true), start: v.getUint32(p + 16, true),
                 sub: v.getUint16(p + 10, true), nsub: v.getUint16(p + 12, true), boneTable: v.getUint16(p + 14, true),
                 vbo: [0, 1, 2].map(k => v.getUint32(p + 20 + k * 4, true)), strides: [0, 1, 2].map(k => v.getUint8(p + 32 + k)),
                 decl: decls[i]});
  const name = off => utf8.decode(strings.subarray(off, strings.indexOf(0, off)));
  // Attributes (atr_…): names of optional parts. Each submesh (index offset, index count, attribute bit mask, …) is a
  // run of a mesh's indices tagged with the attributes that show it.
  const attributes = Array.from({length: nattr}, (_, i) => name(v.getUint32(p + i * 4, true)));
  p += nattr * 4 + nterr * 20;
  const submeshes = Array.from({length: nsub}, (_, i) => {
    const at = p + i * 16, mask = v.getUint32(at + 8, true);
    return {start: v.getUint32(at, true), count: v.getUint32(at + 4, true), attributes: attributes.filter((_, k) => mask >> k & 1)};
  });
  for (const m of meshes) m.submeshes = submeshes.slice(m.sub, m.sub + m.nsub);
  // Material names come from the material-name offset table, not string-block order.
  p += nsub * 16 + nterrsub * 12;
  const materials = Array.from({length: nmatl}, (_, i) => name(v.getUint32(p + i * 4, true)));
  p += nmatl * 4;
  const bones = Array.from({length: nbone}, (_, i) => name(v.getUint32(p + i * 4, true)));
  p += nbone * 4;
  // Bone tables (Dawntrail layout): (offset, count) u16 pairs, then the u16 bone index lists. The offset is in
  // 4-byte units from the table's own (offset, count) entry.
  let btEnd = p + nbt * 4;
  const boneTables = Array.from({length: nbt}, (_, t) => {
    const at = p + t * 4, off = v.getUint16(at, true), n = v.getUint16(at + 2, true);
    btEnd = Math.max(btEnd, at + off * 4 + n * 2);
    return Array.from({length: n}, (_, i) => v.getUint16(at + off * 4 + i * 2, true));
  });
  p = (btEnd + 3) & ~3;
  // Shape keys (shp_…: face shapes chosen in character creation, gear reshaped for a race or another piece): each
  // swaps some of a mesh's indices for other vertices. Shape: name, then per LOD its first shape mesh and their count;
  // shape mesh: the mesh's first index, value count, first value; value: index position (from the mesh's first
  // index), the vertex it then points to.
  const nshape = v.getUint16(hdr + 16, true), nsm = v.getUint16(hdr + 18, true), nsv = v.getUint16(hdr + 20, true);
  const shapeMeshes = Array.from({length: nsm}, (_, i) => { const at = p + nshape * 16 + i * 12;
    return {indexOffset: v.getUint32(at, true), count: v.getUint32(at + 4, true), first: v.getUint32(at + 8, true)}; });
  const valuesAt = p + nshape * 16 + nsm * 12;
  const shapes = Array.from({length: nshape}, (_, i) => {
    const at = p + i * 16, start = v.getUint16(at + 4, true), count = v.getUint16(at + 10, true);
    return {name: name(v.getUint32(at, true)), meshes: shapeMeshes.slice(start, start + count).map(sm => ({indexOffset: sm.indexOffset,
      values: Array.from({length: sm.count}, (_, k) => [v.getUint16(valuesAt + (sm.first + k) * 4, true), v.getUint16(valuesAt + (sm.first + k) * 4 + 2, true)])}))};
  });
  return {lods, meshes, materials, radius, bones, boneTables, attributes, shapes, flags1};
}

/** The first bounding box of a model, {min, max}: the runtime part of the file ends with four boxes of 32 bytes, one for
 *  each bone and one for each part of a piece of furniture. */
export function mdlBox(data) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength), names = 0x44 + v.getUint16(12, true) * 136, hdr = names + 8 + v.getUint32(names + 4, true);
  const at = 0x44 + v.getUint32(4, true) + v.getUint32(8, true) - 32 * (4 + v.getUint16(hdr + 12, true) + v.getUint16(hdr + 36, true));
  const three = o => [0, 4, 8].map(k => v.getFloat32(o + k, true));
  return {min: three(at), max: three(at + 16)};
}

const VISIBLE_EXTRA = ['water', 'glass', 'materialChange', 'crestChange'];
/** Indices of the visible meshes of a LOD: the main range plus glass/material-change/crest meshes, and with `shafts`
 *  its light shafts (a window's beams of daylight, lightshaft.shpk). */
export function lodMeshes(info, lodIndex = 0, shafts = false) {
  const lod = info.lods[lodIndex], idx = [];
  for (let i = lod.meshIndex; i < lod.meshIndex + lod.meshCount; i++) idx.push(i);
  for (const kind of shafts ? [...VISIBLE_EXTRA, 'lightShaft'] : VISIBLE_EXTRA) {
    const [start, count] = lod.extra[kind] ?? [0, 0];
    for (let i = start; i < start + count; i++) if (!idx.includes(i)) idx.push(i);
  }
  return idx.filter(i => i < info.meshes.length);
}

function half(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1F, f = h & 0x3FF;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}
// vertex element type -> [components, reader(view, offset, component)]
const READ = {
  2: [3, (v, o, k) => v.getFloat32(o + k * 4, true)],
  3: [4, (v, o, k) => v.getFloat32(o + k * 4, true)],
  5: [4, (v, o, k) => v.getUint8(o + k)],
  8: [4, (v, o, k) => v.getUint8(o + k) / 255],
  13: [2, (v, o, k) => half(v.getUint16(o + k * 2, true))],
  14: [4, (v, o, k) => half(v.getUint16(o + k * 2, true))],
  17: [8, (v, o, k) => v.getUint8(o + k)],  // 8 bytes: up to eight bone weights or indices
};
const KEEP = {0: ['pos', 3], 3: ['nrm', 3], 4: ['uv', 2], 6: ['bin', 4], 7: ['col', 4]};  // usage -> [name, components kept]; 6: the bitangent, w its handedness

/** A mesh's bone weights and bone-table indices: {weights, joints} with `n` (4 or 8) per vertex, or null. */
export function meshSkin(data, m, lod) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength), out = {};
  for (const {stream, offset, type, usage} of m.decl) {
    if (usage !== 1 && usage !== 2) continue;
    const n = type === 17 ? 8 : 4, base = lod.vtxOff + m.vbo[stream] + offset, stride = m.strides[stream];
    const arr = new Uint8Array(m.vc * n);
    for (let i = 0; i < m.vc; i++) for (let c = 0; c < n; c++) arr[i * n + c] = v.getUint8(base + i * stride + c);
    out[usage === 1 ? 'weights' : 'joints'] = arr; out.n = n;
  }
  return out.weights && out.joints ? out : null;
}

/** One mesh's arrays: {pos, posW, nrm, uv, uv1, uvSkin (stockings': the body skin's), bin, col} (Float32Array or null) and idx (Uint16Array). */
export function meshArrays(data, m, lod) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out = {pos: null, posW: null, nrm: null, uv: null, uv1: null, uvSkin: null, bin: null, col: null};
  for (const {stream, offset, type, usage, usageIndex} of m.decl) {
    if (usage === 4 && usageIndex === 1) {  // the body skin's UVs, under sheer tights (characterstockings.shpk)
      const base = lod.vtxOff + m.vbo[stream] + offset, stride = m.strides[stream], read = READ[type][1];
      out.uvSkin = new Float32Array(m.vc * 2);
      for (let i = 0; i < m.vc; i++) for (let c = 0; c < 2; c++) out.uvSkin[i * 2 + c] = read(v, base + i * stride, c);
      continue;
    }
    if (!(usage in KEEP) || ((usage === 4 || usage === 6 || usage === 7) && usageIndex !== 0)) continue;
    const [name, keep] = KEEP[usage], [n, read] = READ[type];
    const base = lod.vtxOff + m.vbo[stream] + offset, stride = m.strides[stream];
    const k = Math.min(keep, n), arr = new Float32Array(m.vc * k);
    for (let i = 0; i < m.vc; i++) for (let c = 0; c < k; c++) arr[i * k + c] = read(v, base + i * stride, c);
    out[name] = arr;
    if (usage === 0 && n === 4) {  // the position's w: bg models keep a per-vertex ambient strength there (build.js: _AMB)
      out.posW = new Float32Array(m.vc);
      for (let i = 0; i < m.vc; i++) out.posW[i] = read(v, base + i * stride, 3);
    }
    if (usage === 4 && n === 4) {  // a second UV set in z/w (two-layer bg materials)
      out.uv1 = new Float32Array(m.vc * 2);
      for (let i = 0; i < m.vc; i++) for (let c = 0; c < 2; c++) out.uv1[i * 2 + c] = read(v, base + i * stride, 2 + c);
    }
  }
  const at = data.byteOffset + lod.idxOff + m.start * 2;
  out.idx = at % 2 === 0 ? new Uint16Array(data.buffer.slice(at, at + m.ic * 2)) : new Uint16Array(data.slice(lod.idxOff + m.start * 2, lod.idxOff + m.start * 2 + m.ic * 2).buffer);
  return out;
}
