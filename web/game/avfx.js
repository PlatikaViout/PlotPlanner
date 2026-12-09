// The game's visual effects (.avfx): candle and fireplace flames, running water, glows. A chunk tree: each chunk is
// a 4-letter tag (stored as a little-endian number, so reversed), a size, and its data, which for containers is more
// chunks. Layout as documented by the VFXEditor project; only what the viewer draws is read here:
// textures, the embedded meshes, the particles (type, draw mode, curves over their life, UV sets, texture slots)
// and the emitters (where they are, which particles they make). See docs/FORMATS.md.

const latin1 = new TextDecoder('latin1');

/** Particle types (PrVT) the viewer draws: meshes, and quads (one sprite, e.g. a candle's flame). Powder (a stream of
 *  sprites: embers, sparks, drops) and the rest aren't drawn yet. */
export const VFX_MODEL = 5, VFX_LIGHT_MODEL = 13, VFX_QUAD = 8;

function tagAt(d, o) {  // 'Ver\0' is stored as the bytes "reV\0"
  let s = '';
  for (let i = 3; i >= 0; i--) if (d[o + i]) s += String.fromCharCode(d[o + i]);
  return s;
}
const isTag = s => s.length > 0 && /^[A-Za-z0-9]+$/.test(s);

/** The chunks between off and end, or null if that isn't a list of chunks (then it's plain data). */
function chunks(d, v, off, end) {
  const out = [];
  while (off < end) {
    if (off + 8 > end) return null;
    const tag = tagAt(d, off), size = v.getUint32(off + 4, true);
    if (!isTag(tag) || off + 8 + size > end) return null;
    out.push({tag, off: off + 8, size});
    off += 8 + ((size + 3) & ~3);
  }
  return out;
}

class Node {
  constructor(d, v, c) { this.d = d; this.v = v; this.tag = c.tag; this.off = c.off; this.size = c.size; this._kids = undefined; }
  get kids() {
    if (this._kids === undefined) {
      const cs = this.size >= 8 && !['VDrw', 'VIdx', 'Keys', 'Path'].includes(this.tag) ? chunks(this.d, this.v, this.off, this.off + this.size) : null;
      this._kids = cs ? cs.map(c => new Node(this.d, this.v, c)) : [];
    }
    return this._kids;
  }
  all(tag) { return this.kids.filter(k => k.tag === tag); }
  one(tag) { return this.kids.find(k => k.tag === tag) ?? null; }
  int(tag, def = 0) { const k = this.one(tag); return !k ? def : k.size === 1 ? this.d[k.off] : this.v.getInt32(k.off, true); }
  float(tag, def = 0) { const k = this.one(tag); return k && k.size === 4 ? this.v.getFloat32(k.off, true) : def; }
  text() { return latin1.decode(this.d.subarray(this.off, this.off + this.size)).split('\0')[0]; }
  bytes() { return this.d.subarray(this.off, this.off + this.size); }
}

/** A curve: keys [frame, type, x, y, z] (one value curves keep theirs in z; colour curves r, g, b in x, y, z),
 *  and what happens after the last key (post: 0 holds the last value, 1 repeats). null if it has no keys. */
function curve(n) {
  const k = n?.one('Keys');
  if (!k || k.size < 16) return null;
  const keys = [];
  for (let o = k.off; o + 16 <= k.off + k.size; o += 16)
    keys.push([k.v.getUint16(o, true), k.v.getUint16(o + 2, true), ...[0, 1, 2].map(i => +k.v.getFloat32(o + 4 + i * 4, true).toFixed(5))]);
  return {keys, post: n.int('BvPo'), pre: n.int('BvPr')};
}
const xyz = n => n && {x: curve(n.one('X')), y: curve(n.one('Y')), z: curve(n.one('Z'))};
/** As xyz, with the axis connection (ACT) applied: 1 Y follows X, 2 Y and Z follow X, 3 Z follows X (as read from
 *  the items: the Hand-poured Coffee's steam sets X and Y with 3, a round column; the Candlelit Sundries' flame
 *  sets X 0.5 and Y 0.05 with 1, a flame of 0.5 both ways in game). */
function connected(n) {
  const c = xyz(n);
  if (!c) return c;
  // AxisConnect3 (VFXEditor's names): 1 X→YZ, 2 X→Y, 3 X→Z, 4 Y→XZ, 5 Y→X, 6 Y→Z, 7 Z→XY, 8 Z→X, 9 Z→Y.
  const links = {1: ['x', 'yz'], 2: ['x', 'y'], 3: ['x', 'z'], 4: ['y', 'xz'], 5: ['y', 'x'], 6: ['y', 'z'], 7: ['z', 'xy'], 8: ['z', 'x'], 9: ['z', 'y']};
  const l = links[n.int('ACT')];
  if (l) for (const a of l[1]) c[a] = c[l[0]];
  return c;
}

