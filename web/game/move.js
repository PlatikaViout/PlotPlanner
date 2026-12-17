// What moves in an item, and moving it, as the game does it: parts that turn, swing, bob and swim by themselves, the hands of
// a clock, what a timeline moves (always, or when the item is switched), the lights and glows it fades, and doors. All of it
// stands in the item's scene file (.sgb), see docs/FORMATS.md, "Moving parts".
//
//   itemMoves()  reads it: plain data the builder puts in the item's model
//   Mover        plays it on the model's nodes, a frame at a time
//
// Times in the files are frames, 30 a second. Quaternions [x, y, z, w], as three.js has them.

import {instances, timelines} from './switch.js';
import {eulerToQuat} from './sgb.js';

const FPS = 30, TAU = Math.PI * 2, HEAD = 0x14;
const GROUP = 6, RANGE = 58, PATH = 0x41;  // layer instance types: a group, a door's range, a path
const SPIN = 2, CLOCK = 4, SWAY = 5, DOOR = 1;  // controllers (6, pulsing colours, isn't read: garden items, the Gold Saucer's machines, the Senor Sabotender Trophies)
const view = d => new DataView(d.buffer, d.byteOffset, d.byteLength);
const clamp = x => Math.min(1, Math.max(0, x));
const mul = ([ax, ay, az, aw], [bx, by, bz, bw]) => [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
const about = (axis, a) => { const q = [0, 0, 0, Math.cos(a / 2)]; q[axis] = Math.sin(a / 2); return q; };
const turned = ([x, y, z, w], [a, b, c]) => { const p = 2 * (y * c - z * b), q = 2 * (z * a - x * c), r = 2 * (x * b - y * a); return [a + w * p + y * r - z * q, b + w * q + z * p - x * r, c + w * r + x * q - y * p]; };

// ---------- Reading ----------

const short = x => +x.toPrecision(7);

/** A curve (TMFC): the keys of a timeline's command per channel, [frame, value, slope before, slope after, 1 if straight]:
 *  {0-2: position, 3-5: turn (degrees), 7-9: scale}. Entries (16 bytes: the channel in the low 6 bits of the u16 at 4, then
 *  where its keys are and how many), keys of 24 bytes; the file may end before the last one's slopes. */
function curveAt(d, o) {
  const v = view(d), at = o + 12 + v.getInt32(o + 12, true), out = {};
  for (let i = 0; i < v.getInt32(o + 16, true); i++) {
    const e = at + i * 16, n = v.getInt32(e + 12, true), keys = e + v.getInt32(e + 8, true), f = q => q + 4 <= d.length ? short(v.getFloat32(q, true)) : 0;
    out[v.getUint16(e + 4, true) & 63] = Array.from({length: n}, (_, k) => { const q = keys + k * 24, last = k === n - 1; return [f(q + 4), f(q + 12), f(q + 16), last ? 0 : f(q + 20), v.getInt32(q, true) ? 1 : 0]; });
  }
  return out;
}

/** An instance's own place in its group. */
function placeOf(v, {at}) {
  const three = o => [0, 4, 8].map(k => short(v.getFloat32(at + o + k, true)));
  return {t: three(12), r: eulerToQuat(...three(24)).map(short), s: three(36)};
}

/** A timeline's command as this module plays it, or null for one that moves and fades nothing. */
function clip(d, [at, , who, cmd, w, curve]) {
  const a = w[2] ?? 0, b = n => a >>> n * 8 & 255, c = {at, who, len: w[0] & 0xFFFF}, way = () => { const p = [b(1), b(2), b(3)]; return p.slice(0, (p.indexOf(0) + 4) % 4); };
  const num = new DataView(Uint32Array.from(w).buffer), f = i => short(num.getFloat32(i * 4, true));
  if (cmd === 'C013' && curve !== undefined) {
    const ch = curveAt(d, curve), pick = (bit, from) => w[3] & bit ? [0, 1, 2].map(i => ch[from + i] ?? []) : undefined;
    return {do: 'curve', ...c, pos: pick(1, 0), rot: pick(2, 3), scale: pick(4, 7)};
  }
  if (cmd === 'C018') return {do: 'place', ...c, t: [f(2), f(3), f(4)], r: eulerToQuat(f(5), f(6), f(7)).map(short)};
  if (cmd === 'C109' || cmd === 'C110') return {do: cmd === 'C109' ? 'light' : 'glow', ...c, up: !!b(0), once: cmd === 'C109' && !!b(1), now: !!b(cmd === 'C109' ? 2 : 1)};
  if (cmd === 'C138') {  // starts and stops the controllers of the group it is bound to, else of its own
    const out = {do: 'drive', ...c}, run = (x, soft) => ({run: x, soft});
    if (w[4] & 255 && (w[5] === 1 || w[5] === 2)) out.spin = run(w[5] === 1, !!(w[4] >>> 8 & 255));
    if (w[8] >>> 8 & 255) out.sway = run(w[9] !== 1 && w[9] !== 3, w[9] !== 2 && w[9] !== 3);
    return out.spin || out.sway ? out : null;
  }
  if (cmd === 'C082' || cmd === 'C133') return {do: cmd === 'C082' ? 'play' : 'stop', ...c, line: b(0), way: way()};
  if (cmd === 'C084') return {do: 'last', ...c, line: b(0)};  // a repeating one ends with this round
  if (cmd === 'C160') return {do: 'slot', ...c, slot: a};      // plays that slot of every group in it
  return null;
}

/** The controllers of a scene file, into `g`: one of those that move, the first (0x708D07 in the game), as {spin, sway,
 *  clock, door}. */
function controller(d, all, g) {
  const v = view(d), i32 = o => v.getInt32(o, true), f32 = o => short(v.getFloat32(o, true)), A = HEAD + i32(HEAD + 32), list = A + 0x24 + i32(A + 0x24);
  const id = b => b ? all.find(i => (i.id & 255) === b)?.id : undefined;
  for (let k = 0; k < i32(A + 0x28); k++) {
    const e = list + i32(list + k * 4), type = i32(e);
    if (!d[e + 4] || type < 1 || type > 5) continue;
    if (type === SPIN) {  // (+0x21: an effect that turns along)
      const ids = [id(d[e + 0x10]), d[e + 0x21] ? id(d[e + 0x20]) : undefined].filter(x => x !== undefined);
      if (ids.length) g.spin = {ids, axis: i32(e + 0x14), time: short(f32(e + 0x18) / FPS), ramp: short(f32(e + 0x1C) / FPS)};
    } else if (type === CLOCK) g.clock = {hour: id(d[e + 0x10]), minute: id(d[e + 0x11])};
    else if (type === SWAY) {
      const from = e + i32(e + 0x10), want = [...d.subarray(from, from + i32(e + 0x14))], ids = all.filter(i => want.includes(i.id & 255)).map(i => i.id), sway = {ids, loop: d[e + 0x18] !== 0};
      for (const [key, o] of [['move', 0x20], ['turn', 0x24], ['scale', 0x28]]) {
        const p = e + i32(e + o), time = q => Math.floor(i32(q) * 1000 / FPS) / 1000;
        if (d[p]) sway[key] = {to: [4, 8, 12].map(q => f32(p + q)), random: f32(p + 0x10), time: time(p + 0x14), ramp: time(p + 0x18), curve: i32(p + 0x1C), mode: i32(p + 0x20)};
      }
      if (ids.length && (sway.move || sway.turn || sway.scale)) g.sway = sway;
    } else if (type === DOOR) {
      const leaves = [0x10, 0x11, 0x26, 0x27].map(o => id(d[e + o]) ?? null), range = all.find(i => i.type === RANGE), path = i => all.find(x => x.id === leaves[i])?.path, axis = i32(e + 0x2C);
      if (range) g.door = {leaves, kind: i32(e + 0x14), time: short(f32(e + 0x18) / FPS), angle: f32(e + 0x1C), distance: f32(e + 0x20), ease: i32(e + 0x28), axis: axis === 0 || axis === 2 ? axis : 1,
        same: axis === 2 && !!path(0) && path(0) === path(1), range: placeOf(v, range)};
    }
    return;
  }
}

/** Where a group in it swims along a path by itself (the Eastern Indoor Pond's fish), or undefined. `i`: its instance. */
function swimOf(d, all, i) {
  const v = view(d), i32 = o => v.getInt32(o, true), way = i32(i.at + 0x48) && i32(i.at + 0x4C) ? all.find(p => p.type === PATH && p.id === i32(i.at + 0x48)) : null;
  if (!way) return;
  const S = i.at + i32(i.at + 0x4C), f = o => [0, 4, 8].map(k => v.getFloat32(o + k, true)), list = way.at + i32(way.at + 0x30), q = eulerToQuat(...f(way.at + 24)), s = f(way.at + 36), t = f(way.at + 12);
  if (!(i32(S) & ~2) || !d[S + 4] || !d[S + 8] || !d[way.at + 0x40]) return;  // (by itself, round and round: all there are)
  return {time: Math.floor(v.getUint16(S + 6, true) * 1000 / FPS) / 1000, points: Array.from({length: v.getUint16(way.at + 0x34, true)}, (_, k) => turned(q, f(list + 16 * k).map((x, a) => x * s[a])).map((x, a) => short(x + t[a])))};
}

/** What moves in a scene file: {groups: the file's own and the groups in it, each with what moves its parts (below), parts:
 *  the keys of the parts something moves or fades ("3/1": part 1 of group 3), touched: whether the switch moves something,
 *  opens: whether it opens something that stays open, a lid, a door, a wing}, or null. `switched`: it has a switch
 *  (switch.js): the timelines of its two states count too.
 *
 *  A group: {at: its key ('' the item's own), dark: its lights and glows start off,
 *    spin: {ids, axis, time: seconds a turn (negative: the other way), ramp: seconds to start and stop softly, on},
 *    sway: {ids, loop, move, turn, scale: {to, random, time: seconds one way, ramp, curve, mode}, on}, clock: {hour, minute},
 *    swims: {id of a group in it: {time, points}}, door: {leaves, kind, time, angle, distance, ease, axis, same, range},
 *    slots: its timelines by the switch, as placed and switched, lines: [{id, auto, loop, len, clips}]}. */
export async function itemMoves(repo, path, switched = false) {
  const groups = [], byKey = new Map(), places = new Map();
  const read = async (file, at, inst, depth) => {
    const d = await repo.read(file), v = view(d), all = instances(d), set = HEAD + v.getInt32(HEAD + 32, true);
    const g = {at, dark: d[HEAD + v.getInt32(HEAD + 44, true) + 0x34] !== 0 || undefined, slots: [...d.subarray(set + 5, set + 21)], kids: [], used: new Set(),
      lines: timelines(d).map(({id, auto, loop, length, steps}) => ({id, auto, loop, len: Math.max(length, ...steps.map(s => s[0] + (s[4][0] & 0xFFFF))), clips: steps.map(s => clip(d, s)).filter(Boolean)}))};
    controller(d, all, g);
    // (A group in another starts its controllers as its place there says.)
    for (const k of ['spin', 'sway']) if (g[k]) g[k].on = !inst || (k === 'spin' ? inst.v.getInt32(inst.at + 0x40, true) === 1 : inst.v.getInt32(inst.at + 0x54, true) === 0);
    groups.push(g); byKey.set(at, g);
    for (const i of all) places.set(`${at && at + '/'}${i.id}`, placeOf(v, i));
    if (depth < 4) for (const i of all) if (i.type === GROUP && i.path) {
      const key = `${at && at + '/'}${i.id}`, swim = swimOf(d, all, i);
      if (swim) (g.swims ??= {})[i.id] = swim;
      await read(i.path, key, {v, at: i.at}, depth + 1).then(() => g.kids.push(key)).catch(() => {});
    }
  };
  await read(path, '', null, 0);
  // Only the timelines something plays: those that play by themselves, the switch's two, and what these play.
  const driven = new Set();
  const play = (g, id, why) => {
    const line = g?.lines.find(l => l.id === id);
    if (!line || g.used.has(line)) return;
    g.used.add(line);
    for (const c of line.clips) {
      const to = (c.way ?? []).reduce((k, i) => k && byKey.get(`${k.at && k.at + '/'}${i}`), g);
      if (c.do === 'play') play(to, c.line);
      if (c.do === 'slot') { const go = k => { for (const key of k.kids) { const n = byKey.get(key); play(n, n.slots[c.slot]); go(n); } }; go(g); }
      if (c.do === 'drive') driven.add(byKey.get(`${g.at && g.at + '/'}${c.who}`) ?? g);
    }
  };
  for (const g of groups) for (const l of g.lines) if (l.auto) play(g, l.id);
  if (switched) for (const i of [0, 1]) play(groups[0], groups[0].slots[i]);
  const parts = new Set(), moves = new Set(['curve', 'place']), fades = new Set(['light', 'glow']);
  let found = false, touched = switched && driven.size > 0;
  for (const g of groups) {
    const put = id => { if (id !== undefined && id !== null) { parts.add(`${g.at && g.at + '/'}${id}`); found = true; } };
    for (const k of ['spin', 'sway']) if (g[k] && !g[k].on && !driven.has(g)) delete g[k];  // (never started: the Imitation Vault's wheel)
    g.lines = g.lines.filter(l => g.used.has(l) && l.clips.length);
    for (const l of g.lines) for (const c of l.clips) { if (moves.has(c.do) || fades.has(c.do)) put(c.who); if (moves.has(c.do) && !l.auto) touched ||= switched; }
    for (const id of [...g.spin?.ids ?? [], ...g.sway?.ids ?? [], g.clock?.hour, g.clock?.minute, ...Object.keys(g.swims ?? {}), ...g.door?.leaves ?? []]) put(id);
    delete g.kids; delete g.used;
    if (!g.at && switched) g.slots = g.slots.slice(0, 2); else if (!groups.some(x => x.lines.some(l => l.clips.some(c => c.do === 'slot')))) delete g.slots;
  }
  return found ? {groups, parts, touched, opens: touched && opens(groups, parts, places)} : null;
}
/** Whether a part rests more than 45 degrees from where it was once the item is switched. */
function opens(groups, parts, places) {
  const nowhere = {set() {}}, m = new Mover({groups}, new Map([...parts].map(k => [k, {userData: {rest: places.get(k)}, position: nowhere, quaternion: nowhere, scale: nowhere}])));
  const turns = slot => { m.start(slot); return m.all.flatMap(g => [...g.parts.values()].map(p => p.r)); }, placed = turns(0), moving = new Set(m.restless());
  return turns(1).some((r, i) => Math.abs(r.reduce((s, x, k) => s + x * placed[i][k], 0)) < Math.cos(Math.PI / 8)) && !moving.size && !m.lively;
}

// ---------- Playing ----------

/** The Eorzean time of day in seconds (0 to 86400) at a moment (ms): an hour there is 175 s. */
export const eorzea = (ms = Date.now()) => ms / 1000 * (3600 / 175) % 86400;

/** The game's easing (a cube's), `by` how much of it: at both ends, or (`one`) at one, the end for by > 0, the start for by < 0. */
function ease(x, by, one = false) {
  const c = clamp(x), p3 = a => Math.abs(a) ** 3;
  const f = one ? (by > 0 ? 1 - p3(c - 1) : c ** 3) : by > 0 ? (c < 0.5 ? p3(2 * c) / 2 : 1 - p3(2 * c - 2) / 2) : (c < 0.5 ? (1 - p3(2 * c - 1)) / 2 : 0.5 + p3(2 * c - 1) / 2);
  return x + Math.abs(by) * (f - x);
}
/** How far a swing is, 0 to 1, from how far it is on this way: evenly, slow at both ends, slow to start, slow to end. */
const swung = (kind, p, back) => { const t = back ? 1 - p : p; return kind === 1 ? ease(t, 1) : kind === 2 ? ease(t, back ? 1 : -1, true) : kind === 3 ? ease(t, back ? -1 : 1, true) : t; };
/** How far open a door is, `t` (0 to 1) of its time on: kind 2 evenly, 3 and 4 slow at one end (`again`: it opens again
 *  before it was shut), the others at both. */
function opened(kind, t, closing, again) {
  const s = again ? -1 : 1;
  return kind === 2 ? t : kind === 3 ? ease(t, (closing ? 0.75 : -0.75) * s, true) : kind === 4 ? ease(t, (closing ? -0.75 : 0.75) * s, true) : ease(t, 0.75);
}
/** A curve's value at frame t: a cubic between two keys, the first's before them and the last's after. */
function valueAt(keys, t, none) {
  const n = keys.length;
  if (!n) return none;
  if (t < keys[0][0]) return keys[0][1];
  if (t >= keys[n - 1][0]) return keys[n - 1][1];
  let i = n - 1; while (keys[i][0] > t) i--;
  const a = keys[i], b = keys[i + 1], dt = t - a[0], s = dt / (b[0] - a[0]), r = s - 1;
  return a[4] ? a[1] + (b[1] - a[1]) * s : a[1] + dt * r * (r * a[3] + s * b[2]) + (2 * r - 1) * s * s * (a[1] - b[1]);
}

/** The way through a ring of points (the last is the first again): even speed over the straight distances between them, on
 *  cubic pieces whose slopes are smoothed once. swimAt(way, 0 to 1): {t: the place, r: the turn, head first}. */
function ring({points: p}) {
  const n = p.length, sub = (a, b) => a.map((x, i) => x - b[i]), unit = a => { const l = Math.hypot(...a); return l < 4e-4 ? [0, 0, 0] : a.map(x => x / l); };
  const len = p.slice(1).map((x, i) => Math.hypot(...sub(x, p[i]))), next = i => i >= n - 2 ? 0 : i + 1;
  const m = p.map((x, i) => i < n - 1 ? unit(sub(unit(sub(p[next(i)], x)), unit(sub(p[i ? i - 1 : n - 2], x)))) : null); m[n - 1] = m[0];
  const slope = m.map((x, i) => {
    if (!i || i === n - 1) return m[0];
    const w = len[i - 1] + len[i], after = k => (3 * (p[next(i)][k] - p[i][k]) / len[i] - m[next(i)][k]) / 2, before = k => (3 * (p[i][k] - p[i - 1][k]) / len[i - 1] - m[i - 1][k]) / 2;
    return [0, 1, 2].map(k => (after(k) * len[i - 1] + before(k) * len[i]) / w);
  });
  return {p, len, slope, total: len.reduce((a, b) => a + b, 0)};
}
function swimAt(c, part) {
  let i = 0, d = part * c.total; while (i < c.len.length - 1 && d > c.len[i]) d -= c.len[i++];
  const at = (i, t) => { const t2 = t * t, t3 = t2 * t, L = c.len[i]; return c.p[i].map((x, k) => x * (2 * t3 - 3 * t2 + 1) + c.p[i + 1][k] * (3 * t2 - 2 * t3) + c.slope[i][k] * L * (t3 - 2 * t2 + t) + c.slope[i + 1][k] * L * (t3 - t2)); };
  const u = Math.min(d / c.len[i], 1), here = at(i, u), e = u + 0.005, ahead = e <= 1 ? at(i, e) : i + 1 < c.len.length ? at(i + 1, e - 1) : null;
  const dir = ahead ? ahead.map((x, k) => x - here[k]) : c.slope[c.slope.length - 1];
  return {t: here, r: about(1, Math.atan2(dir[0], dir[2]))};
}

/** A timeline that plays. Its commands act in pieces of at most a frame; one that takes a while (a curve, a fade) is set once
 *  more exactly at its end, and its part stays so. */
class Run {
  constructor(group, line) { Object.assign(this, {group, line, t: 0, first: true, done: false, last: false, notes: new Map(), begun: new Set()}); }
  /** It repeats for ever (until something ends it). */
  get endless() { return this.line.loop && this.line.len > 0 && !this.last; }
  note(c) { let n = this.notes.get(c); if (!n) this.notes.set(c, n = {}); return n; }
  begin() {
    for (const c of this.line.clips) {  // what is to fade in is dark from the start on, what is to fade out full
      const p = this.group.part(c.who); if (!p || (c.do !== 'light' && c.do !== 'glow')) continue;
      if (c.now && !c.once) this.note(c).from = p[c.do]; else this.group.fade(p, c.do, c.do === 'glow' ? 1 : +!c.up);
    }
    this.fire(c => c.at <= 0);
  }
  fire(which) { for (const c of this.line.clips) if (which(c)) { this.begun.add(c); this.act(c); } }
  act(c) {
    const g = this.group, p = g.part(c.who), to = () => c.way.reduce((k, i) => k?.groups.get(i), g);
    if (c.do === 'place') { if (p) { p.t = c.t; p.r = c.r; g.moved(p, this); } }
    else if (c.do === 'light' || c.do === 'glow') { if (p) { if (c.now) this.note(c).from = p[c.do]; if (c.do === 'light' || !c.now) this.set(c, 0); } }
    else if (c.do === 'play') to()?.play(c.line);
    else if (c.do === 'stop') to()?.stop(c.line);
    else if (c.do === 'last') { const r = g.runs.get(c.line); if (r) { r.last = true; g.top.stamp++; } }
    else if (c.do === 'slot') { const go = k => { for (const n of k.groups.values()) { n.play(n.data.slots?.[c.slot]); go(n); } }; go(g); }
    else if (c.do === 'drive') { const k = g.groups.get(c.who) ?? g; if (c.spin) k.drive('spin', c.spin); if (c.sway) k.drive('sway', c.sway); }
  }
  /** One that takes a while, `t` frames after its start. */
  set(c, t) {
    const g = this.group, p = g.part(c.who); if (!p) return;
    if (c.do === 'curve') {
      const at = (keys, none) => keys.map(k => valueAt(k, t, none));
      if (c.pos) p.t = at(c.pos, 0);
      if (c.rot) p.r = eulerToQuat(...at(c.rot, 0).map(x => x * Math.PI / 180));
      if (c.scale) p.s = at(c.scale, 1).map(x => Math.abs(x) < 0.001 ? 0.001 : x);
      g.moved(p, this);
    } else if (c.do === 'light' || c.do === 'glow') {
      const k = c.once ? 1 : c.len > 0 ? clamp(t / c.len) : 1, from = this.note(c).from ?? (c.do === 'light' ? 1 : 0);
      g.fade(p, c.do, c.do === 'glow' && c.len === 1 ? +c.up : c.now ? from + ((c.up ? 1 : 0) - from) * k : c.up ? k : 1 - k);
    }
  }
  step(frames) {
    if (this.done) return;
    const L = this.line.len, clips = this.line.clips, takes = c => c.do === 'curve' || c.do === 'light' || c.do === 'glow';
    let left = this.first ? 0 : frames; this.first = false;
    if (left > L && L > 0) left = this.endless ? left % L + L : Math.min(left, 2 * L);  // (the page was away for a while: whole rounds change nothing)
    while (left > 0 && !this.done) {
      let d = Math.min(1, left), from = this.t; left -= d; this.t += d;
      if (this.t >= L) {  // to the very end first; what is left goes on in the next round
        if (!this.endless) { this.t = L; this.done = true; }
        else if (from < L) { left += this.t - L; this.t = L; }
        else { this.t -= L; from = 0; this.fire(c => c.at <= 0); }
      }
      const past = x => x > from && x <= this.t;
      for (const c of clips) if (takes(c) && past(c.at + c.len)) this.set(c, c.len);
      this.fire(c => c.at > 0 && past(c.at));
    }
    for (const c of clips) if (takes(c) && this.t >= c.at && this.t < c.at + c.len) this.set(c, this.t - c.at);
    if (this.done) this.group.over(this);
  }
  /** Stopped: what has begun goes to its end at once. */
  halt() { this.done = true; for (const c of this.line.clips) if (this.begun.has(c) && this.t < c.at + c.len) this.set(c, c.len); this.group.over(this); }
}

/** A part as it is now: {node, rest: {t, r, s} its place in the file, t, r, s, light, glow}. */
class Group {
  constructor(top, data, parts) {
    Object.assign(this, {top, data, runs: new Map(), groups: new Map(), parts: new Map(), dark: data.dark});
    for (const [key, node] of parts) { const cut = key.lastIndexOf('/'); if (key.slice(0, Math.max(cut, 0)) === data.at) this.parts.set(+key.slice(cut + 1), {node, rest: node.userData.rest}); }
    this.fading = new Set(data.lines.flatMap(l => l.clips.filter(c => c.do === 'light' || c.do === 'glow').map(c => c.who)));
    for (const id of data.door?.leaves ?? []) if (this.part(id)) { this.frame ??= this.part(id).node.parent; this.part(id).node.userData.door = true; }
    this.swims = Object.entries(data.swims ?? {}).map(([id, w]) => ({id: +id, time: w.time, way: ring(w), at: 0}));
  }
  part(id) { return this.parts.get(id); }
  all() { return [this, ...[...this.groups.values()].flatMap(g => g.all())]; }
  /** As the file has it, its controllers started (or not). */
  reset() {
    for (const p of this.parts.values()) { Object.assign(p, {t: p.rest.t, r: p.rest.r, s: p.rest.s, light: this.dark ? 0 : 1, glow: this.dark ? 0 : 1}); this.top.dirty.add(p); }
    this.runs.clear(); this.spin = this.sway = this.door = null;
    if (this.data.spin) this.spin = {run: false, rise: 0, angle: 0};
    if (this.data.sway) this.sway = {run: false, timers: ['move', 'turn', 'scale'].filter(k => this.data.sway[k]).map(k => ({k, d: this.data.sway[k], run: false, ramp: 0, back: false, other: false, p: 0, goal: this.goal(this.data.sway[k])}))};
    if (this.data.door) this.door = {t: 0, opening: false, again: false, open: 0};
    for (const s of this.swims) s.at = 0;
    for (const k of ['spin', 'sway']) if (this.data[k]?.on) this.drive(k, {run: true});
  }
  moved(p, by) { this.top.dirty.add(p); if (by && !by.endless) this.top.finite.add(p.node); }
  fade(p, what, x) { if (what === 'glow') x = Math.floor(clamp(x) * 255 + 0.5) / 255; if (p[what] !== x) { p[what] = x; this.top.faded.add(p); } }
  // ---- timelines
  play(id) {  // (from its first frame; one that plays starts over)
    const line = id && this.data.lines.find(l => l.id === id), old = this.runs.get(id);
    if (!line) return;
    if (old?.last) old.halt(); else if (old) old.done = true;
    const r = new Run(this, line); this.runs.delete(id); this.runs.set(id, r); this.top.stamp++; r.begin();
  }
  stop(id) { this.runs.get(id)?.halt(); }
  over(r) { if (this.runs.get(r.line.id) === r) { this.runs.delete(r.line.id); this.top.stamp++; } }
  start() { for (const g of this.groups.values()) g.start(); for (const l of this.data.lines) if (l.auto) this.play(l.id); }
  // ---- controllers
  drive(kind, {run, soft}) {
    const c = this[kind], d = this.data[kind]; if (!c) return;
    soft &&= !this.top.settling; this.top.stamp++;
    if (kind === 'spin') {
      c.run = run; c.rise = run !== !!soft ? d.ramp : 0;
      if (!soft) { c.angle = 0; for (const id of d.ids) { const p = this.part(id); if (p) { p.r = p.rest.r; this.moved(p); } } }
      return;
    }
    c.run = run;
    for (const t of c.timers) {
      if (!soft) Object.assign(t, {run, ramp: 0, easing: false, back: false, other: false, p: 0});
      else if (t.run !== run) Object.assign(t, {run: run || t.d.ramp > 0, ramp: 0, easing: t.d.ramp > 0});
    }
    if (!soft) for (const id of d.ids) { const p = this.part(id); if (p) { Object.assign(p, {t: p.rest.t, r: p.rest.r, s: p.rest.s}); this.moved(p); } }
  }
  /** Where a swing goes: its goal, less (where the file says so) a random part of it. */
  goal({to, random}) { return to.map(x => { const n = Math.trunc(x * random * 1000); return n > 0 ? x - Math.floor(Math.random() * n) / 1000 : x; }); }
  turn(c, d, dt) {
    let k = 1;
    if (c.run) { if (d.ramp > c.rise) { c.rise = Math.min(c.rise + dt, d.ramp); k = c.rise / d.ramp; } }
    else { c.rise = Math.max(0, c.rise - dt); k = c.rise / d.ramp; if (!c.rise) this.top.stamp++; }
    c.angle = (c.angle + TAU * dt * k / d.time) % TAU;
    for (const id of d.ids) { const p = this.part(id); if (p) { p.r = mul(p.rest.r, about(d.axis, c.angle)); this.moved(p); } }
  }
  swing(c, d, dt) {
    for (const t of c.timers) if (t.run) {
      let step = dt;
      if (t.easing) {
        t.ramp += dt; const k = clamp(t.ramp / t.d.ramp); step *= c.run ? k : 1 - k;
        if (t.ramp > t.d.ramp) { t.easing = false; if (!c.run) { t.run = false; this.top.stamp++; continue; } }
      }
      t.p += step / t.d.time;
      for (let i = Math.min(Math.floor(t.p), 8); t.run && t.p > 1 && i-- > 0;) {  // there; back; then, with mode 2, the other way
        t.p -= 1;
        if (t.d.mode === 1 || t.d.mode === 2) { t.back = !t.back; if (t.back) continue; if (t.d.mode === 2) { t.other = !t.other; if (t.other) { t.goal = this.goal(t.d); continue; } } }
        if (d.loop) t.goal = this.goal(t.d); else { t.p = 1; t.back = t.d.mode > 0; t.run = false; this.top.stamp++; }
      }
      t.p = Math.min(t.p, 1);
      const f = swung(t.d.curve, t.p, t.back), one = t.k === 'scale' ? 1 : 0, sign = t.other ? -1 : 1, x = t.goal.map(y => sign * (one + (y - one) * f));
      for (const id of d.ids) {
        const p = this.part(id); if (!p) continue;
        if (t.k === 'move') p.t = p.rest.t.map((b, i) => b + x[i]); else if (t.k === 'turn') p.r = mul(p.rest.r, eulerToQuat(...x)); else p.s = p.rest.s.map((b, i) => b * x[i]);
        this.moved(p);
      }
    }
  }
  clock({hour, minute}, day) {
    const h = Math.floor(day / 3600), m = Math.floor(day % 3600 / 60), s = day % 60, hand = (id, part) => { const p = this.part(id); if (p) { p.r = mul(p.rest.r, about(2, -part * TAU)); this.moved(p); } };
    hand(hour, h / 12 + m / 720); hand(minute, m / 60 + s / 3600);  // (the hour hand goes on once a minute)
  }
  /** A door: it opens for whoever comes near, all the way, and shuts behind them. */
  doorStep(c, d, dt, near) {
    const was = c.t, at = near(d.range, this.frame);
    if (at && d.ease >= 3 && !c.opening && c.t > 0) c.again = true;
    if (at) c.opening = true;
    c.t = clamp(c.t + (c.opening ? dt : -dt) / d.time);
    if (c.t === was) { if (!at) c.opening = false; if (c.t === 0 || c.t === 1) c.again = false; return; }
    c.open = opened(d.ease, c.t, !c.opening, c.again);
    if (c.t === 1) { c.again = false; if (!at) c.opening = false; }
    d.leaves.forEach((id, i) => {
      const p = this.part(id), second = i & 1; if (!p) return;
      if (d.kind === 0) p.r = mul(p.rest.r, about(d.axis, (second && !d.same ? -1 : 1) * d.angle * c.open));
      else p.t = p.rest.t.map((x, k) => d.kind === 1 && k === 0 ? x + (second ? 1 : -1) * d.distance * c.open : d.kind === 2 && k === 1 ? x + d.distance * c.open : x);
      this.moved(p); this.top.finite.add(p.node);
    });
  }
  step(dt, day, near, still) {
    const D = this.data;
    for (const r of [...this.runs.values()])
      if (!still || !r.line.loop || !r.line.len) r.step(dt * FPS);
      else if (r.last) r.halt();  // (it would play its round to the end)
    if (this.spin && (this.spin.run || this.spin.rise > 0) && !still) this.turn(this.spin, D.spin, dt);
    if (this.sway && !still) this.swing(this.sway, D.sway, dt);
    if (D.clock) this.clock(D.clock, day);
    if (!still) for (const s of this.swims) { s.at = (s.at + dt) % s.time; const p = this.part(s.id); if (p) { Object.assign(p, swimAt(s.way, s.at / s.time)); this.moved(p); } }
    if (this.door) this.doorStep(this.door, D.door, dt, near);
    for (const g of this.groups.values()) g.step(dt, day, near, still);
  }
  /** The nodes that something moves without end, now. `clocks`: a clock's hands instead. */
  restless(out, clocks = false) {
    const D = this.data, put = id => { const p = this.part(id); if (p) out.add(p.node); };
    if (clocks) { if (D.clock) { put(D.clock.hour); put(D.clock.minute); } }
    else {
      if (this.spin && (this.spin.run || this.spin.rise > 0)) D.spin.ids.forEach(put);
      if (this.sway?.timers.some(t => t.run)) D.sway.ids.forEach(put);
      for (const s of this.swims) put(s.id);
      for (const r of this.runs.values()) if (r.endless) for (const c of r.line.clips) if (c.do === 'curve' || c.do === 'place') put(c.who);
    }
    for (const g of this.groups.values()) g.restless(out, clocks);
    return out;
  }
}

/** What moves in one placed item (or a lamp of the house). `parts`: its nodes by their keys, each with userData.rest {t, r, s}
 *  (a door's leaves get userData.door). `clocks`: the hands of its clocks; `fading`: the parts ({node, light, glow: 0 to 1})
 *  whose light or glow a timeline changes. After a step(): `finite`: the nodes that moved and will come to rest, `faded`: the
 *  parts whose light or glow changed; `stamp` counts up whenever something begins or ends to move. */
export class Mover {
  constructor({groups}, parts) {
    Object.assign(this, {stamp: 0, dirty: new Set(), finite: new Set(), faded: new Set(), settling: false});
    const made = new Map(groups.map(g => [g.at, new Group(this, g, parts)]));
    for (const [at, g] of made) if (at) { const cut = at.lastIndexOf('/'); made.get(at.slice(0, Math.max(cut, 0)))?.groups.set(+at.slice(cut + 1), g); }
    this.group = made.get(''); this.all = this.group.all(); this.doors = this.all.some(g => g.data.door);
    this.clocks = this.group.restless(new Set(), true);
    this.fading = this.all.flatMap(g => [...g.fading].map(id => g.part(id)).filter(Boolean));
  }
  /** As it is found in the house, in a state of its switch (0 as placed, 1 switched): what plays once has played. */
  start(slot = 0) {
    this.settling = true;
    for (const g of this.all) g.reset();
    this.group.start();
    if (slot) this.set(slot);
    for (let i = 0; i < 16; i++) { const left = this.all.flatMap(g => [...g.runs.values()]).filter(r => !r.endless); if (!left.length) break; for (const r of left) { r.first = false; r.step(r.line.len + 1); } }
    this.settling = false; this.faded.clear();
    this.step(0);
    this.finite.clear();
  }
  /** Switched to that state while you watch. */
  set(slot) {
    const g = this.group;
    (g.data.slots ?? []).forEach((id, i) => { if (i !== slot) g.stop(id); else if (!g.runs.has(id)) g.play(id); });
  }
  /** On by `dt` seconds. `day`: the time of day (eorzea()); `near(range, node)`: whether someone stands in a door's range, a
   *  box in that node; `still`: what moves without end holds still. */
  step(dt, {day = eorzea(), near = () => false, still = false} = {}) {
    this.finite.clear(); this.faded.clear();
    this.group.step(dt, day, near, still); this.write();
  }
  write() {
    for (const {node, t, r, s} of this.dirty) { node.position.set(...t); node.quaternion.set(...r); node.scale.set(...s); }
    this.dirty.clear();
  }
  /** Something that comes to rest is under way: a timeline that ends, a door. */
  get busy() { return this.all.some(g => (g.door && g.door.t > 0 && g.door.t < 1) || [...g.runs.values()].some(r => !r.endless)); }
  /** The nodes that move without end; whether a light or glow changes without end, or a timeline without end sets others
   *  going; and whether any of it happens. */
  restless() { return this.group.restless(new Set()); }
  get flickers() { return this.all.some(g => [...g.runs.values()].some(r => r.endless && r.line.clips.some(c => c.do !== 'curve' && c.do !== 'place'))); }
  get lively() { return this.all.some(g => g.spin?.run || g.spin?.rise > 0 || g.sway?.timers.some(t => t.run) || g.swims.length || [...g.runs.values()].some(r => r.endless)); }
}
