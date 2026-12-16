// The game's effects at a moment: which of an effect's particles live then, where, how large and in which colour. A pure
// function of (effect, the copy's seed, the time since it started): nothing is stepped or kept between frames, so the view
// can rest, skip and come back. What an emitter makes follows from its interval, a particle's place, turn, size and colour
// from its age, and each random amount from a hash of who it is. Times are the game's frames, 30 a second. No three.js here;
// fx.js draws it. How the game does all this is in docs/FORMATS.md, "Effects".
import {PT} from './avfx.js';

// ---------- random numbers ----------
const mix = h => { h = Math.imul(h ^ h >>> 16, 0x45d9f3b); h = Math.imul(h ^ h >>> 16, 0x45d9f3b); return (h ^ h >>> 16) >>> 0; };
export const hash = (a, b, c = 0) => mix(mix(mix(a + 0x9e3779b9 | 0) ^ Math.imul(b + 1, 0x85ebca6b)) ^ Math.imul(c + 1, 0xc2b2ae35));
/** 0 to 1, for number `k` of whatever has this seed. */
const rnd = (seed, k) => hash(seed, k) / 4294967296;

// ---------- curves ----------
const slope = w => (Math.trunc(w * 15) << 24 >> 24) / 15;  // (kept in the game as a signed byte)
/** A curve made ready. Its keys are [frame, type, x, y, z]: a single value stands in z, with the spline's slopes after and
 *  before it in x and y; a colour has r, g, b in x, y, z. */
function curve(c, colour = false) {
  if (!c) return null;
  const k = c.keys, o = {n: k.length, t: k.map(q => q[0]), ty: k.map(q => q[1]), post: c.post, ran: c.ran};
  if (colour) o.v = k.map(q => [q[2], q[3], q[4]]); else { o.v = k.map(q => q[4]); o.out = k.map(q => slope(q[2])); o.in = k.map(q => slope(q[3])); }
  o.first = o.t[0]; o.len = o.t[o.n - 1] - o.t[0];
  return o;
}
/** A curve's value. `age`: the particle's, looped; `un`: the same not looped, which a curve that adds up (post 2) takes.
 *  The type of the key that ends a stretch says how it is crossed: 0 a spline, 1 straight, 2 not at all. */
function val(c, age, un, def) {
  if (!c) return def;
  const {v, t, n} = c;
  if (n === 1) return v[0];
  let x = age, add = 0;
  if (c.post === 2) { x = un; if (c.len > 0 && x >= c.first + c.len) { const l = Math.floor((x - c.first) / c.len); x -= l * c.len; add = l * (v[n - 1] - v[0]); } }
  else if (c.post === 1 && c.len > 0 && x >= c.first + c.len) x = c.first + (x - c.first) % c.len;
  if (x <= c.first) return v[0] + add;
  if (x >= t[n - 1]) return v[n - 1] + add;
  let j = 1; while (t[j] <= x) j++;
  const a = v[j - 1], b = v[j], d = t[j] - t[j - 1], f = (x - t[j - 1]) / d;
  if (c.ty[j] === 2) return a + add;
  if (c.ty[j] === 1) return a + (b - a) * f + add;
  const s0 = j > 1 ? (c.in[j - 1] * (a - v[j - 2]) + c.out[j - 1] * (b - a)) * d / (t[j] - t[j - 2]) : c.out[j - 1] * (b - a);
  const s1 = j < n - 1 ? (c.in[j] * (b - a) + c.out[j] * (v[j + 1] - b)) * d / (t[j + 1] - t[j - 1]) : c.in[j] * (b - a);
  const f2 = f * f, f3 = f2 * f;
  return (2 * f3 - 3 * f2 + 1) * a + (3 * f2 - 2 * f3) * b + (f3 - 2 * f2 + f) * s0 + (f3 - f2) * s1 + add;
}
/** What a curve adds up to over `un` frames. */
function sum(c, un) {
  if (!c) return 0;
  if (c.n === 1) return c.v[0] * un;
  let s = 0, t = 0;
  for (; t + 1 <= un && t < 4000; t++) s += val(c, t, t, 0);
  return s + val(c, t, t, 0) * (un - t);
}
const _rgb = [1, 1, 1];
function rgb(c, age, un) {
  if (!c) { _rgb[0] = _rgb[1] = _rgb[2] = 1; return _rgb; }
  const {v, t, n} = c;
  let x = c.post === 2 ? un : age, a = v[n - 1], b = a, f = 0;
  if (c.post === 1 && c.len > 0 && x >= c.first + c.len) x = c.first + (x - c.first) % c.len;
  if (n === 1 || x <= c.first) a = b = v[0];
  else if (x < t[n - 1]) { let j = 1; while (t[j] <= x) j++; a = v[j - 1]; b = v[j]; f = c.ty[j] === 2 ? 0 : (x - t[j - 1]) / (t[j] - t[j - 1]); }
  for (let i = 0; i < 3; i++) _rgb[i] = a[i] + (b[i] - a[i]) * f;
  return _rgb;
}
/** A random range's share of its curve, drawn once for each particle: 0 plus or minus, 1 plus, 2 minus; 3 to 5 the same,
 *  drawn again every frame. */
function share(c, seed, k, un) {
  const r = rnd(c.ran > 2 ? hash(seed, Math.floor(un)) : seed, k), t = c.ran % 3;
  return t === 0 ? 2 * r - 1 : t === 1 ? r : -r;
}
/** A curve and its random range. */
const ranged = (c, r, age, un, seed, k, def) => { const x = val(c, age, un, def); return r ? x + val(r, age, un, 0) * share(r, seed, k, un) : x; };

