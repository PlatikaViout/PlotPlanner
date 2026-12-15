// The game's Excel sheets (EXH header + EXD pages): item names, icons, categories, dyes, house parts.

const NUM = {1: ['getUint8', 1], 2: ['getInt8', 1], 3: ['getUint8', 1], 4: ['getInt16', 2], 5: ['getUint16', 2],
  6: ['getInt32', 4], 7: ['getUint32', 4], 9: ['getFloat32', 4], 0xA: ['getBigInt64', 8], 0xB: ['getBigUint64', 8]};
const utf8 = new TextDecoder();

export class Sheet {
  static async load(repo, name, lang = 'en') {
    const s = new Sheet(); name = name.toLowerCase();
    const exh = await repo.read(`exd/${name}.exh`), h = new DataView(exh.buffer, exh.byteOffset, exh.byteLength);
    if (utf8.decode(exh.subarray(0, 4)) !== 'EXHF') throw new Error(`not a sheet header: ${name}`);
    s.rowSize = h.getUint16(6); const ncol = h.getUint16(8), npage = h.getUint16(10), nlang = h.getUint16(12);
    let p = 0x20;
    s.cols = [];
    for (let i = 0; i < ncol; i++, p += 4) s.cols.push([h.getUint16(p), h.getUint16(p + 2)]);
    const pages = [];
    for (let i = 0; i < npage; i++, p += 8) pages.push(h.getUint32(p));
    const langs = Array.from({length: nlang}, (_, i) => h.getUint16(p + i * 2, true));
    const suffix = !langs.length || (langs.length === 1 && langs[0] === 0) ? '' : '_' + lang;
    s.rows = new Map();  // row id -> DataView of the row (fixed part, then its strings)
    for (const exd of await Promise.all(pages.map(start => repo.read(`exd/${name}_${start}${suffix}.exd`)))) {
      const d = new DataView(exd.buffer, exd.byteOffset, exd.byteLength), isize = d.getUint32(8);
      for (let i = 0x20; i < 0x20 + isize; i += 8) {
        const id = d.getUint32(i), off = d.getUint32(i + 4), size = d.getUint32(off);
        s.rows.set(id, new DataView(exd.buffer, exd.byteOffset + off + 6, size));
      }
    }
    return s;
  }

  has(id) { return this.rows.has(id); }

  /** The row's columns, in sheet order: strings, numbers (64-bit as BigInt), booleans for packed bits. */
  row(id) { return this.cols.map((_, i) => this.cell(id, i)); }

  /** One column of a row (for a pass over every item: a whole row is 90 columns, a few of them texts). */
  cell(id, col) {
    const d = this.rows.get(id), [type, off] = this.cols[col];
    if (!d) throw new Error(`no row ${id}`);
    if (type === 0) {
      const start = d.getUint32(off) + this.rowSize, bytes = new Uint8Array(d.buffer, d.byteOffset + start, d.byteLength - start);
      return utf8.decode(bytes.subarray(0, bytes.indexOf(0)));
    }
    if (type >= 0x19 && type <= 0x20) return !!(d.getUint8(off) & (1 << (type - 0x19)));
    if (type === 1) return !!d.getUint8(off);
    return d[NUM[type][0]](off);  // big-endian
  }
}

const cache = new WeakMap();  // repo -> Map(name|lang -> Promise<Sheet>)
/** A sheet, parsed once per repo. */
export function sheet(repo, name, lang = 'en') {
  if (!cache.has(repo)) cache.set(repo, new Map());
  const m = cache.get(repo), key = `${name}|${lang}`;
  if (!m.has(key)) m.set(key, Sheet.load(repo, name, lang));
  return m.get(key);
}
