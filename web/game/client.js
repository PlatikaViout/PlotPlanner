// The page's side of the importer: talks to worker.js, and remembers the game folder between visits where the
// browser allows it (a directory handle kept in IndexedDB; Chrome and Edge).

export class GameClient {
  constructor() {
    this.worker = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
    this.pending = new Map(); this.next = 1;
    this.worker.onmessage = ({data}) => {
      if (data.log !== undefined) return console.debug('[game]', data.log);
      const p = this.pending.get(data.id);
      if (!p) return;
      this.pending.delete(data.id);
      data.error === undefined ? p.resolve(data.result) : p.reject(new Error(data.error));
    };
    this.worker.onerror = e => {
      const err = new Error(`the game reader stopped: ${e.message || 'worker error'}`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
  }
  call(op, ...args) {
    const id = this.next++;
    return new Promise((resolve, reject) => { this.pending.set(id, {resolve, reject}); this.worker.postMessage({id, op, args}); });
  }
  /** Start reading a game folder (a source, see folder.js); resolves to {version}. */
  async init(source) { this.info = await this.call('init', source); return this.info; }
  catalog() { return this.call('catalog'); }
  fixtures() { return this.call('fixtures'); }
  /** PNG Blob or null. */
  icon(iconId) { return this.call('icon', iconId); }
  /** ArrayBuffer (.glb) or null if it isn't a housing item. */
  model(itemId, materialItem = 0) { return this.call('model', itemId, materialItem); }
  /** ArrayBuffer (.glb) of the house interior for {houseSize, interiorFixture, exteriorFixture}. */
  shell(spec) { return this.call('shell', spec); }
  /** ArrayBuffer: the room's reflection cubemap, a u32 face size then six RGBA faces (+x, -x, +y, -y, +z, -z). */
  envMap(path) { return this.call('envMap', path); }
  /** The game renderer's lookup tables: {attenuation: Uint8Array(256)} (worker.js tables). */
  tables() { return this.call('tables'); }
  /** A light's mask texture, its red channel at most 128 a side: {w, h, data: Uint8Array} or null (worker.js lightMask). */
  lightMask(path) { return this.call('lightMask', path); }
  /** Texture detail for models built from now on: 512 (standard) or 4096 (the game's own sizes). */
  textureSize(size) { return this.call('textureSize', size); }
  /** ArrayBuffer (.glb) of a player character, skinned and animated: {race, face, hair, tail, colors} (chara.js). */
  character(spec) { return this.call('character', spec); }
  close() { this.worker.terminate(); }
}

export const canKeepFolder = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('plot-planner', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
}
async function kv(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('kv', mode), r = fn(t.objectStore('kv'));
    t.oncomplete = () => { d.close(); resolve(r.result); }; t.onerror = () => { d.close(); reject(t.error); };
  });
}
/** Small values kept between visits (IndexedDB: unlike localStorage it takes file handles). */
export const store = {
  get: k => kv('readonly', s => s.get(k)).catch(() => undefined),
  put: (k, v) => kv('readwrite', s => s.put(v, k)).catch(e => console.warn('could not store', k, e)),
  del: k => kv('readwrite', s => s.delete(k)).catch(() => {}),
};
/** The game folder handle from the last visit, or null. */
export const savedFolder = () => kv('readonly', s => s.get('gameFolder')).catch(() => null).then(h => h ?? null);
export const saveFolder = h => kv('readwrite', s => s.put(h, 'gameFolder')).catch(e => console.warn('could not remember the game folder', e));