const FOLLOW = {1: [0, 1, 2], 2: [0, 1], 3: [0, 2], 4: [1, 0, 2], 5: [1, 0], 6: [1, 2], 7: [2, 0, 1], 8: [2, 0], 9: [2, 1]}, FOLLOW2 = {1: [0, 1], 2: [1, 0]};
/** Curves by axis: their base and random ones, those that follow another axis (ACT, ACTR: the first of the list leads)
 *  taking its curve, and its dice. */
function axes(a, n = 3) {
  if (!a) return null;
  const base = ['X', 'Y', 'Z'].slice(0, n).map(k => curve(a[k])), ran = ['XR', 'YR', 'ZR'].slice(0, n).map(k => curve(a[k])), dice = [0, 1, 2], links = n === 2 ? FOLLOW2 : FOLLOW;
  for (const i of (links[a.ACT] ?? []).slice(1)) base[i] = base[links[a.ACT][0]];
  for (const i of (links[a.ACTR] ?? []).slice(1)) { ran[i] = ran[links[a.ACTR][0]]; dice[i] = links[a.ACTR][0]; }
  return {base, ran, dice, still: [...base, ...ran].every(c => !c || c.n === 1)};
}
function along(a, age, un, seed, k, def, out) { for (let i = 0; i < 3; i++) out[i] = a ? ranged(a.base[i], a.ran[i], age, un, seed, k + a.dice[i], def) : def; return out; }

const colour = c => c && {rgb: curve(c.RGB, true), a: curve(c.A), scale: ['SclR', 'SclG', 'SclB', 'SclA'].map(k => curve(c[k])), ran: ['RanR', 'RanG', 'RanB', 'RanA'].map(k => curve(c[k])), bri: curve(c.Bri), briR: curve(c.RBri)};
/** A colour: its curve plus its random range, times its scales, the rgb times its brightness (which may pass 1). */
function colourAt(c, age, un, seed, k, out) {
  if (!c) { out[0] = out[1] = out[2] = out[3] = 1; return out; }
  const v = rgb(c.rgb, age, un); out[0] = v[0]; out[1] = v[1]; out[2] = v[2]; out[3] = val(c.a, age, un, 1);
  for (let i = 0; i < 4; i++) { if (c.ran[i]) out[i] += val(c.ran[i], age, un, 0) * share(c.ran[i], seed, k + i, un); if (c.scale[i]) out[i] *= val(c.scale[i], age, un, 1); }
  if (c.bri || c.briR) { const b = ranged(c.bri, c.briR, age, un, seed, k + 4, 1); out[0] *= b; out[1] *= b; out[2] *= b; }
  return out;
}

// ---------- 3 × 4 matrices, as rows of x, y, z, place ----------
const ONE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
// The effect's matrix in the world, while one of its copies is worked out (within): gravity pulls along the world's upright,
// and a speed is metres a frame there, whatever the scales on the way. UP: the world's upright within the effect.
let WORLD = ONE; const UP = [0, 1, 0];
function within(W) {
  if (W === WORLD) return;
  WORLD = W; const u = undo(W, [0, 1, 0]); for (let i = 0; i < 3; i++) UP[i] = u[i];
}
/** A direction or way taken back through a matrix (0 where it is flat). */
function undo(m, x) {
  const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10], A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return [0, 0, 0];
  return [(A * x[0] + (c * h - b * i) * x[1] + (b * f - c * e) * x[2]) / det, (B * x[0] + (a * i - c * g) * x[1] + (c * d - a * f) * x[2]) / det, (C * x[0] + (b * g - a * h) * x[1] + (a * e - b * d) * x[2]) / det];
}
const unit = x => { const l = Math.hypot(x[0], x[1], x[2]); return l > 1e-9 ? [x[0] / l, x[1] / l, x[2] / l] : [0, 0, 0]; };
export function mul(a, b, o = new Array(12)) {
  for (let r = 0; r < 12; r += 4) {
    const x = a[r], y = a[r + 1], z = a[r + 2];
    o[r] = x * b[0] + y * b[4] + z * b[8]; o[r + 1] = x * b[1] + y * b[5] + z * b[9]; o[r + 2] = x * b[2] + y * b[6] + z * b[10]; o[r + 3] = x * b[3] + y * b[7] + z * b[11] + a[r + 3];
  }
  return o;
}
const turned = (m, x) => [m[0] * x[0] + m[1] * x[1] + m[2] * x[2], m[4] * x[0] + m[5] * x[1] + m[6] * x[2], m[8] * x[0] + m[9] * x[1] + m[10] * x[2]];
const TURNS = ['XYZ', 'YZX', 'ZXY', 'XZY', 'YXZ', 'ZYX'];  // RotationOrder (ROT, RoOT): the first turns first
const STEPS = ['SRT', 'TSR', 'RTS', 'TRS', 'STR', 'RST'];  // CoordComputeOrder (CCOT): size, turn and place, the first first
function matrix(place, turn, order, size, steps = 0) {
  let m = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (const ch of TURNS[order] ?? TURNS[0]) {
    const i = ch === 'X' ? 0 : ch === 'Y' ? 1 : 2, a = turn[i];
    if (!a) continue;
    const c = Math.cos(a), n = Math.sin(a), j = (i + 1) % 3, k = (i + 2) % 3;
    for (let q = 0; q < 3; q++) { const u = m[j * 3 + q], w = m[k * 3 + q]; m[j * 3 + q] = c * u - n * w; m[k * 3 + q] = n * u + c * w; }
  }
  if (!steps) return [m[0] * size[0], m[1] * size[1], m[2] * size[2], place[0], m[3] * size[0], m[4] * size[1], m[5] * size[2], place[1], m[6] * size[0], m[7] * size[1], m[8] * size[2], place[2]];
  const by = {S: [size[0], 0, 0, 0, 0, size[1], 0, 0, 0, 0, size[2], 0], R: [m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0], T: [1, 0, 0, place[0], 0, 1, 0, place[1], 0, 0, 1, place[2]]};
  let o = ONE; for (const s of STEPS[steps] ?? STEPS[0]) o = mul(by[s], o);
  return o;
}

