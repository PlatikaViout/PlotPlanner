// Havok data inside the game's skeleton (.sklb) and animation (.pap) files: the binary tagfile format (signature
// 1E 0D B0 CA CE FA 11 D0, tagfile version 3), read into plain objects.
//
// The tagfile reader is based on the Havok readers in physis (https://github.com/redstrate/Physis, src/havok/), which are
// Copyright 2020 Inseok Lee and MIT licensed:
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
//   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
//   to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above
//   copyright notice and this permission notice shall be included in all copies or substantial portions of the
//   Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
// The spline animation decoder follows HavokLib's (https://github.com/PredatorCZ/HavokLib,
// source/hka_spline_decompressor.cpp, Copyright 2016-2023 Lukas Cone, GPL-3.0-or-later).

const T = {EMPTY: 0, BYTE: 1, INT: 2, REAL: 3, VEC4: 4, VEC8: 5, VEC12: 6, VEC16: 7, OBJECT: 8, STRUCT: 9, STRING: 10};
const ARRAY = 0x10, TUPLE = 0x20;
const VEC = {[T.VEC4]: 4, [T.VEC8]: 8, [T.VEC12]: 12, [T.VEC16]: 16};
const utf8 = new TextDecoder();

class Ref { constructor(i) { this.i = i; } }

/** Parse a Havok binary tagfile (`bytes` starting at the signature) into its root object (hkRootLevelContainer). */
export function readTagfile(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, true) !== 0xCAB00D1E || v.getUint32(4, true) !== 0xD011FACE) throw new Error('not a Havok tagfile');
  let at = 8;
  const byte = () => bytes[at++];
  const int = () => {
    let b = byte(), r = (b & 0x7f) >> 1, shift = 6;
    const neg = b & 1;
    while (b & 0x80) { b = byte(); r += (b & 0x7f) * 2 ** shift; shift += 7; }
    return neg ? -r : r;
  };
  const real = () => { const f = v.getFloat32(at, true); at += 4; return f; };
  const strings = ['string', ''];
  const string = () => {
    const n = int();
    if (n < 0) return strings[-n];
    const s = utf8.decode(bytes.subarray(at, at + n)); at += n; strings.push(s); return s;
  };
  const bits = n => {
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = (bytes[at + (i >> 3)] >> (i & 7)) & 1;
    at += (n + 7) >> 3;
    return out;
  };
  const types = [{name: 'object', parent: null, own: []}];
  const byName = new Map();
  const members = t => t ? [...members(t.parent), ...t.own] : [];
  const readType = () => {
    const name = string(); int();  // version
    const parent = types[int()] ?? null, n = int(), own = [];
    for (let i = 0; i < n; i++) {
      const m = {name: string(), type: int()};
      if (m.type & TUPLE) m.tuple = int();
      const base = m.type & 0x0f;
      if (base === T.OBJECT || base === T.STRUCT) m.typeName = string();
      own.push(m);
    }
    const t = {name, parent, own};
    t.all = null;
    byName.set(name, t);
    return t;
  };
  const allMembers = t => t.all ??= members(t);
  let version = 0;

  const value = (base, m) => {
    switch (base) {
      case T.BYTE: return byte();
      case T.INT: return int();
      case T.REAL: return real();
      case T.STRING: return string();
      case T.OBJECT: return new Ref(int());
      case T.STRUCT: return struct(byName.get(m.typeName));
      default:
        if (VEC[base]) { const a = new Float32Array(VEC[base]); for (let i = 0; i < a.length; i++) a[i] = real(); return a; }
        throw new Error(`Havok: can't read member type ${base} (${m.name})`);
    }
  };
  const member = m => {
    const base = m.type & 0x0f;
    if (m.type & ARRAY) return array(m, base, int());
    if (m.type & TUPLE) { const out = []; for (let i = 0; i < m.tuple; i++) out.push(value(base, m)); return out; }
    return value(base, m);
  };
  const struct = t => {
    const ms = allMembers(t), present = bits(ms.length), o = {$type: t.name};
    ms.forEach((m, i) => { if (present[i]) o[m.name] = member(m); });
    return o;
  };
  const array = (m, base, n) => {
    switch (base) {
      case T.BYTE: { const a = bytes.slice(at, at + n); at += n; return a; }
      case T.INT: { if (version >= 3) int(); const a = new Array(n); for (let i = 0; i < n; i++) a[i] = int(); return a; }
      case T.REAL: { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = real(); return a; }
      case T.STRING: { const a = []; for (let i = 0; i < n; i++) a.push(string()); return a; }
      case T.OBJECT: { const a = []; for (let i = 0; i < n; i++) a.push(new Ref(int())); return a; }
      case T.STRUCT: {
        // Struct arrays are stored by column: each present member's values for all elements in a row.
        const t = byName.get(m.typeName), ms = allMembers(t), present = bits(ms.length);
        const out = Array.from({length: n}, () => ({$type: t.name}));
        ms.forEach((mm, i) => {
          if (!present[i]) return;
          const col = mm.type & ARRAY ? Array.from({length: n}, () => array(mm, mm.type & 0x0f, int()))
                                      : array(mm, mm.type & 0x0f, n);
          for (let k = 0; k < n; k++) out[k][mm.name] = col[k];
        });
        return out;
      }
      default:
        if (VEC[base]) { const out = []; for (let i = 0; i < n; i++) out.push(value(base, m)); return out; }
        throw new Error(`Havok: can't read array of type ${base} (${m.name})`);
    }
  };
  const object = () => {
    const t = types[int()];
    if (!t) throw new Error('Havok: unknown type');
    return struct(t);
  };

  const objects = [null];
  for (;;) {
    const tag = int();
    if (tag === 1) { version = int(); if (version !== 3) throw new Error(`Havok tagfile version ${version}`); }
    else if (tag === 2) types.push(readType());
    else if (tag === 4) objects.push(object());
    else if (tag === 7) break;
    else throw new Error(`Havok: unexpected tag ${tag} at ${at}`);
  }
  // Swap references for the objects themselves.
  const seen = new Set();
  const link = x => {
    if (x instanceof Ref) return objects[x.i];
    if (Array.isArray(x)) { for (let i = 0; i < x.length; i++) x[i] = link(x[i]); return x; }
    if (x && typeof x === 'object' && !ArrayBuffer.isView(x) && !seen.has(x)) {
      seen.add(x);
      for (const k of Object.keys(x)) x[k] = link(x[k]);
    }
    return x;
  };
  objects.forEach(link);
  return objects[1];
}