/** A texture slot (TC1 colour, TC2 and TC3 masks, TD distortion, ...): {tex, set, color, alpha} or null when off.
 *  color and alpha say how a TC slot combines with what's before it: 0 multiply, 1 add (colour) or max (alpha)... */
function slot(n, powerTag) {
  if (!n || !n.int('bEna')) return null;
  const tex = n.one('TxNo') ? n.int('TxNo') : n.int('TLst', -1);
  if (tex < 0) return null;
  // Border (TBUT, TBVT: 0 repeat, 1 clamp, 2 mirror, as read: the Titania Shadow Box's half wing mirrors across U),
  // and bC2A: the texture's brightness is its alpha (a dark steam texture's black parts see-through, not black).
  const s = {tex, set: n.int('UvSN'), color: n.int('TCCT'), alpha: n.int('TCAT'), border: [n.int('TBUT'), n.int('TBVT')], c2a: !!n.int('bC2A')};
  if (powerTag) s.power = curve(n.one(powerTag));
  return s;
}

function half(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  return e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15);
}

/** A mesh embedded in the effect: 36-byte vertices (position as 4 halves, normal, tangent, colour as bytes, four
 *  UV pairs as halves) and 16-bit triangle indices. */
function model(n) {
  const vd = n.one('VDrw'), vi = n.one('VIdx');
  if (!vd || !vi) return null;
  const count = Math.floor(vd.size / 36), v = vd.v;
  const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3), col = new Uint8Array(count * 4);
  const uv = [0, 1, 2, 3].map(() => new Float32Array(count * 2));
  for (let i = 0; i < count; i++) {
    const o = vd.off + i * 36;
    for (let c = 0; c < 3; c++) pos[i * 3 + c] = half(v.getUint16(o + c * 2, true));
    const nx = vd.d[o + 8] / 127.5 - 1, ny = vd.d[o + 9] / 127.5 - 1, nz = vd.d[o + 10] / 127.5 - 1, l = Math.hypot(nx, ny, nz) || 1;
    nrm.set([nx / l, ny / l, nz / l], i * 3);
    col.set(vd.d.subarray(o + 16, o + 20), i * 4);
    for (let u = 0; u < 4; u++) for (let c = 0; c < 2; c++) uv[u][i * 2 + c] = half(v.getUint16(o + 20 + u * 4 + c * 2, true));
  }
  const idx = new Uint16Array(Math.floor(vi.size / 6) * 3);
  for (let i = 0; i < idx.length; i++) idx[i] = v.getUint16(vi.off + i * 2, true);
  return {pos, nrm, col, uv, idx};
}

