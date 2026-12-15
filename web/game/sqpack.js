// FFXIV SqPack reader (index1 + standard, model and texture files), for the browser and for Node.
// The game folder is reached through `getFile(relPath)`, which returns a Blob
// (a File from a picked folder in the browser, fs.openAsBlob in Node): only the bytes a file needs are read.

export const CATEGORIES = {common: 0x00, bgcommon: 0x01, bg: 0x02, cut: 0x03, chara: 0x04, shader: 0x05, ui: 0x06,
  sound: 0x07, vfx: 0x08, exd: 0x0A, game_script: 0x0B, music: 0x0C};

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
/** The game's path hash: CRC-32 of the lower-cased name without the final xor (JAMCRC). */
export function pathHash(s) {
  let c = 0xFFFFFFFF;
  for (const b of new TextEncoder().encode(s.toLowerCase())) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return c >>> 0;
}

/** Raw deflate, as the game's blocks are stored. */
async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

const hex2 = n => n.toString(16).padStart(2, '0');

export class Repo {
  /** `getFile(relPath)`: a Blob for a path under the game folder ("ffxivgame.ver", "sqpack/ffxiv/…"), or null. */
  constructor(getFile) {
    this.getFile = getFile;
    this.indexes = new Map();  // "cat/ex" -> Promise<{base, dirs: Map(dirHash -> Map(fileHash -> data))}>
  }

  /** Game version, e.g. '2026.11.20.0000.0000' (game/ffxivgame.ver). */
  async version() {
    const f = await this.getFile('ffxivgame.ver');
    return f ? (await f.text()).trim() : null;
  }

  _index(cat, ex) {
    const key = `${cat}/${ex}`;
    if (!this.indexes.has(key)) this.indexes.set(key, (async () => {
      const base = `sqpack/${ex}/${hex2(cat)}${hex2(ex === 'ffxiv' ? 0 : +ex.slice(2))}00.win32`;
      const blob = await this.getFile(base + '.index');
      if (!blob) throw new Error(`missing ${base}.index: is the chosen folder the game folder?`);
      const d = new DataView(await blob.arrayBuffer());
      const hdr = d.getUint32(0x0C, true), off = d.getUint32(hdr + 0x08, true), size = d.getUint32(hdr + 0x0C, true);
      const dirs = new Map();
      for (let i = off; i < off + size; i += 16) {
        const fh = d.getUint32(i, true), dh = d.getUint32(i + 4, true), data = d.getUint32(i + 8, true);
        let m = dirs.get(dh); if (!m) dirs.set(dh, m = new Map());
        m.set(fh, data);
      }
      return {base, dirs};
    })());
    return this.indexes.get(key);
  }

  async _locate(path) {
    path = path.toLowerCase();
    const parts = path.split('/'), top = parts[0];
    const cat = CATEGORIES[top];
    if (cat === undefined) throw new Error(`unknown category: ${path}`);
    let ex = 'ffxiv';
    if (['bg', 'bgcommon', 'music', 'cut'].includes(top) && parts.length > 1 && /^ex\d+$/.test(parts[1])) ex = parts[1];
    const cut = path.lastIndexOf('/');
    const {base, dirs} = await this._index(cat, ex);
    return {base, data: dirs.get(pathHash(path.slice(0, cut)))?.get(pathHash(path.slice(cut + 1)))};
  }

  async exists(path) { return (await this._locate(path)).data !== undefined; }

  /** The file's bytes (Uint8Array). Textures come back with their first LOD only (the full-size mip), unless
   *  `allLods` (cubemaps and arrays: their first LOD holds only the first face). */
  async read(path, {allLods = false} = {}) {
    const {base, data} = await this._locate(path);
    if (data === undefined) throw new Error(`not in the game: ${path}`);
    const dat = await this.getFile(`${base}.dat${(data >>> 1) & 7}`);
    const offset = (data & ~0xF) * 8;  // may pass 2^31: plain arithmetic, not bit ops
    const head = new DataView(await dat.slice(offset, offset + 0x18).arrayBuffer());
    const hsize = head.getUint32(0, true), type = head.getUint32(4, true), usize = head.getUint32(8, true);
    const header = new DataView(await dat.slice(offset, offset + hsize).arrayBuffer());
    const at = offset + hsize;  // the blocks start here
    if (type === 2) return this._standard(dat, at, header, usize);
    if (type === 3) return this._model(dat, at, header);
    if (type === 4) return this._texture(dat, at, header, allLods);
    throw new Error(`file type ${type} for ${path}`);
  }

