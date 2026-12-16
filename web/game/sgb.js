// Scene files (.sgb shared groups, .lgb level layers): the models and groups they place, their lights, and the
// interior's ambient light. The readers are heuristic, see docs/FORMATS.md.

const TYPES = {1: 'mdl', 4: 'avfx', 6: 'sgb'};  // layer instance types: model, visual effect, group
const latin1 = new TextDecoder('latin1');
const dv = d => new DataView(d.buffer, d.byteOffset, d.byteLength);
const floats = (v, o, n) => Array.from({length: n}, (_, i) => v.getFloat32(o + i * 4, true));

/** [{path, t, r, s}] for every model/group/effect path in the file, with its transform if an instance points at it (`at`:
 *  where in the file that instance is). */
export function parts(data) {
  const v = dv(data), text = latin1.decode(data), out = [];
  for (const m of text.matchAll(/[a-z0-9_/]+\.(mdl|sgb|avfx)\0/g)) {
    const s = m.index, kind = m[1], path = m[0].slice(0, -1);
    let found = false;
    for (let p = 0; p < s; p += 4) {
      if (TYPES[v.getUint32(p, true)] !== kind) continue;
      if (p + 52 <= data.length && p + v.getUint32(p + 48, true) === s) {
        const f = floats(v, p + 12, 9);
        out.push({path, at: p, id: v.getUint32(p + 4, true), t: f.slice(0, 3), r: f.slice(3, 6), s: f.slice(6, 9)});
        found = true;
      }
    }
    if (!found) out.push({path, t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1]});
  }
  return out;
}

/** The object set (.obsb) a scene file names, or null: the game switches the group's glow by time of day and weather
 *  with it (windows, skylights and the house's doors name obset_day_noon: they glow by day only). */
export function obset(data) {
  const m = latin1.decode(data).match(/bgcommon\/env\/obset\/[a-z0-9_/]+\.obsb/);
  return m ? m[0] : null;
}

/** What a scene file's object set switches: {shown, glow: the ids of the parts that show only while it is on, and of the
 *  models whose glow follows it}. Each layer lists them: 12 bytes each, the type, the id, then a byte for each of the two. */
export function obsetParts(data) {
  const v = dv(data), i32 = o => v.getInt32(o, true), out = {shown: new Set(), glow: new Set()};
  for (let g = 0x14 + i32(0x14), n = i32(0x18); n-- > 0; g += 16) {
    const layers = g + i32(g + 8);
    for (let l = 0; l < i32(g + 12); l++) {
      const L = layers + i32(layers + l * 4), list = L + i32(L + 0x2C);
      for (let k = 0; k < i32(L + 0x30); k++) { const e = list + k * 12; if (data[e + 8]) out.shown.add(v.getUint32(e + 4, true)); if (data[e + 9]) out.glow.add(v.getUint32(e + 4, true)); }
    }
  }
  return out;
}

/** Whether an object set (.obsb) has its objects on at a time of day (Eorzea seconds) in a weather (2: Fair Skies;
 *  the first entry if that weather isn't listed): the state of the last key at or before that time, round the clock.
 *  'OBSB', 'ENVS' at 12, the entry count at 0x1C, 16-byte entries from 0x24 (offset from the entry, 1, weather id).
 *  A weather's block: the offset to its key offsets, the key count, the property (29: the glow, bg.shpk's per-instance
 *  emissive power), then keys {f32 time, u16, u8 state}. Null if unreadable or another property. */
export function obsetOn(data, secs, weather = 2) {
  if (data.length < 0x24 || latin1.decode(data.subarray(0, 4)) !== 'OBSB' || latin1.decode(data.subarray(12, 16)) !== 'ENVS') return null;
  const v = dv(data), n = v.getUint32(0x1C, true);
  let e = -1;
  for (let i = 0; i < n && 0x24 + 16 * i + 16 <= data.length; i++) if (v.getUint32(0x24 + 16 * i + 8, true) === weather) { e = 0x24 + 16 * i; break; }
  if (e < 0) { if (!n) return null; e = 0x24; }
  const b = e + v.getUint32(e, true);
  if (b + 12 > data.length || v.getUint32(b + 8, true) !== 29) return null;
  const keys = b + v.getUint32(b, true), count = v.getUint32(b + 4, true);
  let now = null, last = null;
  for (let j = 0; j < count; j++) {
    if (keys + 4 * j + 4 > data.length) return null;
    const k = keys + v.getUint32(keys + 4 * j, true);
    if (k + 7 > data.length) return null;
    last = data[k + 6];
    if (v.getFloat32(k, true) <= secs) now = last;
  }
  return last === null ? null : !!(now ?? last);
}

// Layer instance type 3 = Light. LightType: 1 directional, 2 point, 3 spot, 4 plane (area, e.g. windows),
// 5 line, 6 fake specular, 7 aquarium caustics/effects.
const LIGHT_TYPES = {2: 'point', 3: 'spot', 4: 'plane', 5: 'line'};

