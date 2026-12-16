// The game's visual effects (.avfx): flames, running water, sparks, steam, glows. A file is a tree of chunks: a tag of
// four letters (stored as a little-endian number, so reversed), a size, and its data, which for containers is more
// chunks. Read here: what the viewer needs to make and draw an effect (fxsim.js, fx.js), each field under its own tag.
// The tags' meanings are in docs/FORMATS.md (names by the VFXEditor project, what they do read in the game).

const latin1 = new TextDecoder('latin1');

/** Particle types (PrVT). */
export const PT = {POWDER: 1, WINDMILL: 2, LINE: 3, LASER: 4, MODEL: 5, POLYLINE: 6, QUAD: 8, DECAL: 10, RING: 11, DISC: 12, LIGHT: 13};

// What a tag holds, per block: i a whole number (1, 2 or 4 bytes), f a float, c a curve, 2 and 3 a curve per axis,
// C colour curves, L a life, x bytes, * several values.
const FIELDS = {};
const put = (blocks, kind, tags) => { for (const b of blocks.split(' ')) for (const t of tags.split(' ')) (FIELDS[b] ??= {})[t] = kind; };
put('head', 'f', 'CBPx CBPy CBPz CBSx CBSy CBSz SPFR RvPx RvPy RvPz RvRx RvRy RvRz RvSx RvSy RvSz RvR RvG RvB');
put('head', 'f', 'NCB NCE FCB FCE SKO'); put('head', 'i', 'DwLy bOSt');
put('emitter', 'i', 'EVT CCOT ROT LpSt LpEd ClCn');
put('emitter particle', 'L', 'Life');
put('emitter particle', '3', 'Pos Rot Scl');
put('emitter particle', 'C', 'Col');
put('emitter particle', 'c', 'Gra GraR ARs ARsR');
put('emitter', 'c', 'CrC CrCR CrI CrIR');
put('shape', 'i', 'GeMT DivX DivY MdNo');
put('shape', 'c', 'AnX AnY AnZ InS OuS IjS IjSR IjA Len Rad Rads');
put('particle', 'i', 'PrVT RBDT RoOT CCOT RMT CulT DwPr ShT UniV HybV EvAR DlAR LpSt LpEd DsDt DsDw DsSp bNea bFar');
put('particle', 'f', 'DpOf NeSt NeEd FaSt FaEd');
put('data', 'i', 'WUvT LnCT PnC FrsT MNO PrtC PCnU PCnV');
put('data', 'c', 'Len LenR Wdt WdtR FrC FrCR WID Wd WdB WdE Ang WB WBR WE WER RB RBR RE RER HBI HBIR HEI HEIR HBO HBOR HEO HEOR');
put('data', 'C', 'ColB ColE CEI CEO');
put('data', 'x', 'MdNo');
put('stream', 'i', 'SIPT SIDT SBDT CCnt UvCU UvCV UvIv UvNR UvLC IJMN BlkN CrI CrIR CrIC CrIL CrLR bCrN bRUV bSRL bBnP bSnP');
put('stream', 'f', 'CrAX CrAY CrAZ CAX CAY CAZ CGX CGY CGZ SBX SBY SEX SEY SC SRX0 SRX1 SRY0 SRY1 RIX RIY RIZ RAX RAY RAZ RBX RBY RBZ RVX RVY RVZ VMin VMax IRD0 IRD1 PvtX PvtY LLin LLax');
put('stream', 'x', 'Cols Frms');
put('uv', 'i', 'CUvT'); put('uv', '2', 'Scl Scr'); put('uv', 'c', 'Rot RotR');
put('slot', 'i', 'bEna bC2A bUSC bT1 bT2 bT3 bT4 UvSN TBUT TBVT TCCT TCAT TxNo');
put('slot', 'x', 'TLst'); put('slot', 'c', 'TxN TxNR DPow DPowR NPow Rate');
// An entry of an emitter's list (what it makes), and one of the scheduler's and the timelines'.
const ITEM = new Set('bEnb TgtB LoDr CrTm CrCn CrPr PICd PICo ICbS ICbR ICbP IPbL bOvr OvrV OvrR StFr bStN BIAX BIAY BIAZ GenD bGD'.split(' ')), FLOATS = new Set(['BIAX', 'BIAY', 'BIAZ']);
const LINE = new Set('bEna StTm EdTm EmNo TlNo'.split(' '));

