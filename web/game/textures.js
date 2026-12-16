// Materials (.mtrl) and textures (.tex). Textures decode to RGBA pixels here;
// turning them into image files is left to the caller (a canvas in the browser).

export const S_COLOR0 = 0x1E6FEF9C, S_NORMAL0 = 0xAAB4D9E9, S_SPECULAR0 = 0x1BBC2F12;
// The second layer of two-layer bg materials, blended in by the vertex colour's alpha over the second UV set.
export const S_COLOR1 = 0x6968DF0A, S_NORMAL1 = 0xDDB3E97F, S_SPECULAR1 = 0x6CBB1F84;
// bg.shpk "GetValues" key: one layer, two layers (blended by vertex alpha), or "alpha multi" (mixed by the normal maps' alpha).
export const K_LAYERS = 0xB616DC5A, V_LAYERS_MULTI = 0x1DF2985C;
export const C_ALPHA_THRESHOLD = 0x29AC0223;
export const C_DIFFUSE_COLOR = 0x2C2A34DD;   // sRGB tint; for dyeable materials the undyed default (a Stain colour)
export const C_EMISSIVE_COLOR1 = 0xAA676D0F;  // the second layer's glow colour (bguvscroll.shpk)
export const C_UV_SCROLL = 0x9A696A17;  // bguvscroll.shpk: how far each layer's UVs move a second (xy the first, zw the second)
export const C_EMISSIVE_COLOR = 0x38A64362;  // g_EmissiveColor: linear, may exceed 1; masked per texel
export const V_LAYERS_ALPHA = 0x941820BE;  // of K_LAYERS: "alpha multi"

const utf8 = new TextDecoder();
const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);

export function parseMtrl(d) {
  const v = view(d);
  // header: version u32, file size u16, data-set size u16, string-table size u16, shader-name offset u16, then counts
  const dss = v.getUint16(6, true), sts = v.getUint16(8, true), shoff = v.getUint16(10, true);
  const ntex = v.getUint8(12), nuv = v.getUint8(13), ncs = v.getUint8(14), adsz = v.getUint8(15);
  let o = 16;
  const tex = Array.from({length: ntex}, (_, i) => v.getUint16(o + i * 4, true));
  o += ntex * 4 + (nuv + ncs) * 4;
  const st = d.subarray(o, o + sts); o += sts + adsz + dss;
  const vsz = v.getUint16(o, true), nkey = v.getUint16(o + 2, true), ncon = v.getUint16(o + 4, true), nsamp = v.getUint16(o + 6, true);
  const flags = v.getUint32(o + 8, true);  // shader flags: bit 0 = back faces hidden (most materials; 0 = two-sided)
  o += 12;
  const keys = Array.from({length: nkey}, (_, i) => [v.getUint32(o + i * 8, true), v.getUint32(o + i * 8 + 4, true)]); o += nkey * 8;
  const cons = Array.from({length: ncon}, (_, i) => [v.getUint32(o + i * 8, true), v.getUint16(o + i * 8 + 4, true), v.getUint16(o + i * 8 + 6, true)]); o += ncon * 8;
  const samp = Array.from({length: nsamp}, (_, i) => [v.getUint32(o + i * 12, true), v.getUint8(o + i * 12 + 8)]); o += nsamp * 12;
  const vals = o;
  const name = off => utf8.decode(st.subarray(off, st.indexOf(0, off)));
  const textures = tex.map(name);
  const out = {shader: name(shoff), flags, textures, diffuse: null, normal: null, specular: null, alpha: 0, color: [1, 1, 1], keys, emissive: [0, 0, 0],
               layer1: null};
  const slots = {[S_COLOR0]: 'diffuse', [S_NORMAL0]: 'normal', [S_SPECULAR0]: 'specular'};
  const slots1 = {[S_COLOR1]: 'diffuse', [S_NORMAL1]: 'normal', [S_SPECULAR1]: 'specular'};
  for (const [sid, ti] of samp) {
    if (ti >= textures.length) continue;
    if (slots[sid]) out[slots[sid]] = textures[ti];
    else if (slots1[sid]) (out.layer1 ??= {})[slots1[sid]] = textures[ti];
  }
  out.specular ??= textures.find(t => t.endsWith('_s.tex')) ?? null;
  out.diffuse ??= textures.find(t => t.endsWith('_d.tex') || t.endsWith('_base.tex')) ?? null;
  const f = (off, n) => Array.from({length: n}, (_, i) => v.getFloat32(vals + off + i * 4, true));
  for (const [cid, off, size] of cons) {
    if (cid === C_ALPHA_THRESHOLD && size >= 4) out.alpha = f(off, 1)[0];
    else if (cid === C_DIFFUSE_COLOR && size >= 12) out.color = f(off, 3);
    else if (cid === C_EMISSIVE_COLOR && size >= 12) out.emissive = f(off, 3);
  }
  out.constants = new Map(cons.map(([cid, off, size]) => [cid, f(off, size >> 2)]));  // every constant, by id
  out.samplers = samp.filter(([, ti]) => ti < textures.length).map(([sid, ti]) => [sid, textures[ti]]);
  return out;
}