// ---------- an effect made ready ----------
/** Births of a moving particle's sprites: at how many moments of their life back its place is sent along (write). */
export const TRAIL = 6;
const longest = (life, loop) => loop || !(life?.Val >= 0) ? Infinity : life.Val + Math.abs(life.ValR ?? 0);
/** A looped one's age, from how long it has run: its clock goes round between two frames (LpSt, LpEd). */
const lap = (d, t) => d.loop && t >= d.loop[1] ? d.loop[0] + (t - d.loop[0]) % (d.loop[1] - d.loop[0]) : t;
function node(p, order) {
  const n = {pos: axes(p.Pos), rot: axes(p.Rot), scl: axes(p.Scl), col: colour(p.Col), gra: curve(p.Gra), graR: curve(p.GraR), slow: curve(p.ARs), slowR: curve(p.ARsR), order, steps: p.CCOT ?? 0, life: p.Life, loop: p.LpEd > p.LpSt ? [p.LpSt, p.LpEd] : null};
  if (![n.gra, n.graR].some(c => c?.v.some(Boolean))) n.gra = n.graR = null;
  n.still = [n.pos, n.rot, n.scl].every(a => !a || a.still) && !n.gra && !n.graR;  // (its place doesn't change over its life)
  return n;
}
/** An effect (readAvfx) made ready: {particles, emitters, root, tint, plays(main, fire)}. */
export function prepare(f) {
  const h = f.head, D = {file: f, tint: [h.RvR ?? 1, h.RvG ?? 1, h.RvB ?? 1, 1],
    root: matrix([h.RvPx ?? 0, h.RvPy ?? 0, h.RvPz ?? 0], [h.RvRx ?? 0, h.RvRy ?? 0, h.RvRz ?? 0], 0, [h.RvSx ?? 1, h.RvSy ?? 1, h.RvSz ?? 1])};
  D.particles = f.particles.map((p, i) => {
    const o = node(p, p.RoOT ?? 2), d = p.data ?? {}, plain = p.PrVT === PT.POWDER || p.PrVT === PT.WINDMILL;
    Object.assign(o, {i, raw: p, type: p.PrVT, stream: p.stream, sun: (p.DlAR ?? 0) / 100, room: (p.EvAR ?? 0) / 100});
    // Lit like a solid thing (ShT, two of the game's effects here): the room's light, and the sun's, times this; with HybV the
    // side turned from the sun takes less (here: their middle).
    if (p.ShT) o.shade = Math.min(1, ((p.UniV ?? 100) / 100) ** 2 * (p.ShT === 3 ? 1 - (p.HybV ?? 0) / 200 : 1));
    o.near = p.bNea ? [p.NeSt ?? 0, p.NeEd ?? 0] : null; o.far = p.bFar ? [p.FaSt ?? 0, p.FaEd ?? 0] : null;
    // (Powder and windmills have no UV sets in the game: their shaders take the first texture as it lies.)
    o.uv = plain ? [] : (p.uv ?? []).map(u => ({scale: axes(u.Scl, 2), scroll: axes(u.Scr, 2), turn: curve(u.Rot), turnR: curve(u.RotR)}));
    if (d.FrsT) o.fresnel = {power: curve(d.FrC), powerR: curve(d.FrCR), side: colour(d.ColB), face: colour(d.ColE)};
    if (p.PrVT === PT.LASER) o.beam = [curve(d.Len), curve(d.LenR), curve(d.Wdt), curve(d.WdtR)];
    if (p.PrVT === PT.POLYLINE) o.path = {points: Math.max(2, Math.min(64, d.PnC ?? 2)), trail: d.LnCT === 1, len: [curve(d.Len), curve(d.LenR)], wide: curve(d.Wd)};
    if (p.PrVT === PT.RING) o.ring = curve(d.WID);
    if (p.PrVT === PT.DISC) o.disc = ['WB', 'WE', 'RB', 'RE', 'HBI', 'HEI', 'HBO', 'HEO'].map(k => [curve(d[k]), curve(d[k + 'R'])]);
    if (p.TD?.bEna && !plain) o.warp = [curve(p.TD.DPow), curve(p.TD.DPowR)];
    if (p.TC1?.bEna && p.TC1.TLst?.length > 1) o.flip = [curve(p.TC1.TxN), curve(p.TC1.TxNR), p.TC1.TLst.length];
    return o;
  });
  const entry = k => ({...k, count: k.CrCn || 1, chance: k.CrPr ?? 100, wait: k.CrTm === 1 ? k.GenD || 0 : 0, early: k.StFr || 0}), once = k => k.CrTm === 1;
  D.emitters = f.emitters.map((e, i) => {
    const d = e.shape ?? {}, o = node(e, e.ROT ?? 0);
    return Object.assign(o, {i, type: e.EVT, most: e.ClCn > 0 ? e.ClCn : Infinity, per: curve(e.CrC), perR: curve(e.CrCR), every: curve(e.CrI), everyR: curve(e.CrIR),
      speed: curve(d.IjS), speedR: curve(d.IjSR), angle: curve(d.IjA), radius: curve(d.Rads ?? d.Rad), length: curve(d.Len), outer: curve(d.OuS), inner: curve(d.InS),
      turn: [curve(d.AnX), curve(d.AnY), curve(d.AnZ)], method: d.GeMT ?? 0, divX: Math.max(1, d.DivX ?? 1), divY: Math.max(1, d.DivY ?? 1), points: f.models[d.MdNo]?.points,
      parts: e.parts.filter(k => k.bEnb && D.particles[k.TgtB]).map(entry), kids: e.kids.filter(k => k.bEnb && f.emitters[k.TgtB]).map(entry)});
  });
  // Which of its emitter's things each one is, in the order they are made (a shape's points are taken in turn, birthOf).
  for (const e of D.emitters) {
    e.before = 0; e.again = 0; e.kept = 0; e.odds = 0;
    for (const [list, of] of [[e.parts, D.particles], [e.kids, D.emitters]]) for (const k of list) {
      if (!once(k)) { k.first = e.again++; e.odds += k.chance / 100; continue; }
      k.first = e.before; e.before += k.count; if (!k.bOvr && longest(of[k.TgtB].life, of[k.TgtB].loop) === Infinity) e.kept += k.count;  // (it keeps its place for good)
    }
  }
  // How long after its own end something of an emitter can still be seen: its particles' lives, and its child emitters'.
  const tail = (e, depth = 0) => {
    if (e.tail !== undefined || depth > 5) return e.tail ?? 0;
    let t = 0;
    const life = (k, d) => (k.IPbL ? 0 : k.bOvr ? k.OvrV + Math.abs(k.OvrR ?? 0) : longest(d.life, d.loop)) + k.wait * k.count;
    for (const k of e.parts) t = Math.max(t, life(k, D.particles[k.TgtB]));
    for (const k of e.kids) t = Math.max(t, life(k, D.emitters[k.TgtB]) + tail(D.emitters[k.TgtB], depth + 1));
    return e.tail = t;
  };
  for (const e of D.emitters) tail(e);
  // What plays: the scheduler's own lines start with the effect (main), a trigger's when the scene fires it (from 1). Each:
  // an emitter, from when, until when.
  const sch = f.schedules[0] ?? {}, lines = list => list.filter(s => s?.bEna).flatMap(s => (f.lines[s.TlNo]?.items ?? []).filter(t => t.bEna && D.emitters[t.EmNo])
    .map(t => ({e: D.emitters[t.EmNo], from: (s.StTm ?? 0) + t.StTm, to: t.EdTm < 0 ? Infinity : (s.StTm ?? 0) + t.EdTm})));
  const made = new Map();
  D.plays = (main, fire = []) => {
    const key = `${main}|${fire}`;
    if (!made.has(key)) {
      const l = [...(main ? lines(sch.items ?? []) : []), ...fire.flatMap(n => lines([{...sch.triggers?.[n - 1], bEna: 1, StTm: 0}]))];
      made.set(key, Object.assign(l, {end: Math.max(0, ...l.map(x => x.to + x.e.tail))}));  // (finite: it plays once, as a bell's ring)
    }
    return made.get(key);
  };
  // The order the game draws an effect in: by DwPr (0 to 15; decals without), then as they are made: an emitter's particles
  // as its list has them, then its child emitters'. And which streams come from something that moves: their sprites stay where they were born.
  let no = 0;
  const walk = (e, depth, still) => {
    if (depth > 5) return;
    const held = still && e.still && !e.speed && !e.speedR;
    for (const once of [true, false]) {
      for (const k of e.parts) if ((k.CrTm === 1) === once) { const p = D.particles[k.TgtB]; p.no ??= no++; if (p.stream && !p.stream.bBnP && !(held && p.still)) p.trail = true; }
      for (const k of e.kids) if ((k.CrTm === 1) === once) walk(D.emitters[k.TgtB], depth + 1, held);
    }
  };
  for (const l of [...D.plays(true), ...(sch.triggers ?? []).flatMap((t, i) => D.plays(false, [i + 1]))]) walk(l.e, 0, true);
  const first = p => p.type === PT.DECAL || p.type === PT.RING ? -1 : p.raw.DwPr ?? 1;
  D.particles.filter(p => p.no !== undefined).sort((a, b) => first(a) - first(b) || a.no - b.no).forEach((p, i) => { p.no = i; });
  return D;
}