function half(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  return e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15);
}

export function readAvfx(data) {
  const d = data instanceof Uint8Array ? data : new Uint8Array(data), v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const tagAt = o => { let s = ''; for (let i = 3; i >= 0; i--) if (d[o + i]) s += String.fromCharCode(d[o + i]); return s; };  // 'Ver\0' is stored as "reV\0"
  /** The chunks in a container: [tag, where its data starts, size]. */
  const chunks = (off, size) => {
    const out = [];
    for (const end = off + size; off + 8 <= end;) { const n = v.getUint32(off + 4, true); out.push([tagAt(off), off + 8, n]); off += 8 + ((n + 3) & ~3); }
    return out;
  };
  const int = (o, n) => n === 1 ? v.getInt8(o) : n === 2 ? v.getInt16(o, true) : v.getInt32(o, true);
  const text = (o, n) => latin1.decode(d.subarray(o, o + n)).split('\0')[0];
  // A curve: keys [frame, type, x, y, z], what comes after its last key (post: 0 it holds, 1 it repeats, 2 it repeats
  // and adds up) and how a random range is meant (ran: see fxsim.js, share). null without keys.
  const curve = (o, n) => {
    const c = {post: 0, ran: 0, keys: []};
    for (const [t, a, s] of chunks(o, n)) {
      if (t === 'BvPo') c.post = int(a, s); else if (t === 'RanT') c.ran = int(a, s);
      else if (t === 'Keys') for (let q = a; q + 16 <= a + s; q += 16) c.keys.push([v.getUint16(q, true), v.getUint16(q + 2, true), v.getFloat32(q + 4, true), v.getFloat32(q + 8, true), v.getFloat32(q + 12, true)]);
    }
    return c.keys.length ? c : null;
  };
  // Curves by axis or by colour channel (X, XR its random range, RGB, SclA…), and which axes follow another (ACT, ACTR).
  const curves = (o, n) => { const c = {}; for (const [t, a, s] of chunks(o, n)) { if (t === 'ACT' || t === 'ACTR') c[t] = int(a, s); else { const k = curve(a, s); if (k) c[t] = k; } } return c; };
  const value = (kind, a, s) => kind === 'f' ? v.getFloat32(a, true) : kind === 'i' ? int(a, s) : kind === 'c' ? curve(a, s) : kind === 'x' ? [...d.subarray(a, a + s)]
    : kind === 'L' ? Object.fromEntries(chunks(a, s).map(([t, b, z]) => [t, t === 'Type' ? int(b, z) : v.getFloat32(b, true)])) : curves(a, s);
  /** A block's fields; `more`: what to do with its other containers. */
  const block = (name, o, n, more = {}) => {
    const r = {}, kinds = FIELDS[name];
    for (const [t, a, s] of chunks(o, n)) { if (more[t]) more[t](r, a, s); else if (kinds[t]) { const x = value(kinds[t], a, s); if (x !== null) r[t] = x; } }
    return r;
  };
  // Lists: an entry begins at each `first` tag.
  const list = (o, n, first, tags) => {
    const out = [];
    for (const [t, a, s] of chunks(o, n)) { if (t === first) out.push({}); if (tags.has(t) && out.length) out[out.length - 1][t] = FLOATS.has(t) ? v.getFloat32(a, true) : int(a, s); }
    return out;
  };
  const slots = Object.fromEntries(['TC1', 'TC2', 'TC3', 'TC4', 'TD', 'TN', 'TR'].map(t => [t, (q, a, s) => { q[t] = block('slot', a, s); }]));
  const fx = {schedules: [], lines: [], emitters: [], particles: [], textures: [], models: []};
  const top = d.length > 8 && chunks(0, d.length)[0];
  if (top?.[0] !== 'AVFX') throw new Error('not an avfx file');
  fx.head = block('head', top[1], top[2], {
    Schd: (r, a, s) => fx.schedules.push(block('head', a, s, {Item: (q, b, z) => { q.items = list(b, z, 'bEna', LINE); }, Trgr: (q, b, z) => { q.triggers = list(b, z, 'bEna', LINE).slice(-12); }})),
    TmLn: (r, a, s) => fx.lines.push(block('head', a, s, {Item: (q, b, z) => { q.items = list(b, z, 'bEna', LINE); },
      Clip: (q, b, z) => (q.clips ??= []).push({type: tagAt(b), ints: [4, 8, 12, 16].map(i => v.getInt32(b + i, true))})})),
    Emit: (r, a, s) => {
      const e = block('emitter', a, s, {Data: (q, b, z) => { q.shape = block('shape', b, z); },
        ItPr: (q, b, z) => { q.parts = list(b, z, 'bEnb', ITEM); }, ItEm: (q, b, z) => { q.all = list(b, z, 'bEnb', ITEM); }});
      e.parts ??= []; e.kids = (e.all ?? []).slice(e.parts.length); delete e.all;  // (ItEm lists the particles again, then the emitters)
      fx.emitters.push(e);
    },
    Ptcl: (r, a, s) => fx.particles.push(block('particle', a, s, {Data: (q, b, z) => { q.data = block('data', b, z); }, Smpl: (q, b, z) => { q.stream = block('stream', b, z); },
      UvSt: (q, b, z) => (q.uv ??= []).push(block('uv', b, z)), ...slots})),
    Tex: (r, a, s) => fx.textures.push(text(a, s)),
    Modl: (r, a, s) => fx.models.push(model(Object.fromEntries(chunks(a, s).map(([t, b, z]) => [t, [b, z]])))),
  });
  /** A mesh in the effect: 36-byte vertices (position as 4 halves, normal, tangent, colour as bytes, four UV pairs as
   *  halves) and 16-bit triangles; and the points an emitter starts things from (VEmt: position, normal; VNum: their order). */
  function model(m) {
    const [vo, vs] = m.VDrw ?? [0, 0], [io, is] = m.VIdx ?? [0, 0], n = Math.floor(vs / 36);
    const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), col = new Uint8Array(n * 4), uv = [0, 1, 2, 3].map(() => new Float32Array(n * 2));
    for (let i = 0; i < n; i++) {
      const o = vo + i * 36;
      for (let c = 0; c < 3; c++) pos[i * 3 + c] = half(v.getUint16(o + c * 2, true));
      const x = d[o + 8] / 127.5 - 1, y = d[o + 9] / 127.5 - 1, z = d[o + 10] / 127.5 - 1, l = Math.hypot(x, y, z) || 1;
      nrm.set([x / l, y / l, z / l], i * 3);
      col.set(d.subarray(o + 16, o + 20), i * 4);
      for (let u = 0; u < 4; u++) for (let c = 0; c < 2; c++) uv[u][i * 2 + c] = half(v.getUint16(o + 20 + u * 4 + c * 2, true));
    }
    const idx = Uint16Array.from({length: Math.floor(is / 6) * 3}, (_, i) => v.getUint16(io + i * 2, true));
    const points = [], [eo, es] = m.VEmt ?? [0, 0], [no, ns] = m.VNum ?? [0, 0];
    for (let q = eo; q + 28 <= eo + es; q += 28) points.push([0, 1, 2, 3, 4, 5].map(i => v.getFloat32(q + i * 4, true)));
    const order = Array.from({length: ns >> 1}, (_, i) => v.getUint16(no + i * 2, true)).filter(i => i < points.length);
    return {pos, nrm, col, uv, idx, points: order.length ? order.map(i => points[i]) : points};
  }
  return fx;
}

/** What trigger `n` of an effect does (the scene timelines' command C059 fires them, counted from 1): {ends: it ends what
 *  plays, starts: it starts something of its own}. */
export function triggerOf(fx, n) {
  const line = fx.lines[fx.schedules[0]?.triggers?.[n - 1]?.TlNo];
  return {ends: !!line?.clips?.some(c => c.type === 'KILL'), starts: !!line?.items?.some(t => t.bEna && fx.emitters[t.EmNo])};
}