/** Whether a material's two layers are mixed by their normal maps' alpha ("alpha multi", the newer texture layout), which
 *  then masks the glow too. Otherwise the specular map's alpha does. */
export const blendedLayers = m => m.keys.some(([k, v]) => k === K_LAYERS && v === V_LAYERS_ALPHA);

// ---------- Block decoders: each writes one 4×4 block as RGBA into `px` (64 bytes) ----------
// They follow Pillow's BCn decoder, integer rounding included.

function c565(c, p, i) {
  let r = (c & 0xF800) >> 8, g = (c & 0x7E0) >> 3, b = (c & 0x1F) << 3;
  p[i] = r | r >> 5; p[i + 1] = g | g >> 6; p[i + 2] = b | b >> 5; p[i + 3] = 255;
}
const pal = new Uint8Array(16);
function bc1Color(s, o, px, separateAlpha) {
  const c0 = s[o] | s[o + 1] << 8, c1 = s[o + 2] | s[o + 3] << 8;
  c565(c0, pal, 0); c565(c1, pal, 4);
  for (let k = 0; k < 3; k++) {
    const a = pal[k], b = pal[4 + k];
    if (c0 > c1 || separateAlpha) { pal[8 + k] = (2 * a + b) / 3 | 0; pal[12 + k] = (a + 2 * b) / 3 | 0; }
    else { pal[8 + k] = (a + b) / 2 | 0; pal[12 + k] = 0; }
  }
  pal[11] = 255; pal[15] = c0 > c1 || separateAlpha ? 255 : 0;
  const bits = (s[o + 4] | s[o + 5] << 8 | s[o + 6] << 16 | s[o + 7] << 24) >>> 0;
  for (let i = 0; i < 16; i++) {
    const c = (bits >>> (2 * i) & 3) * 4;
    px[i * 4] = pal[c]; px[i * 4 + 1] = pal[c + 1]; px[i * 4 + 2] = pal[c + 2]; px[i * 4 + 3] = pal[c + 3];
  }
}
/** BC3/BC4/BC5 single channel: 8 bytes -> 16 values written to px[i*4 + ch]. */
function bc4Channel(s, o, px, ch, signed = false) {
  const a0 = s[o], a1 = s[o + 1], lut = [a0, a1, 0, 0, 0, 0, 0, 0];
  if (a0 > a1) for (let i = 2; i < 8; i++) lut[i] = ((8 - i) * a0 + (i - 1) * a1) / 7 | 0;
  else { for (let i = 2; i < 6; i++) lut[i] = ((6 - i) * a0 + (i - 1) * a1) / 5 | 0; lut[6] = 0; lut[7] = 255; }
  let lo = (s[o + 2] | s[o + 3] << 8 | s[o + 4] << 16) >>> 0, hi = (s[o + 5] | s[o + 6] << 8 | s[o + 7] << 16) >>> 0;
  for (let i = 0; i < 16; i++) px[i * 4 + ch] = lut[i < 8 ? lo >>> (3 * i) & 7 : hi >>> (3 * (i - 8)) & 7];
}