/** The ages at which an emitter makes something, after `from` and up to `to`: cb(age, number). `full`: how many births it
 *  takes till it has all it may have at once, and `life`, how long they last: till the first of them has ended, what it
 *  would make is left out, but counted. */
function births(e, seed, from, to, cb, full = Infinity, life = 0) {
  const c = e.every;
  if (!c) { if (from < 0) cb(0, 0); return; }
  if (c.n === 1 || c.len <= 0) {  // every `step` frames; the game adds a random share to each interval, here it shifts each birth
    const step = Math.floor(c.v[0] * 10) / 10;
    if (!(step > 0)) { if (from < 0) cb(0, 0); return; }
    const r = e.everyR ? Math.abs(val(e.everyR, 0, 0, 0)) : 0, t = e.everyR?.ran % 3, s = Math.max(0.1, step + (t === 1 ? r / 2 : t === 2 ? -r / 2 : 0));
    const round = full * s < life ? Math.floor(life / s) + 1 : 0;  // (in births)
    for (let n = Math.max(0, Math.floor((from - r) / s)); n * s - r <= to; n++) {
      if (round && n % round >= full) continue;
      const a = n * s + (n && r ? (rnd(seed, 700 + n) - 0.5) * r : 0); if (a > from && a <= to) cb(a, n);
    }
    return;
  }
  // An interval that changes: walked once through its curve, then its last one goes on, or the curve again. (A looped emitter:
  // walked to its loop, then the interval there goes on.)
  const again = c.post === 1 && !e.loop;
  if (!e.walk) {
    e.walk = [0]; const end = e.loop ? e.loop[1] : c.t[c.n - 1];
    for (let t = 0, i = 0; i < 4000; i++) { const s = val(c, t, t, 0); t += s > 0 ? s : 1; if (t >= end) { e.next = t; break; } if (s > 0) e.walk.push(t); }
    e.step = again ? 0 : val(c, lap(e, end), end, 0);
  }
  for (let n = 0; n < e.walk.length; n++) { const a = e.walk[n]; if (a > to) return; if (a > from) cb(a, n); }
  if (again) for (let l = Math.max(1, Math.floor(from / c.len)); l * c.len <= to; l++) e.walk.forEach((w, i) => { const a = l * c.len + w; if (a > from && a <= to) cb(a, l * e.walk.length + i); });
  else if (e.step > 0) for (let i = Math.max(0, Math.ceil((from - e.next) / e.step)); ; i++) { const a = e.next + i * e.step; if (a > to) return; if (a > from) cb(a, e.walk.length + i); }
}