  /** Read `size` bytes at `pos` in one go and unpack the blocks starting at `offsets` (relative to `pos`), in order. */
  static async _blocks(dat, pos, size, offsets) {
    const buf = new Uint8Array(await dat.slice(pos, pos + size).arrayBuffer());
    const v = new DataView(buf.buffer);
    return Promise.all(offsets.map(o => {
      const csize = v.getUint32(o + 8, true), usize = v.getUint32(o + 12, true), hs = 16;  // block header: size, 0, csize, usize
      return csize === 32000 ? buf.slice(o + hs, o + hs + usize) : inflate(buf.subarray(o + hs, o + hs + csize));
    }));
  }

  static _concat(chunks, limit = Infinity) {
    const n = Math.min(limit, chunks.reduce((a, c) => a + c.length, 0));
    const out = new Uint8Array(n); let p = 0;
    for (const c of chunks) { if (p >= n) break; out.set(c.subarray(0, n - p), p); p += c.length; }
    return out;
  }

  async _standard(dat, at, h, usize) {
    const n = h.getUint32(0x14, true), offs = [];
    let end = 0;
    for (let i = 0; i < n; i++) {
      const o = h.getUint32(0x18 + i * 8, true), cs = h.getUint16(0x18 + i * 8 + 4, true);
      offs.push(o); end = Math.max(end, o + cs);
    }
    return Repo._concat(await Repo._blocks(dat, at, end, offs), usize);
  }

  async _texture(dat, at, h, allLods = false) {
    // LOD entries: compressed offset, compressed size, decompressed size, first block, block count.
    const nlod = h.getUint32(0x14, true), bstart = 0x18 + nlod * 20;
    const lod = i => [0, 1, 2, 3, 4].map(k => h.getUint32(0x18 + i * 20 + k * 4, true));
    const offs = []; let end = 0;
    for (let i = 0; i < (allLods ? nlod : 1); i++) {  // LOD 0 holds the full-size mip; usually that is all we need
      const [coff, csize, , bofs, bcnt] = lod(i);
      let pos = coff;
      for (let b = 0; b < bcnt; b++) { offs.push(pos); pos += h.getUint16(bstart + (bofs + b) * 2, true); }
      end = Math.max(end, coff + csize, pos);
    }
    const texHeader = new Uint8Array(await dat.slice(at, at + lod(0)[0]).arrayBuffer());  // the .tex header, stored raw
    const blocks = await Repo._blocks(dat, at, end, offs);
    return Repo._concat([texHeader, ...blocks]);
  }

  async _model(dat, at, h) {
    let p = 0x18;
    const arr = (bytes, n) => Array.from({length: n}, () => { const v = bytes === 4 ? h.getUint32(p, true) : bytes === 2 ? h.getUint16(p, true) : h.getUint8(p); p += bytes; return v; });
    // sections: stack, runtime, vertex buffers ×3, edge geometry ×3, index buffers ×3
    arr(4, 11); const csizes = arr(4, 11), offs = arr(4, 11), bidx = arr(2, 11), bnum = arr(2, 11);
    const [vdecl, nmat] = arr(2, 2), [nlod, ibstream, edge] = arr(1, 4);
    const bsizes = arr(2, bnum.reduce((a, b) => a + b, 0));
    const section = async i => {
      if (!bnum[i]) return new Uint8Array(0);
      const rel = []; let pos = 0;
      for (let b = bidx[i]; b < bidx[i] + bnum[i]; b++) { rel.push(pos); pos += bsizes[b]; }
      return Repo._concat(await Repo._blocks(dat, at + offs[i], Math.max(pos, csizes[i]), rel));
    };
    const secs = await Promise.all(Array.from({length: 11}, (_, i) => section(i)));
    const [stack, runtime] = secs;
    const base = 0x44 + stack.length + runtime.length, body = [];
    const vo = [], io = [], vs = [], is = [];
    let len = 0;
    for (let l = 0; l < 3; l++) {
      const vb = secs[2 + l], ib = secs[8 + l];
      vo.push(base + len); vs.push(vb.length); body.push(vb); len += vb.length;
      io.push(base + len); is.push(ib.length); body.push(ib); len += ib.length;
    }
    const hdr = new DataView(new ArrayBuffer(0x44));
    hdr.setUint32(0, h.getUint32(0x0C, true), true);  // the mdl version sits where other files keep a block count
    hdr.setUint32(4, stack.length, true); hdr.setUint32(8, runtime.length, true);
    hdr.setUint16(12, vdecl, true); hdr.setUint16(14, nmat, true);
    [...vo, ...io, ...vs, ...is].forEach((v, i) => hdr.setUint32(16 + i * 4, v, true));
    hdr.setUint8(0x40, nlod); hdr.setUint8(0x41, ibstream); hdr.setUint8(0x42, edge);
    return Repo._concat([new Uint8Array(hdr.buffer), stack, runtime, ...body]);
  }
}