// BC7 (BPTC). Partition tables as Pillow decodes them (tools: decoded from crafted blocks); anchors per the spec.
const P2 = [0xCCCC, 0x8888, 0xEEEE, 0xECC8, 0xC880, 0xFEEC, 0xFEC8, 0xEC80, 0xC800, 0xFFEC, 0xFE80, 0xE800, 0xFFE8, 0xFF00, 0xFFF0, 0xF000, 0xF710, 0x008E, 0x7100, 0x08CE, 0x008C, 0x7310, 0x3100, 0x8CCE, 0x088C, 0x3110, 0x6666, 0x366C, 0x17E8, 0x0FF0, 0x718E, 0x399C, 0xAAAA, 0xF0F0, 0x5A5A, 0x33CC, 0x3C3C, 0x55AA, 0x9696, 0xA55A, 0x73CE, 0x13C8, 0x324C, 0x3BDC, 0x6996, 0xC33C, 0x9966, 0x0660, 0x0272, 0x04E4, 0x4E40, 0x2720, 0xC936, 0x936C, 0x39C6, 0x639C, 0x9336, 0x9CC6, 0x817E, 0xE718, 0xCCF0, 0x0FCC, 0x7744, 0xEE22];
const P3 = [0xAA685050, 0x6A5A5040, 0x5A5A4200, 0x5450A0A8, 0xA5A50000, 0xA0A05050, 0x5555A0A0, 0x5A5A5050, 0xAA550000, 0xAA555500, 0xAAAA5500, 0x90909090, 0x94949494, 0xA4A4A4A4, 0xA9A59450, 0x2A0A4250, 0xA5945040, 0x0A425054, 0xA5A5A500, 0x55A0A0A0, 0xA8A85454, 0x6A6A4040, 0xA4A45000, 0x1A1A0500, 0x0050A4A4, 0xAAA59090, 0x14696914, 0x69691400, 0xA08585A0, 0xAA821414, 0x50A4A450, 0x6A5A0200, 0xA9A58000, 0x5090A0A8, 0xA8A09050, 0x24242424, 0x00AA5500, 0x24924924, 0x24499224, 0x50A50A50, 0x500AA550, 0xAAAA4444, 0x66660000, 0xA5A0A5A0, 0x50A050A0, 0x69286928, 0x44AAAA44, 0x66666600, 0xAA444444, 0x54A854A8, 0x95809580, 0x96969600, 0xA85454A8, 0x80959580, 0xAA141414, 0x96960000, 0xAAAA1414, 0xA05050A0, 0xA0A5A5A0, 0x96000000, 0x40804080, 0xA9A8A9A8, 0xAAAAAA44, 0x2A4A5254];
const A2 = [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
  15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15];
const A3a = [3, 3, 15, 15, 8, 3, 15, 15, 8, 8, 6, 6, 6, 5, 3, 3, 3, 3, 8, 15, 3, 3, 6, 10, 5, 8, 8, 6, 8, 5, 15, 15,
  8, 15, 3, 5, 6, 10, 8, 15, 15, 3, 15, 5, 15, 15, 15, 15, 3, 15, 5, 5, 5, 8, 5, 10, 5, 10, 8, 13, 15, 12, 3, 3];
const A3b = [15, 8, 8, 3, 15, 15, 3, 8, 15, 15, 15, 15, 15, 15, 15, 8, 15, 8, 15, 3, 15, 8, 15, 8, 3, 15, 6, 10, 15, 15, 10, 8,
  15, 3, 15, 10, 10, 8, 9, 10, 6, 15, 8, 15, 3, 6, 6, 8, 15, 3, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 3, 15, 15, 8];
const W2 = [0, 21, 43, 64], W3 = [0, 9, 18, 27, 37, 46, 55, 64], W4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];
const WEIGHTS = {2: W2, 3: W3, 4: W4};
// mode: [subsets, partition bits, rotation bits, index-selection bits, colour bits, alpha bits, endpoint p-bits, shared p-bits, index bits, 2nd index bits]
const MODES = [[3, 4, 0, 0, 4, 0, 1, 0, 3, 0], [2, 6, 0, 0, 6, 0, 0, 1, 3, 0], [3, 6, 0, 0, 5, 0, 0, 0, 2, 0], [2, 6, 0, 0, 7, 0, 1, 0, 2, 0],
  [1, 0, 2, 1, 5, 6, 0, 0, 2, 3], [1, 0, 2, 0, 7, 8, 0, 0, 2, 2], [1, 0, 0, 0, 7, 7, 1, 0, 4, 0], [2, 6, 0, 0, 5, 5, 1, 0, 2, 0]];