/** Where a new one starts within its emitter's space (out.p), its direction there (out.v) and its speed (out.speed).
 *  `no`: which of the emitter's things it is. GeMT: odd ones go round the shape's points in turn, the others pick; those of its upper half (2, 3, 6, 7) start there, the others in the middle. */
function shape(e, seed, age, no, out) {
  const p = out.p, v = out.v; p[0] = p[1] = p[2] = v[0] = v[1] = v[2] = 0;
  out.speed = 0; if (!e.type) return;
  out.speed = ranged(e.speed, e.type === 5 ? null : e.speedR, age, age, seed, 80, 0); const there = e.method % 4 >= 2, pick = n => e.method % 2 ? no % n : Math.floor(rnd(seed, 81) * n), at = (c, def) => val(c, age, age, def);
  const m = e.turn.some(Boolean) ? matrix([0, 0, 0], e.turn.map(c => at(c, 0)), 2, [1, 1, 1]) : ONE;
  let dir = [0, 1, 0];
  if (e.type === 3) {  // a sphere: its poles count once (methods 4 to 7: no upper one, 4 and 5 no lower one either)
    const first = e.method > 3 ? e.divX : e.divX - 1, n = first + pick(Math.max(1, e.divX * e.divY + 1 - first - (e.method === 4 || e.method === 5 ? 1 : 0)));
    const down = Math.PI * Math.floor(n / e.divX) / e.divY, round = 2 * Math.PI * (n % e.divX) / e.divX, r = at(e.radius, 1);
    dir = [Math.sin(down) * Math.cos(round), Math.cos(down), Math.sin(down) * Math.sin(round)];
    if (there) for (let i = 0; i < 3; i++) p[i] = dir[i] * r;
  } else if (e.type === 4) {  // a cylinder
    const n = pick((e.divY + 1) * e.divX), a = 2 * Math.PI * (n % e.divX) / e.divX, r = at(e.radius, 1), l = at(e.length, 1);
    dir = [Math.cos(a), 0, Math.sin(a)];
    if (there) { p[0] = dir[0] * r; p[1] = Math.floor(n / e.divX) * l / e.divY - l / 2; p[2] = dir[2] * r; }
  } else if (e.type === 5 && e.points?.length) {  // a mesh's points
    const q = e.points[pick(e.points.length)], o = q.slice(0, 3), l = Math.hypot(...o) || 1;
    if (there) { [p[0], p[1], p[2]] = turned(m, o); dir = turned(m, q.slice(3, 6)); } else dir = turned(m, o.map(x => x / l));
  } else if (e.type === 1) {  // a cone along Z
    const a = (2 * rnd(seed, 81) - 1) * at(e.angle, 0), f = 2 * Math.PI * rnd(seed, 83), s = Math.sin(a), r = at(e.inner, 0) + (at(e.outer, 0) - at(e.inner, 0)) * rnd(seed, 82);
    dir = turned(m, [s * Math.sin(f), -s * Math.cos(f), Math.cos(a)]);
    for (let i = 0; i < 3; i++) p[i] = dir[i] * r;
  } else if (e.type === 2) {  // a cone's grid
    const n = e.divX - 1 + pick(e.divY * e.divX + 1), f = 2 * Math.PI * (n % e.divX) / e.divX, a = Math.floor(n / e.divX) / e.divY * at(e.angle, 0), r = at(e.radius, 1);
    dir = turned(m, [Math.sin(a) * Math.cos(f), Math.sin(a) * Math.sin(f), Math.cos(a)]);
    for (let i = 0; i < 3; i++) p[i] = dir[i] * r;
  }
  for (let i = 0; i < 3; i++) v[i] = dir[i];
}

/** How far a thing has been pulled along the world's upright. */
function fall(d, seed, t) {
  const at = a => ranged(d.gra, d.graR, a, a, seed, 85, 0);
  if ((d.gra?.n ?? 1) === 1 && (d.graR?.n ?? 1) === 1) return 0.5 * at(0) * t * t;
  let v = 0, y = 0;
  for (let a = 0; a < t && a < 4000; a++) { const s = Math.min(1, t - a), g = at(a); y += v * s + 0.5 * g * s * s; v += g * s; }
  return y;
}
/** One emitter or particle: what it is (`d`), what made it (`up`) by which entry of its list, when its clock started, for how
 *  long it runs, which one of the entry's (`nth`), and where it set out (`start`: {p, v, dir, frame, made: when, moves: since
 *  when, on: its point of the maker's mesh}). */