/** The object of class `className` among a root container's named variants (e.g. 'hkaAnimationContainer'). */
export function variant(root, className) {
  return root.namedVariants?.find(nv => nv.className === className)?.variant ?? null;
}

/** The Havok bytes inside an .sklb file. */
export function sklbHavok(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (v.getUint32(0, true) !== 0x736B6C62) throw new Error('not a skeleton (.sklb)');
  const ver = v.getUint32(4, true);
  return d.subarray(ver === 0x31323030 ? v.getUint16(10, true) : v.getUint32(12, true));
}

/** An .sklb's skeleton: {names, parents, pose: [{t: [x,y,z], r: [x,y,z,w], s: [x,y,z]}]}. */
export function readSkeleton(d) {
  const root = readTagfile(sklbHavok(d));
  const sk = variant(root, 'hkaAnimationContainer').skeletons[0];
  return {
    names: sk.bones.map(b => b.name), parents: sk.parentIndices,
    pose: sk.referencePose.map(p => ({t: [p[0], p[1], p[2]], r: [p[4], p[5], p[6], p[7]], s: [p[8], p[9], p[10]]})),
  };
}

/** A .pap file: {anims: [{name, type, index}], container: hkaAnimationContainer}. */
export function readPap(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (utf8.decode(d.subarray(0, 4)) !== 'pap ') throw new Error('not an animation (.pap)');
  const n = v.getInt16(8, true), havok = v.getInt32(18, true), tmb = v.getInt32(22, true), anims = [];
  for (let i = 0; i < n; i++) {
    const o = 26 + 40 * i;
    anims.push({name: utf8.decode(d.subarray(o, o + 32)).replace(/\0.*$/s, ''), type: v.getUint16(o + 32, true), index: v.getInt16(o + 34, true)});
  }
  return {anims, container: variant(readTagfile(d.subarray(havok, tmb)), 'hkaAnimationContainer')};
}