// Scratch of bc7Block: the block's four words (and a 0 after them), its end points (red, green, blue, alpha each), their
// lowest bits, and each pixel's two indices.
const words = new Uint32Array(5), ends = new Int32Array(24), low = new Int32Array(6), idx1 = new Uint8Array(16), idx2 = new Uint8Array(16);
let bit = 0;
/** The block's next `n` bits (at most 8), the lowest first. */
function get(n) {
  const w = bit >> 5, s = bit & 31;
  bit += n;
  return (s + n > 32 ? words[w] >>> s | words[w + 1] << 32 - s : words[w] >>> s) & (1 << n) - 1;
}
function bc7Block(s, o, px) {
  for (let i = 0; i < 4; i++) words[i] = s[o + i * 4] | s[o + i * 4 + 1] << 8 | s[o + i * 4 + 2] << 16 | s[o + i * 4 + 3] << 24;
  bit = 0;
  let mode = 0;
  while (mode < 8 && !get(1)) mode++;
  if (mode === 8) { px.fill(0); return; }
  const [ns, pb, rb, isb, cb, ab, epb, spb, ib, ib2] = MODES[mode];
  const part = get(pb), rot = get(rb), isel = get(isb), n = ns * 2;
  for (let c = 0; c < 3; c++) for (let i = 0; i < n; i++) ends[i * 4 + c] = get(cb);
  for (let i = 0; i < n; i++) ends[i * 4 + 3] = ab ? get(ab) : 255;
  if (epb) for (let i = 0; i < n; i++) low[i] = get(1);
  if (spb) for (let i = 0; i < ns; i++) low[i * 2] = low[i * 2 + 1] = get(1);
  const plus = epb || spb ? 1 : 0;
  for (let i = 0; i < n; i++) for (let c = ab ? 3 : 2; c >= 0; c--) {
    const bits = (c === 3 ? ab : cb) + plus, v = plus ? ends[i * 4 + c] << 1 | low[i] : ends[i * 4 + c];
    ends[i * 4 + c] = v << 8 - bits | v >> 2 * bits - 8;
  }
  const subsets = ns === 2 ? P2[part] : ns === 3 ? P3[part] : 0, a2 = ns === 2 ? A2[part] : ns === 3 ? A3a[part] : 0, a3 = ns === 3 ? A3b[part] : 0;  // (an anchor's highest bit isn't stored; pixel 0 always is one)
  for (let i = 0; i < 16; i++) idx1[i] = get(i === 0 || i === a2 || i === a3 ? ib - 1 : ib);
  if (ib2) for (let i = 0; i < 16; i++) idx2[i] = get(i === 0 ? ib2 - 1 : ib2);
  const [ci, ai] = !ib2 ? [idx1, idx1] : isel ? [idx2, idx1] : [idx1, idx2], cw = WEIGHTS[isel ? ib2 : ib], aw = WEIGHTS[ib2 && !isel ? ib2 : ib];
  for (let i = 0; i < 16; i++) {
    const e = (ns === 2 ? subsets >> i & 1 : subsets >>> 2 * i & 3) * 8, w = cw[ci[i]], a = aw[ai[i]], q = i * 4;
    px[q] = (64 - w) * ends[e] + w * ends[e + 4] + 32 >> 6;
    px[q + 1] = (64 - w) * ends[e + 1] + w * ends[e + 5] + 32 >> 6;
    px[q + 2] = (64 - w) * ends[e + 2] + w * ends[e + 6] + 32 >> 6;
    px[q + 3] = (64 - a) * ends[e + 3] + a * ends[e + 7] + 32 >> 6;
    if (rot) { const t = px[q + 3]; px[q + 3] = px[q + rot - 1]; px[q + rot - 1] = t; }
  }
}

// .tex format -> [bytes per 4×4 block, decoder] (block formats) or [-bytes per pixel, layout] (plain pixels)
const FORMATS = {
  0x3420: [8, (s, o, px) => bc1Color(s, o, px, false)],                                  // BC1 / DXT1
  0x3430: [16, (s, o, px) => { bc1Color(s, o + 8, px, true);                               // BC2 / DXT3
    for (let i = 0; i < 16; i++) px[i * 4 + 3] = (s[o + (i >> 1)] >> (i & 1) * 4 & 15) * 17; }],
  0x3431: [16, (s, o, px) => { bc1Color(s, o + 8, px, true); bc4Channel(s, o, px, 3); }],  // BC3 / DXT5
  0x6120: [8, (s, o, px) => { bc4Channel(s, o, px, 0); for (let i = 0; i < 16; i++) { px[i * 4 + 1] = px[i * 4 + 2] = px[i * 4]; px[i * 4 + 3] = 255; } }],  // BC4
  0x6230: [16, (s, o, px) => { bc4Channel(s, o, px, 0); bc4Channel(s, o + 8, px, 1); for (let i = 0; i < 16; i++) { px[i * 4 + 2] = 0; px[i * 4 + 3] = 255; } }],  // BC5
  0x6432: [16, bc7Block],                                                                 // BC7
  0x1450: [-4, true],   // B8G8R8A8
  0x1451: [-4, false],  // B8G8R8X8
  0x1130: [-1, 'L'],    // L8: grey (effect textures)
  0x1131: [-1, 'A'],    // A8: white with this alpha (effect glows)
};

/** Size of a texture's mip 0: {format, width, height}. */
export function texInfo(data) {
  const v = view(data);
  return {format: v.getUint32(4, true), width: v.getUint16(8, true), height: v.getUint16(10, true)};
}