class Thing {
  constructor(d, up, item, born, life, seed, nth, start) {
    this.d = d; this.up = up; this.item = item; this.born = born; this.life = life; this.seed = seed; this.nth = nth; this.start = start; this.made = start?.made ?? born;
    this.pace = item && life < Infinity && d.life?.Val > 0 ? d.life.Val / life : 1;  // (a random life runs its whole clock faster or slower: its curves, its way, what it makes)
    this.at = this.colourAt = NaN;
  }
  copy() { const t = new Thing(this.d, this.up?.copy(), this.item, this.born, this.life, this.seed, this.nth, this.start); t.pace = this.pace; return t; }
  ages(T) {
    this.un = Math.max(0, Math.min(T - this.born, this.life)) * this.pace; this.age = lap(this.d, this.un);
  }
  /** Its place at T: M its matrix within the effect, S and R its size and turn with what it takes from its maker. */
  put(T) {
    if (this.at === T) return this;
    this.at = T; this.ages(T);
    const {d, up, item, seed, age, un, start} = this, S = along(d.scl, age, un, seed, 6, 1, [1, 1, 1]), R = along(d.rot, age, un, seed, 3, 0, [0, 0, 0]), P = along(d.pos, age, un, seed, 0, 0, [0, 0, 0]);
    if (item) { R[0] += (item.BIAX ?? 0) * this.nth; R[1] += (item.BIAY ?? 0) * this.nth; R[2] += (item.BIAZ ?? 0) * this.nth; }
    this.lean = [R[0], R[1]];  // its own turn about X and Y
    const moved = Math.max(0, Math.min(T, this.born + this.life) - (start?.moves ?? this.born)) * this.pace, how = up ? item.PICd ?? 0 : -1;
    let frame = null;
    const at = [0, 0, 0], set = o => { o[3] += at[0]; o[7] += at[1]; o[11] += at[2]; return o; };  // (its start and its maker's place come after its own size, turn and place, whatever their order)
    if (start) {
      const k = (d.slow ? sum(d.slow, moved) : moved) + (d.slowR ? sum(d.slowR, moved) * share(d.slowR, seed, 86, un) : 0), f = start.frame;
      if (f) frame = [f[0], f[1], f[2], start.p[0] + start.v[0] * k, f[3], f[4], f[5], start.p[1] + start.v[1] * k, f[6], f[7], f[8], start.p[2] + start.v[2] * k];  // (it stands in axes of its own, set out along Z)
      else for (let i = 0; i < 3; i++) { P[i] += start.v[i] * k; at[i] = start.p[i]; }
    }
    if (how === 2 || how === 3) {  // within its maker, as that is now, or was when it was born
      const U = how === 3 ? up.copy().put(this.made) : up.put(T), own = matrix(P, R, d.order, S, d.steps);
      this.M = mul(U.M, frame ? mul(frame, own) : set(own));
      for (let i = 0; i < 3; i++) { if (item.ICbS) S[i] *= U.S[i]; if (item.ICbR) R[i] += U.R[i]; }
    } else {
      if (how >= 0) {  // on its own, from where its maker was (1: with those of its size, turn and place now that the flags name)
        const U = how === 1 ? up.put(T) : null, B = U && item.ICbP ? U : this.makerThen();
        if (start?.on && B === U) { const q = turned(U.M, start.on); for (let i = 0; i < 3; i++) at[i] += q[i] - start.p[i]; }  // (it stays on its point of the mesh)
        for (let i = 0; i < 3; i++) { at[i] += B.M[i * 4 + 3]; if (U && item.ICbS) S[i] *= U.S[i]; if (U && item.ICbR) R[i] += U.R[i]; }
      }
      const own = matrix(P, R, d.order, S, d.steps);
      this.M = set(frame ? mul(frame, own) : own);
    }
    if (d.gra || d.graR) { const y = fall(d, seed, moved); for (let i = 0; i < 3; i++) this.M[i * 4 + 3] += UP[i] * y; }
    this.S = S; this.R = R;
    return this;
  }
  makerThen() { return this.then ??= this.up.copy().put(this.made); }
  colour(T) {
    if (this.colourAt === T) return this.C;
    this.colourAt = T; this.ages(T);
    const c = colourAt(this.d.col, this.age, this.un, this.seed, 9, [1, 1, 1, 1]), how = this.item?.PICo;
    if (this.up && how) { const u = how === 1 ? this.up.copy().colour(this.made) : this.up.colour(T); for (let i = 0; i < 4; i++) c[i] *= u[i]; }  // its maker's, 1 at its birth, 2 now
    return this.C = c;
  }
}

