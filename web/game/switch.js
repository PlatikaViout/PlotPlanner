// What an item's switch in game does: which of its models, lights, glows and effects are on when it is as placed, and
// which after touching it. All of it stands in the item's scene file (.sgb), see docs/FORMATS.md, "Switches".
//
// Whether an item has a switch at all is in the sheets: its script (the CustomTalk row of HousingFurniture column 6 or
// HousingYardObject column 5). Everything else is always as its file starts it.

import {readAvfx, triggerOf} from './avfx.js';

const TALK_OBJECT = 721037, TALK_MEAL = 721109;  // CmnDefHousingObject_00141 (lamps, trophies…), CmnDefHousingDish_00213
const MODEL = 1, LIGHT = 3, EFFECT = 4, GROUP = 6;  // layer instance types
const HEAD = 0x14, TEXT = new TextDecoder('latin1');
const view = d => new DataView(d.buffer, d.byteOffset, d.byteLength);

/** The instances of a scene file: [{at, type, id, path}]. Layer groups (offset, count in the header), their layers,
 *  their instances, each by offset. */
export function instances(d) {
  const v = view(d), i32 = o => v.getInt32(o, true), out = [];
  const str = o => TEXT.decode(d.subarray(o, d.indexOf(0, o)));
  for (let g = HEAD + i32(HEAD), n = i32(HEAD + 4); n-- > 0; g += 16) {
    const layers = g + i32(g + 8), count = i32(g + 12);
    for (let l = 0; l < count; l++) {
      const L = layers + i32(layers + l * 4), list = L + i32(L + 8), m = i32(L + 12);
      for (let k = 0; k < m; k++) {
        const at = list + i32(list + k * 4), type = i32(at);
        out.push({at, type, id: v.getUint32(at + 4, true), path: (type === MODEL || type === EFFECT || type === GROUP) && i32(at + 48) > 0 ? str(at + i32(at + 48)) : null});
      }
    }
  }
  return out;
}

/** The timelines of a scene file: [{id, name, auto, loop, length (frames), steps: [[frame, order, instance id, command,
 *  words, where in the file the curve is that it names (C013)]]}]. An entry: id, name (from the entry), binders (offset, count; a slot and an instance id each), at +20 its TMLB
 *  data, +32 whether it plays by itself, +33 whether it repeats. TMLB: items of four letters, size and id; TMDH (its
 *  length), TMAC (an actor: its binder slot and tracks), TMTR (a track: its commands), then the commands (C…: a time, then
 *  their own words). */
export function timelines(d) {
  const v = view(d), n = d.length, out = [], tag = o => TEXT.decode(d.subarray(o, o + 4));
  const list = (at, count) => Array.from({length: count}, (_, i) => v.getUint16(at + i * 2, true));
  for (let p = 0; p + 36 <= n; p += 4) {
    const no = v.getInt32(p + 4, true), bo = v.getInt32(p + 8, true), bc = v.getUint32(p + 12, true), tm = p + v.getInt32(p + 20, true);
    if (no < 8 || p + no >= n || bc > 64 || bo < 8 || p + bo + bc * 8 > n || tm < 0 || tm + 12 > n || tag(tm) !== 'TMLB') continue;
    const bound = new Map(), items = new Map(), steps = []; let length = 0;
    for (let i = 0; i < bc; i++) bound.set(v.getUint32(p + bo + i * 8, true), v.getUint32(p + bo + i * 8 + 4, true));
    for (let i = v.getUint32(tm + 8, true), o = tm + 12; i-- > 0 && o + 12 <= n; o += v.getUint32(o + 4, true)) items.set(v.getUint16(o + 8, true), o);
    for (const a of items.values()) {
      if (tag(a) === 'TMDH') length = v.getUint16(a + 12, true) - v.getUint16(a + 10, true);
      if (tag(a) !== 'TMAC') continue;
      const who = bound.get(v.getUint16(a + 10, true));
      for (const t of list(a + 8 + v.getInt32(a + 20, true), v.getUint32(a + 24, true))) {
        const T = items.get(t);
        if (T === undefined || tag(T) !== 'TMTR') continue;
        for (const c of list(T + 8 + v.getInt32(T + 12, true), v.getUint32(T + 16, true))) {
          const C = items.get(c);
          if (C === undefined) continue;
          const words = [];
          for (let q = C + 12, e = C + v.getUint32(C + 4, true); q + 4 <= e; q += 4) words.push(v.getUint32(q, true));
          steps.push([v.getUint16(C + 10, true), steps.length, who, tag(C), words, tag(C) === 'C013' ? items.get(words[2] & 0xFFFF) : undefined]);
        }
      }
    }
    steps.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    out.push({id: v.getInt32(p, true), name: TEXT.decode(d.subarray(p + no, d.indexOf(0, p + no))), auto: !!d[p + 32], loop: !!d[p + 33], length, steps});
  }
  return out;
}