/** Light instances: transform plus the game's light parameters (layout in docs/FORMATS.md). */
export function lights(data) {
  const v = dv(data), out = [];
  for (let p = 0; p < data.length - 96; p += 4) {
    if (v.getUint32(p, true) !== 3) continue;
    const t = floats(v, p + 12, 9);
    if (!t.slice(6).every(s => Math.abs(s) > 0.01 && Math.abs(s) < 100) || t.slice(0, 6).some(x => Math.abs(x) > 500)) continue;
    // +52 the falloff exponent (2 quadratic, 3 cubic), +56 the falloff factor F (kept as `range` for older code: light
    // at distance d is strength / (F · d^exponent), capped at full), +64 the spot cone's soft edge in degrees, +68 the
    // cone angle: checked against the engine's live lights (FFXIVClientStructs Render.Light FalloffType, FalloffFactor,
    // AngularFalloffDegrees, SpotLightAngleDegrees).
    const ltype = v.getUint32(p + 48, true), att = v.getFloat32(p + 52, true), rng = v.getFloat32(p + 56, true), cone = v.getFloat32(p + 68, true);
    const soft = v.getFloat32(p + 64, true);
    if (!(ltype in LIGHT_TYPES)) continue;
    const intensity = v.getFloat32(p + 80, true);
    if (!(att >= 0 && att < 100 && rng >= 0 && rng < 100 && cone >= 0 && cone <= 180 && intensity >= 0 && intensity < 1000)) continue;
    // +88 specular highlights, +89 shadows from objects, +90 the character's shadow (as the engine's live lights have
    // them: the house's ceiling light 1 1 1, the kitchen pendant 1 0 1, the Glade Lantern 1 0 0). +85 the SSAO flag
    // (the engine's LightFlags 0x20: with shadows from objects, the light pass that also takes the AO): 1 on all 55
    // house ceiling lamps (lmp_s0_m*.sgb), 0 on every furniture light and on the windows.
    // +92 where the light's shadow starts (Lumina's ShadowClipRange; the engine's live lights call it ShadowPlaneNear):
    // 1.1 m on the door-type plane light (fun_b0_m1131.sgb; the live front-door lights say 1.1), 0.5 on the Tonberry
    // Floor Lamp. Live it seems held to at least 0.1 (0.01 in a file was 0.1 live).
    const near = v.getFloat32(p + 92, true);
    // +72 the offset (from the instance) of the light's texture path. A plane light's is its mask, a picture of the
    // window's opening and bars (wid_t4_m0018_i.tex, the round window): planelighting.shpk multiplies the light by it
    // squared across the light's rectangle (g_SamplerLight; planelighting_0076.asm), which is where the patch's shape and
    // its bars come from in game.
    const to = v.getUint32(p + 72, true);
    let tex = null;
    if (to && p + to < data.length) {
      const e = data.indexOf(0, p + to), s = e > p + to ? latin1.decode(data.subarray(p + to, e)) : '';
      if (/^[a-z0-9_\/.-]+\.tex$/i.test(s)) tex = s;
    }
    out.push({id: v.getUint32(p + 4, true), type: LIGHT_TYPES[ltype], t: t.slice(0, 3), r: t.slice(3, 6), s: t.slice(6, 9),
              color: [data[p + 76] / 255, data[p + 77] / 255, data[p + 78] / 255], intensity, range: rng, attenuation: att, cone,
              soft: soft >= 0 && soft <= 180 ? soft : 0.5, specular: !!data[p + 88], objectShadows: !!data[p + 89], charaShadows: !!data[p + 90],
              ssao: !!data[p + 85], shadowNear: near >= 0 && near < 100 ? near : 0.1, tex});
  }
  return out;
}

/** EnvLocation instances (layer type 47) in an lgb: [{t, amb, tex}] (ambient .amb path, env cubemap .tex path). */
export function envLocations(data) {
  const v = dv(data), out = [];
  const cstr = a => { const e = data.indexOf(0, a); return e < 0 ? null : latin1.decode(data.subarray(a, e)); };
  for (let p = 0; p < data.length - 60; p += 4) {
    if (v.getUint32(p, true) !== 47) continue;
    const t = floats(v, p + 12, 9);
    if (!t.slice(6).every(s => Math.abs(s) > 0.01 && Math.abs(s) < 100)) continue;
    const a = p + v.getUint32(p + 48, true), b = p + v.getUint32(p + 52, true);
    if (a >= data.length || b >= data.length) continue;
    const amb = cstr(a), tex = cstr(b);
    if (amb?.endsWith('.amb') && tex !== null) out.push({t: t.slice(0, 3), amb, tex});
  }
  return out;
}

/** Spherical-harmonic ambient light from an .amb file: [[r, g, b] ×9] (linear), or null. */
export function ambientSh(amb) {
  if (amb.length < 172 + 27 * 4 || latin1.decode(amb.subarray(0, 4)) !== 'AMB\0') return null;
  const f = floats(dv(amb), 172, 27);
  return Array.from({length: 9}, (_, i) => [f[i], f[9 + i], f[18 + i]]);
}

const k4 = k => String(k).padStart(4, '0');
/** Shared-group (scene) file for a HousingFurniture / HousingYardObject model key. */
export function furnitureSgb(key, outdoor = false) {
  return outdoor ? `bgcommon/hou/outdoor/general/${k4(key)}/asset/gar_b0_m${k4(key)}.sgb`
                 : `bgcommon/hou/indoor/general/${k4(key)}/asset/fun_b0_m${k4(key)}.sgb`;
}

/** Undyed colour of a dyeable item: a Stain row id stored in the SGB scene settings (0 = none). */
export function defaultStain(sgb) {
  const o = dv(sgb).getUint32(0x14 + 11 * 4, true) + 0x14;
  return sgb[o + 1] === 0 && sgb[o + 2] === 0xFF && sgb[o + 3] === 0 ? sgb[o] : 0;
}

/** A scene part's turn (radians about X, then Y, then Z) -> quaternion [x, y, z, w]. */
export function eulerToQuat(rx, ry, rz) {
  const q = (ax, a) => { const v = [0, 0, 0, Math.cos(a / 2)]; v[ax] = Math.sin(a / 2); return v; };
  const mul = ([ax, ay, az, aw], [bx, by, bz, bw]) => [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
  return mul(mul(q(2, rz), q(1, ry)), q(0, rx));
}