/** Every particle alive at T of what `plays` (D.plays), in an effect standing at `W` in the world, to `sink(Thing)`. */
export function simulate(D, plays, seed, T, W, sink) {
  within(W);
  const shot = {p: [0, 0, 0], v: [0, 0, 0], speed: 0};
  const run = (E, depth) => {
    const e = E.d, A = T - E.made;
    if (A < 0 || depth > 5) return;
    const end = Math.min(A, E.born + E.life - E.made), r = E.pace;
    // `no`: which of the emitter's things it is; `nth`: which of the entry's.
    const make = (k, age, no, nth, kid) => {
      const key = hash(E.seed, no, k.TgtB * 2 + (kid ? 1 : 0) + 97), d = kid ? D.emitters[k.TgtB] : D.particles[k.TgtB];
      if (k.chance < 100 && Math.floor(rnd(key, 95) * 100) >= k.chance) return;
      // Its life: its maker's, the list's own, or its own, random by its type; one with a loop never ends by itself.
      const l = d.life, own = d.loop || !(l?.Val >= 0) ? Infinity : l.ValR ? Math.max(1, l.Val + l.ValR * (l.Type === 1 ? rnd(key, 90) : l.Type === 2 ? -rnd(key, 90) : 2 * rnd(key, 90) - 1)) : l.Val;
      const life = k.IPbL ? E.life : k.bOvr ? Math.max(1, k.OvrV + (k.OvrR ?? 0) * (2 * rnd(key, 91) - 1)) : own, made = E.made + age, born = made - k.early;  // (StFr: made that old)
      if (T - born > life + (kid ? d.tail : 0)) return;
      const start = {p: [0, 0, 0], v: [0, 0, 0], dir: E.start?.dir, made: kid && k.bStN ? born : made, moves: k.bStN ? born : made}, inside = k.PICd === 2 || k.PICd === 3;  // (a point sends things the way it was sent itself)
      if (e.type) {
        shape(e, key, lap(e, age * r), no, shot);
        const m = E.thenAt === made ? E.thenM : (E.thenAt = made, E.thenM = E.copy().put(made).M);
        if (shot.speed) {  // its way: as long in the world as its speed says
          const w = unit(turned(m, shot.v)), n = Math.hypot(...turned(WORLD, w)) || 1; for (let i = 0; i < 3; i++) w[i] *= shot.speed / n;
          start.v = inside ? undo(m, w) : w;
        }
        start.dir = unit(inside ? shot.v : turned(m, shot.v)); start.p = inside ? shot.p.slice() : turned(m, shot.p);
        if (e.type === 5 && k.PICd === 1 && k.ICbP) start.on = shot.p.slice();
      }
      if (k.LoDr && start.dir?.some(Boolean)) {  // it faces the way it sets out
        const z = start.dir; let x = unit([z[2], 0, -z[0]]); if (!x[0] && !x[2]) x = [1, 0, 0];
        start.frame = [x[0], z[1] * x[2] - z[2] * x[1], z[0], x[1], z[2] * x[0] - z[0] * x[2], z[1], x[2], z[0] * x[1] - z[1] * x[0], z[2]];
      }
      const t = new Thing(d, E, k, born, life, key, nth, start);
      if (kid) run(t, depth + 1); else sink(t);
    };
    const each = (list, kid) => list.forEach(k => {
      if (k.CrTm === 1) {  // once, when the emitter starts; `wait` later, or each that much after the one before
        if (k.wait && k.bGD && k.count < 2) return;
        for (let c = 0; c < k.count; c++) { const at = k.bGD ? c * k.wait : k.wait; if (at <= (k.wait ? A : end)) make(k, at, k.first + c, c, kid); }
        return;
      }
      const d = kid ? D.emitters[k.TgtB] : D.particles[k.TgtB], l = k.IPbL ? E.life : k.bOvr ? k.OvrV + Math.abs(k.OvrR ?? 0) : longest(d.life, d.loop), reach = l + (kid ? d.tail : 0);
      let made = 0;
      births(e, E.seed, reach === Infinity ? -1 : Math.max(-1, (A - reach) * r - 1e-6), end * r, (age, no) => {
        if (l === Infinity && made >= e.most) return;
        const c = Math.floor(ranged(e.per, e.perR, lap(e, age), age, E.seed, 600 + no, 1) + 1e-4);
        for (let i = 0; i < c; i++) { made++; make(k, age / r, e.before + (no * e.again + k.first) * c + i, no * c + i, kid); }
      }, Math.max(1, Math.round((e.most - e.kept) / Math.max(1e-3, val(e.per, 0, 0, 1) * e.odds))), l * r);
    });
    each(e.parts, false); each(e.kids, true);
  };
  plays.forEach((l, i) => { if (T >= l.from) run(new Thing(l.e, null, null, l.from, l.to - l.from, hash(seed, i, 5), 0, null), 0); });
}

/** Texels (of four numbers) a particle takes in the texture the shader reads, and with its trail:
 *  0-2 its matrix's rows, in the world; 3 colour; 4 age, seed, how far it warps, the trail's length; 5 turn, fresnel power;
 *  6 size, a beam's length; 7, 8 the fresnel's colours, or its maker's X and Y axes, or a beam's width; 9-16 its UV sets,
 *  two rows each, and in their fourth numbers: 9, 10 the effect's own scale along X and Y, 11 which picture of a list;
 *  then the trail: TRAIL matrices, from now back to the oldest sprite's birth; or a line's points. (In 5 also a ring's
 *  width, in 6 a line's, and in 7, 8 a disc's measures.) */
export const TEXELS = 17;
export const texels = d => TEXELS + (d.trail ? TRAIL * 3 : d.path ? d.path.points : 0);
const _uvS = [1, 1], _uvO = [0, 0], _c = [1, 1, 1, 1], _M = new Array(12), _U = new Array(12);
const length3 = (m, i) => Math.hypot(m[i], m[i + 4], m[i + 8]) || 1;
const faded = (d, [a, b]) => b > a ? Math.max(0, Math.min(1, (d - a) / (b - a))) : 1;
/** A particle's numbers at T into `out` from `at`. `W`: the effect's matrix in the world, `tint` its colour (then its share of the room's light, and what is left of something fading out), `light`: {sun,
 *  room, eye}, the light where it stands and the camera. */