// ---------- hkaSplineCompressedAnimation ----------
// Each block holds, per track, a 4-byte mask (quantization types; position, rotation and scale flags) and then the
// tracks' data: static values or B-spline control points with their knots (in frames). Values are decoded up front;
// sampling evaluates the splines.

const STATIC = 1, SPLINE = 2;
const sub = (flags, axis) => flags >> axis & 1 ? STATIC : flags >> (axis + 4) & 1 ? SPLINE : 0;

function quat32(v, at) {
  const c = v.getUint32(at, true);
  let r = ((c >>> 18) & 0x3FF) / 1023; r = 1 - r * r;
  const pt = c & 0x3FFFF;
  let phi = Math.floor(Math.sqrt(pt)), theta = 0;
  if (phi > 0) { theta = Math.PI / 4 * (pt - phi * phi) / phi; phi = Math.PI / 2 / 511 * phi; }
  const m = Math.sqrt(1 - r * r);
  const q = [Math.sin(phi) * Math.cos(theta) * m, Math.sin(phi) * Math.sin(theta) * m, Math.cos(phi) * m, r];
  for (let i = 0; i < 4; i++) if (c & (0x10000000 << i)) q[i] = -q[i];
  return q;
}
// Three components stored, the fourth (at index `missing`) rebuilt from the unit length.
function fourth(abc, missing, negative) {
  let w = Math.sqrt(Math.max(0, 1 - abc[0] * abc[0] - abc[1] * abc[1] - abc[2] * abc[2]));
  if (negative) w = -w;
  const q = abc.slice(); q.splice(missing, 0, w); return q;
}
function quat40(v, at) {
  const lo = v.getUint32(at, true), hi = v.getUint8(at + 4);
  const x = lo & 0xFFF, y = (lo >>> 12) & 0xFFF, z = ((lo >>> 24) | (hi << 8)) & 0xFFF;
  const k = 0.000345436;
  return fourth([(x - 2047) * k, (y - 2047) * k, (z - 2047) * k], (hi >> 4) & 3, (hi >> 6) & 1);
}
function quat48(v, at) {
  const x = v.getUint16(at, true), y = v.getUint16(at + 2, true), z = v.getUint16(at + 4, true);
  const k = 0.000043161, c = n => ((n & 0x7FFF) - 16383) * k;
  return fourth([c(x), c(y), c(z)], ((y >> 14) & 2) | ((x >> 15) & 1), z >> 15);
}
const ROT = {  // rotation quantization: [bytes, alignment, reader]
  0: [4, 4, quat32], 1: [5, 1, quat40], 2: [6, 2, quat48],
  5: [16, 4, (v, at) => [0, 4, 8, 12].map(o => v.getFloat32(at + o, true))],
};