/** The parts of an effect the viewer uses. */
export function parseAvfx(data) {
  const d = data instanceof Uint8Array ? data : new Uint8Array(data);
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const top = chunks(d, v, 0, d.length)?.[0];
  if (!top || top.tag !== 'AVFX') throw new Error('not an avfx file');
  const root = new Node(d, v, top);
  if (globalThis.__avfxRoot) globalThis.__avfxRoot(root);  // debugging hook
  const textures = root.all('Tex').map(t => t.text());
  const models = root.all('Modl').map(model);
  const particles = root.all('Ptcl').map(p => {
    const col = p.one('Col'), data = p.one('Data');
    return {
      type: p.int('PrVT'), mode: p.int('RMT'),  // DrawMode: 0 blend, 1 multiply, 2 add, 3 subtract, 4 screen, 5 reverse, 6 min, 7 max, 8 opacity, 9-12 like 1-4
      life: p.one('Life')?.float('Val', -1) ?? -1,  // frames; -1: lives as long as the effect
      color: {rgb: curve(col?.one('RGB')), a: curve(col?.one('A'))},
      pos: connected(p.one('Pos')), rot: connected(p.one('Rot')), scl: {...connected(p.one('Scl')), all: curve(p.one('Scl')?.one('XYZ'))},
      // Field meanings as VFXEditor names them (github.com/0ceal0t/Dalamud-VFXEditor, Formats/AvfxFormat).
      rotOrder: p.int('RoOT'),  // RotationOrder, as on emitters
      cull: p.int('CulT'),  // CullingType: 0 none, 1 front, 2 back, 3 double
      facing: p.int('RBDT'),  // RotationDirectionBase: 0-2 X/Y/Z, 3 move direction, 4 billboard about Y, 5 screen billboard, 6 camera billboard, 7 move-direction billboard, 8 camera billboard about Y, 9 tree billboard, 10 none
      depthTest: p.int('DsDt', 1) !== 0, depthWrite: p.int('DsDw') !== 0, soft: p.int('DsSp') !== 0,  // soft particle: fades where it meets what's behind it
      // Model particles: colour by how squarely the surface faces the camera, from ColB (side on) to ColE (face on)
      // by the facing to the FrC power: soft edges on steam and flames.
      fresnel: data && data.int('FrsT') ? {power: curve(data.one('FrC')), b: {rgb: curve(data.one('ColB')?.one('RGB')), a: curve(data.one('ColB')?.one('A'))},
        e: {rgb: curve(data.one('ColE')?.one('RGB')), a: curve(data.one('ColE')?.one('A'))}} : null,
      uvSets: p.all('UvSt').map(u => ({calc: u.int('CUvT'),  // TextureCalculateUV: 0 by parameter, 1 by pixel position
         scale: xyz(u.one('Scl')), scroll: xyz(u.one('Scr')), rot: curve(u.one('Rot'))})),
      model: data ? data.int('MdNo', data.int('MNO', -1)) : -1,  // MNO in light models
      color1: slot(p.one('TC1')), color2: slot(p.one('TC2')), color3: slot(p.one('TC3')), distort: slot(p.one('TD'), 'DPow'),
    };
  });
  const emitters = root.all('Emit').map(e => {
    const lists = e.all('ItPr'), last = lists[lists.length - 1], items = [];
    if (last) for (const k of last.kids) {  // the last list has every particle; an item starts at its bEnb
      if (k.tag === 'bEnb') items.push({on: !!last.d[k.off]});
      else if (k.tag === 'TgtB' && items.length) items[items.length - 1].particle = last.v.getInt32(k.off, true);
    }
    // Emitters this one makes (ItEm, read like ItPr): they sit inside its transform (the G-Warrior MG's saber beam is
    // made by the emitter at the figure's hand).
    const em = e.all('ItEm'), lastEm = em[em.length - 1], spawns = [];
    if (lastEm) for (const k of lastEm.kids) {
      if (k.tag === 'bEnb') spawns.push({on: !!lastEm.d[k.off]});
      else if (k.tag === 'TgtB' && spawns.length) spawns[spawns.length - 1].emitter = lastEm.v.getInt32(k.off, true);
    }
    return {pos: connected(e.one('Pos')), rot: connected(e.one('Rot')), scl: connected(e.one('Scl')), items: items.filter(i => i.on && i.particle >= 0),
      spawns: spawns.filter(i => i.on && i.emitter >= 0).map(i => i.emitter),
      rotOrder: e.int('ROT'),  // RotationOrder: 0 XYZ, 1 YZX, 2 ZXY, 3 XZY, 4 YXZ, 5 ZYX (the first applied first)
      life: e.one('Life')?.float('Val', -1) ?? -1};  // frames; -1: as long as the effect
  });
  // The effect's own header (VFXEditor's AvfxMain): a revised transform and colour for the whole effect (the
  // fireplaces' fire is drawn at 0.3 of its particles' size), and how far soft particles fade.
  const f = (t, d) => root.float(t, d);
  const revised = {pos: [f('RvPx', 0), f('RvPy', 0), f('RvPz', 0)], rot: [f('RvRx', 0), f('RvRy', 0), f('RvRz', 0)],
    scale: [f('RvSx', 1), f('RvSy', 1), f('RvSz', 1)], color: [f('RvR', 1), f('RvG', 1), f('RvB', 1)]};
  // What plays when the effect starts: the scheduler's items name timelines (TlNo), whose items name the emitters they
  // start (EmNo). Entries in a list follow each other, each beginning at its bEna. Triggers (events) are not followed.
  const entries = (n, tag) => { const out = []; for (const k of n?.kids ?? []) { if (k.tag === 'bEna') out.push({on: !!n.v.getInt32(k.off, true)}); else if (k.tag === tag && out.length) out[out.length - 1].no = n.v.getInt32(k.off, true); } return out.filter(x => x.on && x.no >= 0).map(x => x.no); };
  const lines = root.all('TmLn'), started = new Set();
  for (const sch of root.all('Schd')) for (const it of sch.all('Item')) for (const t of entries(it, 'TlNo')) for (const li of lines[t]?.all('Item') ?? []) for (const e of entries(li, 'EmNo')) started.add(e);
  return {textures, models, particles, emitters, started: [...started].filter(i => i < emitters.length), revised, softRange: f('SPFR', 0)};
}

/** A curve's value at a frame (linear between keys; after the last key it holds or repeats). */
export function curveAt(c, t, i = 4) {
  if (!c) return null;
  const k = c.keys;
  if (k.length === 1 || t <= k[0][0]) return k[0][i];
  const end = k[k.length - 1][0];
  if (t >= end) {
    if (c.post !== 1 || end <= k[0][0]) return k[k.length - 1][i];
    t = k[0][0] + (t - k[0][0]) % (end - k[0][0]);
  }
  let j = 1;
  while (j < k.length - 1 && k[j][0] < t) j++;
  const a = k[j - 1], b = k[j], f = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 1;
  return a[i] + (b[i] - a[i]) * f;
}