export function write(t, T, W, tint, light, out, at) {
  within(W);
  const d = t.d, {S, R} = t.put(T), M = mul(W, t.M, _M), c = t.colour(T), {seed, age, un} = t, wx = length3(W, 0), wy = length3(W, 1);
  for (let i = 0; i < 12; i++) out[at + i] = M[i];
  let o = at + 12;
  for (let i = 0; i < 3; i++) out[o + i] = c[i] * tint[i] * (d.shade === undefined ? 1 + (light.sun[i] - 1) * d.sun + light.room[i] * d.room : light.sun[i] === 1 ? 1 : Math.sqrt((light.room[i] * tint[4]) ** 2 + light.sun[i] ** 2 * d.shade));
  out[o + 3] = c[3] * tint[3] * (t.item?.PICo === 2 ? tint[5] ?? 1 : 1);  // (what fades out: its maker does too)
  if (d.near || d.far) { const l = Math.hypot(M[3] - light.eye.x, M[7] - light.eye.y, M[11] - light.eye.z); if (d.near) out[o + 3] *= faded(l, d.near); if (d.far) out[o + 3] *= 1 - faded(l, d.far); }
  o += 4;
  const s = d.stream, back = d.trail ? Math.min(T - t.made, s.CrIL > 0 ? s.CrIL + (s.CrLR ?? 0) : Infinity) : 0;
  out[o] = T - (t.start?.moves ?? t.born); out[o + 1] = seed >>> 9; out[o + 2] = d.warp ? ranged(d.warp[0], d.warp[1], age, un, seed, 60, 0) : 0; out[o + 3] = back; o += 4;
  const f = d.fresnel, b = d.beam, g = d.path;
  out[o] = t.lean[0]; out[o + 1] = t.lean[1]; out[o + 2] = R[2];  // (only what turns to the camera reads this: it takes its maker's turn about Z alone)
  out[o + 3] = f ? ranged(f.power, f.powerR, age, un, seed, 61, 1) : d.ring ? val(d.ring, age, un, 0.5) : 0; o += 4;
  out[o] = S[0] * wx; out[o + 1] = S[1] * wx; out[o + 2] = S[2] * wx; out[o + 3] = b ? ranged(b[0], b[1], age, un, seed, 62, 0) : g ? val(g.wide, age, un, 0) * wx : 0; o += 4;
  if (f) { colourAt(f.side, age, un, seed, 63, _c); for (let i = 0; i < 4; i++) out[o + i] = _c[i]; colourAt(f.face, age, un, seed, 68, _c); for (let i = 0; i < 4; i++) out[o + 4 + i] = _c[i]; }
  else if (b) out[o] = ranged(b[2], b[3], age, un, seed, 64, 0);
  else if (d.disc) d.disc.forEach(([c, r], i) => { out[o + i] = ranged(c, r, age, un, seed, 70 + i, 0); });
  else if (s?.SBDT && t.up) {  // sprites lying in their emitter's axes (3, 4: without the effect's own size), with the third axis's length and side
    const m = mul(W, t.up.M, _U), bare = s.SBDT > 2, x = bare ? wx : 1, y = bare ? wy : 1, z = bare ? length3(W, 2) : 1;
    const side = Math.sign(m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8])) || 1;
    out[o] = m[0] / x; out[o + 1] = m[4] / x; out[o + 2] = m[8] / x; out[o + 3] = side * (length3(m, 2) / z) / (length3(m, 0) / x * length3(m, 1) / y);
    out[o + 4] = m[1] / y; out[o + 5] = m[5] / y; out[o + 6] = m[9] / y;
  }
  o += 8;
  for (let i = 0; i < 4; i++) {  // a set's UVs: turned about the texture's middle, then scaled, then scrolled
    const u = d.uv[i], q = o + i * 8, k = 20 + i * 8;
    let cs = 1, sn = 0; _uvS[0] = _uvS[1] = 1; _uvO[0] = _uvO[1] = 0;
    if (u) {
      for (let a = 0; a < 2; a++) { if (u.scale) _uvS[a] = ranged(u.scale.base[a], u.scale.ran[a], age, un, seed, k + u.scale.dice[a], 1); if (u.scroll) _uvO[a] = ranged(u.scroll.base[a], u.scroll.ran[a], age, un, seed, k + 2 + u.scroll.dice[a], 0); }
      const r = u.turn || u.turnR ? ranged(u.turn, u.turnR, age, un, seed, k + 4, 0) : 0; cs = Math.cos(r); sn = Math.sin(r);
    }
    for (let a = 0; a < 2; a++) if (Math.abs(_uvO[a]) > 100) _uvO[a] = Math.sign(_uvO[a]) * 100 + _uvO[a] % 2;  // (the same place of a repeating or mirrored texture: after hours a float has few digits left)
    out[q] = cs * _uvS[0]; out[q + 1] = -sn * _uvS[0]; out[q + 2] = _uvO[0] + 0.5; out[q + 4] = sn * _uvS[1]; out[q + 5] = cs * _uvS[1]; out[q + 6] = _uvO[1] + 0.5;
  }
  out[o + 3] = wx; out[o + 7] = wy;
  const pic = d.flip ? Math.trunc(ranged(d.flip[0], d.flip[1], age, un, seed, 66, 0)) : 0; out[o + 11] = d.flip ? (pic % d.flip[2] + d.flip[2]) % d.flip[2] : 0;
  o += 32;
  if (d.trail) for (let k = 0; k < TRAIL; k++) { const m = k ? mul(W, t.copy().put(T - back * k / (TRAIL - 1)).M, _U) : M; for (let i = 0; i < 12; i++) out[o + k * 12 + i] = m[i]; }
  // A line of points: straight along one of its axes, or where it was, 60 times a second back.
  if (g) {
    const axis = d.raw.RBDT === 0 ? 0 : d.raw.RBDT === 1 ? 1 : 2, len = g.trail ? 0 : ranged(g.len[0], g.len[1], age, un, seed, 62, 0);
    for (let k = 0; k < g.points; k++) {
      const m = g.trail && k ? mul(W, t.copy().put(Math.max(t.made, T - k / 2)).M, _U) : M;
      for (let i = 0; i < 3; i++) out[o + k * 4 + i] = m[i * 4 + 3] + m[i * 4 + axis] * len * k / (g.points - 1);
    }
  }
}
