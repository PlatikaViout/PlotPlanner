// What a character walks on and bumps into. The game keeps it apart from the models you see (docs/FORMATS.md,
// "Collision"): a plain mesh (.pcb) per model, where a staircase is a ramp over the edges of its steps, or just a box or a
// cylinder, or nothing (banners, lamps on the wall: walked through).

import {parts, furnitureSgb, eulerToQuat} from './sgb.js';
import {instances} from './switch.js';
import {mdlBox} from './mdl.js';
import {shellParts} from './shell.js';

const latin1 = new TextDecoder('latin1');
const view = d => new DataView(d.buffer, d.byteOffset, d.byteLength);
// In a surface's material: it stops characters (many of a house's windows, without it, don't); it's water, waded through
// to the floor under it.
const CHARACTER = 0x2000, WATER = 0x800;
const here = p => p;

/** A function that places a point: turned, scaled and moved as an instance is, then as `outer` places it. */
function placer(t, r, s, outer) {
  const [x, y, z, w] = eulerToQuat(...r);
  return ([a, b, c]) => {
    a *= s[0]; b *= s[1]; c *= s[2];
    const i = 2 * (y * c - z * b), j = 2 * (z * a - x * c), k = 2 * (x * b - y * a);  // 2 (q × p)
    return outer([a + w * i + y * k - z * j + t[0], b + w * j + z * i - x * k + t[1], c + w * k + x * j - y * i + t[2]]);
  };
}

/** The triangles of a .pcb that stop a character, as [[x, y, z] × 3]. The instance that uses the file can clear bits of
 *  every triangle's material (`mask`) and set others (`set`). */
export function pcbTriangles(data, mask = 0, set = 0) {
  const v = view(data), out = [];
  const node = o => {
    const at = i => v.getFloat32(o + 16 + 4 * i, true), packed = v.getUint16(o + 40, true), count = v.getUint16(o + 42, true), raw = v.getUint16(o + 44, true);
    const pts = []; let p = o + 48;
    for (let i = 0; i < raw; i++, p += 12) pts.push([0, 1, 2].map(k => v.getFloat32(p + 4 * k, true)));
    for (let i = 0; i < packed; i++, p += 6) pts.push([0, 1, 2].map(k => at(k) + v.getUint16(p + 2 * k, true) / 65535 * (at(3 + k) - at(k))));
    for (let i = 0; i < count; i++, p += 12)
      if (((v.getUint32(p + 4, true) & ~mask | set) & (CHARACTER | WATER)) === CHARACTER) out.push([pts[data[p]], pts[data[p + 1]], pts[data[p + 2]]]);
    for (const child of [v.getInt32(o + 8, true), v.getInt32(o + 12, true)]) if (child) node(o + child);
  };
  if (v.getUint32(12, true)) node(16);
  return out;
}

/** A plain shape instead of a file, at `o` in the scene file, as triangles: a box, or an upright cylinder, over part of the
 *  model's bounds (a chair's is as high as its seat, a tree's as wide as its trunk). */
function shapeTriangles(v, o) {
  if (!(v.getUint32(o + 4, true) & CHARACTER)) return [];
  const three = at => [0, 4, 8].map(k => v.getFloat32(o + at + k, true));
  const round = v.getUint32(o + 16, true) === 3, lo = three(56), hi = three(68), place = placer(three(20), three(32), three(44), here);
  const mid = lo.map((x, k) => (x + hi[k]) / 2), half = lo.map((x, k) => (hi[k] - x) / 2);
  const n = round ? 12 : 4, wide = round ? half[0] : half[0] * Math.SQRT2, deep = round ? half[0] : half[2] * Math.SQRT2;
  const ring = y => Array.from({length: n}, (_, i) => {
    const a = (i + 0.5) / n * 2 * Math.PI;
    return place([mid[0] + wide * Math.sin(a), y, mid[2] + deep * Math.cos(a)]);
  });
  const low = ring(lo[1]), top = ring(hi[1]), out = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    out.push([low[i], low[j], top[j]], [low[i], top[j], top[i]]);
    if (i > 1) out.push([top[0], top[i - 1], top[i]], [low[0], low[i], low[i - 1]]);
  }
  return out;
}

/** Adds what one instance of a scene file (`part`, from parts()) puts in a character's way to `out`. */
async function addPart(repo, data, part, outer, out, depth) {
  const place = placer(part.t, part.r, part.s, outer);
  if (part.path.endsWith('.sgb')) return depth < 4 ? addGroup(repo, part.path, place, out, depth + 1) : undefined;
  if (!part.path.endsWith('.mdl') || part.at === undefined) return;
  const v = view(data), at = part.at, kind = v.getUint32(at + 56, true), mask = v.getUint32(at + 60, true), set = v.getUint32(at + 64, true);
  let tris = [];
  if (kind === 1) {
    const s = at + v.getInt32(at + 52, true);
    tris = pcbTriangles(await repo.read(latin1.decode(data.subarray(s, data.indexOf(0, s)))), mask, set);
  } else if (kind === 2) tris = shapeTriangles(v, at + v.getInt32(at + 76, true));
  for (const t of tris) for (const p of t) out.push(...place(p));
}
async function addGroup(repo, path, place, out, depth) {
  const data = await repo.read(path);
  for (const part of parts(data)) await addPart(repo, data, part, place, out, depth);
}

/** How far from the floor an item is still pulled onto it (docs/FORMATS.md, "Float distance"): the radius of the sphere
 *  its scene file holds for that (instance type 75: its scale), else half the shorter horizontal side of its first
 *  model's box. 0 if it has neither. */
export async function settleReach(repo, modelKey, outdoor) {
  const data = await repo.read(furnitureSgb(modelKey, outdoor)), v = view(data), list = instances(data);
  const part = list.find(x => x.type === 75) ?? list.find(x => x.type === 1);
  if (!part) return 0;
  const sx = Math.abs(v.getFloat32(part.at + 36, true)), sz = Math.abs(v.getFloat32(part.at + 44, true));
  if (part.type === 75) return Math.min(sx, sz);
  const {min, max} = mdlBox(await repo.read(part.path));
  return Math.min((max[0] - min[0]) * sx, (max[2] - min[2]) * sz) / 2;
}

/** An item's, in its own space: a Float32Array, its settleReach first, then triangles, nine numbers each (none: nothing
 *  in the way). */
export async function itemCollision(repo, modelKey, outdoor) {
  const out = [await settleReach(repo, modelKey, outdoor).catch(() => 0)];
  await addGroup(repo, furnitureSgb(modelKey, outdoor), here, out, 0);
  return new Float32Array(out);
}
/** A house's (see buildShell): its triangles alone. */
export async function shellCollision(repo, save) {
  const {data, list} = await shellParts(repo, save), out = [];
  for (const part of list) await addPart(repo, data, part, here, out, 0);
  return new Float32Array(out);
}