/** A group and the groups in it, as the game starts them: {slots: timeline ids, dark, once, lines, parts: Map(id ->
 *  {type, key, on, glow}), groups: Map(id -> group)}. `key`: the ids down to the part ("3/1": part 1 of group 3). An
 *  effect also has `main`, whether its own start plays, `fire`, which of its triggers have been fired since, and `file`. */
async function group(repo, path, pre = '', depth = 0) {
  const d = await repo.read(path), v = view(d);
  const set = HEAD + v.getInt32(HEAD + 32, true), hou = HEAD + v.getInt32(HEAD + 44, true);  // the scene's settings and its housing settings
  // `dark`: every light and every glow in it starts off. `once`: touching it plays its second timeline again each time
  // (the Manor instruments, the Well Pump): not a switch.
  const G = {slots: d.subarray(set + 5, set + 21), dark: d[hou + 0x34] !== 0, once: v.getInt32(hou + 0x38, true) === 1, lines: timelines(d), parts: new Map(), groups: new Map()};
  for (const {at, type, id, path: p} of instances(d)) {
    const key = pre + id;
    if (type === MODEL) G.parts.set(id, {type, key, on: d[at + 0x50] !== 0, glow: !G.dark});
    else if (type === LIGHT) G.parts.set(id, {type, key, on: !G.dark});
    else if (type === EFFECT) G.parts.set(id, {type, key, on: true, main: d[at + 0x40] !== 0, fire: [], file: p && await repo.read(p).then(readAvfx).catch(() => null)});
    else if (type === GROUP && p && depth < 4) {
      G.parts.set(id, {type, key, on: true});  // (a timeline may hide a whole group)
      const k = await group(repo, p, key + '/', depth + 1).catch(() => null);
      if (k) G.groups.set(id, k);
    }
  }
  return G;
}

/** Play a timeline to its end. */
function play(G, id, seen = new Set()) {
  const line = G.lines.find(t => t.id === id);
  if (!line || seen.has(line)) return;
  seen.add(line);
  for (const [at, , who, cmd, w] of line.steps) {
    const part = G.parts.get(who), a = w[2] ?? 0, b = a & 255;
    const on = x => { if (part) { part.on = x; part.until = 0; } };
    if (cmd === 'C019' || cmd === 'C104') {                                 // shown or hidden, at once or fading
      if (!b && at > 0 && part?.file) part.until = at;                      // (an effect that plays out first)
      else on(!!b);
      if (cmd === 'C019' && part?.type === GROUP && a >> 8 & 255 && G.groups.has(who)) for (const p of allParts(G.groups.get(who))) if (p.type !== LIGHT) p.on = !!b;  // (all that is in the group: Queen's Rest's figure)
    }
    else if (cmd === 'C109') { if (part?.type === LIGHT) on(!!b); }         // a light up or down
    else if (cmd === 'C110') { if (part) part.glow = !!b; }                 // a model's glow up or down
    else if (cmd === 'C058' && part?.file) { on(true); part.main = true; part.fire = []; }  // an effect starts
    else if (cmd === 'C140' && part?.file) { part.main = false; part.fire = []; }  // an effect stops
    else if (cmd === 'C059' && part?.file) {                                 // trigger `a` of an effect: what that does stands in the effect
      const t = triggerOf(part.file, a);
      if (t.ends) { part.main = false; part.fire = []; }
      if (t.starts && !part.fire.includes(a)) part.fire.push(a);
    }
    else if (cmd === 'C082') {                                              // a timeline of a group in it: its id, then the way there
      let g = G;
      for (const s of [a >> 8 & 255, a >> 16 & 255, a >>> 24]) if (s && g) g = g.groups.get(s);
      if (g) play(g, b, seen);
    } else if (cmd === 'C160') {                                            // slot n of every group in it
      const go = g => { for (const k of g.groups.values()) { if (k.slots[a]) play(k, k.slots[a], seen); go(k); } };
      go(G);
    } else if (cmd === 'C084') {                                            // a repeating timeline runs out: the effects it plays end
      const t = G.lines.find(x => x.id === b);
      for (const [, , i, c] of t?.steps ?? []) if (c === 'C058' && G.parts.get(i)?.file) Object.assign(G.parts.get(i), {main: false, fire: []});
    }
  }
  // An effect that a repeating timeline starts, or fires, plays again with each round.
  if (line.loop && line.length > 0) for (const [, , i, c] of line.steps) { const p = G.parts.get(i); if ((c === 'C058' || c === 'C059') && p?.file) p.every = line.length; }
}