/** Decode one block's tracks: [{t, r, s}] where each is {c: [static or control points], knots, degree}. */
function decodeBlock(data, start, numTracks, maskSize) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = start + maskSize;
  const pad = (n = 4) => { at += (n - (at % n)) % n; };
  pad();
  const knots = () => {
    const n = v.getUint16(at, true), degree = data[at + 2];
    const k = data.subarray(at + 3, at + 3 + n + degree + 2);
    at += 3 + n + degree + 2;
    return {n, degree, knots: k};
  };
  const vector = (flags, q, def) => {
    const kinds = [0, 1, 2].map(a => sub(flags, a));
    if (!kinds.includes(SPLINE)) {
      const val = kinds.map(k => { if (k !== STATIC) return def; const f = v.getFloat32(at, true); at += 4; return f; });
      return {value: val};
    }
    const {n, degree, knots: k} = knots();
    pad();
    const range = kinds.map(kind => {
      if (kind === SPLINE) { const r = [v.getFloat32(at, true), v.getFloat32(at + 4, true)]; at += 8; return r; }
      if (kind === STATIC) { const f = v.getFloat32(at, true); at += 4; return f; }
      return def;
    });
    const pts = [];
    for (let i = 0; i <= n; i++) {
      pts.push(kinds.map((kind, a) => {
        if (kind !== SPLINE) return range[a];
        let u;
        if (q === 0) { u = data[at] / 255; at += 1; } else { u = v.getUint16(at, true) / 65535; at += 2; }
        return range[a][0] + (range[a][1] - range[a][0]) * u;
      }));
    }
    pad();
    return {pts, knots: k, degree};
  };
  const tracks = [];
  for (let t = 0; t < numTracks; t++) {
    const m = start + 4 * t, qt = data[m], pf = data[m + 1], rf = data[m + 2], sf = data[m + 3];
    const tr = vector(pf, qt & 3, 0);
    const rq = (qt >> 2) & 0xF, rot = ROT[rq];
    let r;
    if (rf & 0xF0) {
      if (!rot) throw new Error(`rotation format ${rq} not supported`);
      const {n, degree, knots: k} = knots();
      pad(rot[1]);
      const pts = [];
      for (let i = 0; i <= n; i++) { pts.push(rot[2](v, at)); at += rot[0]; }
      r = {pts, knots: k, degree};
    } else if (rf & 0x0F) {
      if (!rot) throw new Error(`rotation format ${rq} not supported`);
      r = {value: rot[2](v, at)}; at += rot[0];
    } else r = {value: [0, 0, 0, 1]};
    pad();
    const sc = vector(sf, (qt >> 6) & 3, 1);
    tracks.push({t: tr, r, s: sc});
  }
  return tracks;
}

// B-spline evaluation (The NURBS Book, A2.1 for the span; basis by the triangular scheme), knots in frames.
function evaluate({value, pts, knots, degree}, frame) {
  if (value) return value;
  const n = pts.length;
  let span;
  if (frame >= knots[n]) span = n - 1;
  else {
    let low = degree, high = n; span = (low + high) >> 1;
    while (frame < knots[span] || frame >= knots[span + 1]) {
      if (frame < knots[span]) high = span; else low = span;
      span = (low + high) >> 1;
    }
  }
  const N = [1, 0, 0, 0, 0];
  for (let i = 1; i <= degree; i++)
    for (let j = i - 1; j >= 0; j--) {
      const A = (frame - knots[span - j]) / (knots[span + i - j] - knots[span - j]);
      const tmp = N[j] * A;
      N[j + 1] += N[j] - tmp;
      N[j] = tmp;
    }
  const out = new Array(pts[0].length).fill(0);
  for (let i = 0; i <= degree; i++) {
    const p = pts[span - i];
    for (let c = 0; c < out.length; c++) out[c] += p[c] * N[i];
  }
  return out;
}

/** A decoded animation: {duration, tracks: bone index per track, sample(time) -> [{t, r, s}] per track}. */
export function splineAnimation(binding) {
  const a = binding.animation;
  if (a.$type !== 'hkaSplineCompressedAnimation') throw new Error(`${a.$type} animations are not supported`);
  const data = a.data, nt = a.numberOfTransformTracks, mask = a.maskAndQuantizationSize & 0x7FFFFFFF;
  const blocks = a.blockOffsets.map(o => decodeBlock(data, o, nt, mask));
  const perBlock = a.maxFramesPerBlock - 1, last = a.numFrames - 1;
  return {
    duration: a.duration, frames: a.numFrames, bones: binding.transformTrackToBoneIndices,
    sample(time) {
      const frame = Math.min(Math.max(time / a.duration * last, 0), last);
      const b = Math.min(Math.floor(frame / perBlock), blocks.length - 1), local = frame - b * perBlock;
      return blocks[b].map(tr => {
        const r = evaluate(tr.r, local), l = Math.hypot(...r) || 1;
        return {t: evaluate(tr.t, local), r: r.map(x => x / l), s: evaluate(tr.s, local)};
      });
    },
  };
}