/** Decode mip 0 to RGBA: {width, height, data: Uint8Array}, scaled down to fit in `maxSize`. `slice`: the face of
 *  a cubemap (0–5: +x, -x, +y, -y, +z, -z) or layer of an array; mip 0 holds them one after the other. */
export function decodeTex(data, maxSize = 512, slice = 0) {
  const {format, width: w, height: h} = texInfo(data);
  const f = FORMATS[format];
  if (!f) throw new Error(`tex format 0x${format.toString(16)}`);
  const sliceBytes = f[0] < 0 ? w * h * -f[0] : Math.ceil(w / 4) * Math.ceil(h / 4) * f[0];
  const surf = (view(data).getUint32(0x1C, true) || 0x50) + slice * sliceBytes;
  if (surf + sliceBytes > data.length) throw new Error(`texture slice ${slice} is missing`);
  const out = new Uint8Array(w * h * 4);
  if (f[0] === -1) {
    const grey = f[1] === 'L';
    for (let i = 0, s = surf; i < w * h; i++, s++) {
      const c = data[s];
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = grey ? c : 255; out[i * 4 + 3] = grey ? 255 : c;
    }
  } else if (f[0] < 0) {
    for (let i = 0, s = surf; i < w * h; i++, s += 4) {
      out[i * 4] = data[s + 2]; out[i * 4 + 1] = data[s + 1]; out[i * 4 + 2] = data[s]; out[i * 4 + 3] = f[1] ? data[s + 3] : 255;
    }
  } else {
    // (Whole pixels are copied, as 32-bit values.)
    const [size, block] = f, bw = Math.ceil(w / 4), bh = Math.ceil(h / 4), px = new Uint8Array(64), from = new Uint32Array(px.buffer), to = new Uint32Array(out.buffer);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      block(data, surf + (by * bw + bx) * size, px);
      const nx = Math.min(4, w - bx * 4), ny = Math.min(4, h - by * 4);
      for (let y = 0; y < ny; y++) for (let x = 0, at = (by * 4 + y) * w + bx * 4; x < nx; x++) to[at + x] = from[y * 4 + x];
    }
  }
  return shrink({width: w, height: h, data: out}, maxSize);
}

/** Scale down to fit in `maxSize` (sizes rounded down: int(w * scale)), averaging the covered pixels. */
export function shrink(img, maxSize) {
  const {width: w, height: h} = img;
  if (Math.max(w, h) <= maxSize) return img;
  const s = maxSize / Math.max(w, h);
  return resize(img, Math.max(1, Math.floor(w * s)), Math.max(1, Math.floor(h * s)));
}

/** Area-average resample to nw × nh (each output pixel is the mean of the source area it covers). */
export function resize(img, nw, nh) {
  const {width: w, height: h, data: d} = img;
  if (nw === w && nh === h) return img;
  const out = new Uint8Array(nw * nh * 4), sx = w / nw, sy = h / nh, acc = new Float64Array(4);
  if (Number.isInteger(sx) && Number.isInteger(sy)) {  // whole pixels only: the same mean, without the shares
    for (let y = 0, o = 0; y < nh; y++) for (let x = 0; x < nw; x++, o += 4) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let yy = y * sy; yy < (y + 1) * sy; yy++) for (let i = (yy * w + x * sx) * 4, end = i + sx * 4; i < end; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3]; }
      const n = sx * sy;
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n); out[o + 3] = Math.round(a / n);
    }
    return {width: nw, height: nh, data: out};
  }
  for (let y = 0; y < nh; y++) {
    const y0 = y * sy, y1 = y0 + sy;
    for (let x = 0; x < nw; x++) {
      const x0 = x * sx, x1 = x0 + sx;
      acc.fill(0); let wsum = 0;
      for (let yy = Math.floor(y0); yy < Math.min(h, Math.ceil(y1)); yy++) {
        const wy = Math.min(y1, yy + 1) - Math.max(y0, yy);
        for (let xx = Math.floor(x0); xx < Math.min(w, Math.ceil(x1)); xx++) {
          const wt = wy * (Math.min(x1, xx + 1) - Math.max(x0, xx)), o = (yy * w + xx) * 4;
          acc[0] += d[o] * wt; acc[1] += d[o + 1] * wt; acc[2] += d[o + 2] * wt; acc[3] += d[o + 3] * wt; wsum += wt;
        }
      }
      for (let c = 0; c < 4; c++) out[(y * nw + x) * 4 + c] = Math.round(acc[c] / wsum);
    }
  }
  return {width: nw, height: nh, data: out};
}