const allParts = G => [...G.parts.values(), ...[...G.groups.values()].flatMap(allParts)];
/** What an effect plays now: [its own start, triggers, hidden so many frames after the switch, if it is]. Its own start plays
 *  nothing in some (a meal's steam is a trigger's). */
const plays = p => p.until && shows(p) ? [p.main, [...p.fire], p.until] : [p.main, [...p.fire]];
const shows = p => p.type === EFFECT ? p.on && !!p.file && (p.main || p.fire.length > 0) : p.on;

/** An item's switch, from its scene file and its script (`talk`): {kind: 'object' | 'meal' | null (no switch), on: which of
 *  the two states counts as on (a lamp's lit one, a meal's served one, else the one as placed), moves: it only moves something (move.js), parts: Map(key
 *  -> {on: [0 or 1 as placed, switched], glow: the same for a model's glow; an effect's plays: what it plays in each
 *  (plays()), every: a repeating timeline starts it again every so many frames})}. */
export async function itemSwitch(repo, path, talk) {
  const G = await group(repo, path);
  const start = g => {
    for (const t of g.lines) if (t.auto) {
      play(g, t.id);
      // (An effect that a repeating timeline plays comes and goes: never off.)
      if (t.loop) for (const [, , i, c] of t.steps) { const p = g.parts.get(i); if (c === 'C058' && p?.file) { p.on = p.main = true; p.until = 0; } }
    }
    for (const k of g.groups.values()) start(k);
  };
  start(G);
  const now = p => ({on: +shows(p), ...(p.type === MODEL ? {glow: +p.glow} : {}), ...(p.type === EFFECT ? {plays: plays(p)} : {})});
  const first = new Map(allParts(G).map(p => [p.key, now(p)])), kind = G.slots[1] && !G.once ? {[TALK_OBJECT]: 'object', [TALK_MEAL]: 'meal'}[talk] ?? null : null;
  if (kind) play(G, G.slots[1]);
  const second = new Map(allParts(G).map(p => [p.key, now(p)]));
  if (kind) play(G, G.slots[0]);  // (touched again: as placed, but a lamp's effect may have an end of its own, a last puff)
  const parts = new Map(), lit = [0, 0];
  let moves = !!kind;
  for (const p of allParts(G)) {
    let a = first.get(p.key); const b = second.get(p.key), c = now(p), q = {on: [a.on, b.on]};
    [a, b].forEach((s, i) => { lit[i] += p.type === MODEL ? s.on * s.glow : p.type === LIGHT ? s.on : p.type === EFFECT ? (s.on && s.plays[0] && !s.plays[2] ? 1 + p.file.particles.length / 1000 : 0) : 0; });
    if (a.plays && a.plays[0] === c.plays[0] && c.on >= a.on) { a = c; q.on[0] = c.on; }
    if (a.glow !== undefined) q.glow = [a.glow, b.glow];
    if (a.plays) { q.plays = [a.plays, b.plays]; if (p.every) q.every = p.every; }
    if (JSON.stringify(a) !== JSON.stringify(b)) moves = false;
    parts.set(p.key, q);
  }
  // Which state is the lit one: where more glows, shines and plays (the Lord of Levin Lamp has a small effect while it is off).
  // Where that is the same, the one as placed: the beacons' flames, orange till they are touched, then blue.
  const on = kind === 'object' && lit[1] > lit[0] + 1e-6 ? 1 : 0;
  return {kind, on, moves, parts};
}
