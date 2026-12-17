// The page's side of the importer: talks to worker.js, and remembers the game folder between visits where the
// browser allows it (a directory handle kept in IndexedDB; Chrome and Edge).

// Several workers: on a first visit every model, the house, the characters and the item list are built from the game
// files, and one worker built them one after another (147 models: 11 s). Each request goes to one worker picked by what
// it asks for, so the same model asked twice meets its first build there (worker.js's inflight); the folder and the
// texture detail go to all of them.
const WORKERS = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
const BROADCAST = new Set(['init', 'textureSize']), SHEETS = new Set(['catalog', 'fixtures', 'gear']);
const lookOf = spec => 'character' + JSON.stringify({...spec, gear: null});
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

export class GameClient {
  constructor() {
    this.pending = new Map(); this.next = 1;
    this.workers = Array.from({length: WORKERS}, () => {
      const w = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
      w.onmessage = ({data}) => {
        if (data.log !== undefined) return console.debug('[game]', data.log);
        const p = this.pending.get(data.id);
        if (!p) return;
        this.pending.delete(data.id);
        data.error === undefined ? p.resolve(data.result) : p.reject(new Error(data.error));
      };
      w.onerror = e => {
        const err = new Error(`the game reader stopped: ${e.message || 'worker error'}`);
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
      };
      return w;
    });
  }
  /** One request to one worker. The item list, the house options and the gear list (thousands of small reads) always go
   *  to the first, which keeps their sheets; anything else by its arguments. A character by who it is, not by its
   *  outfit: that worker still has the pictures of the face, hair and body, and another outfit is there in a second, not
   *  five. */
  callOn(w, op, args) {
    const id = this.next++;
    return new Promise((resolve, reject) => { this.pending.set(id, {resolve, reject}); w.postMessage({id, op, args}); });
  }
  call(op, ...args) {
    if (BROADCAST.has(op)) return Promise.all(this.workers.map(w => this.callOn(w, op, args))).then(r => r[0]);
    const i = SHEETS.has(op) ? 0 : hash(op === 'character' ? lookOf(args[0]) : op + JSON.stringify(args)) % this.workers.length;
    return this.callOn(this.workers[i], op, args);
  }
  /** Start reading a game folder (a source, see folder.js); resolves to {version}. */
  async init(source) { this.info = await this.call('init', source); return this.info; }
  catalog() { return this.call('catalog'); }
  fixtures() { return this.call('fixtures'); }
  /** Every piece of gear a character can wear: arrays, see gearList in gear.js. */
  gear() { return this.call('gear'); }
  /** PNG Blob or null. */
  icon(iconId) { return this.call('icon', iconId); }
  /** ArrayBuffer (.glb) or null if it isn't a housing item. */
  model(itemId, materialItem = 0) { return this.call('model', itemId, materialItem); }
  /** ArrayBuffer (.glb) of the house interior for {houseSize, interiorFixture, exteriorFixture}. */
  shell(spec) { return this.call('shell', spec); }
  /** ArrayBuffer of floats, nine to a triangle (none: nothing in the way), or null if it isn't a housing item: what a
   *  character walks on and bumps into, of an item (its id) or a house (what shell() takes). An item's begins with one
   *  more float, from how far it settles onto the floor. See collision.js. */
  collision(of) { return this.call('collision', of); }
  /** An effect's file (.avfx), and a texture of one's as {width, height, data: RGBA}: see fx.js. */
  effect(path) { return this.call('effect', path); }
  effectTexture(path) { return this.call('effectTexture', path); }
  /** ArrayBuffer: the room's reflection cubemap, a u32 face size then six RGBA faces (+x, -x, +y, -y, +z, -z). */
  envMap(path) { return this.call('envMap', path); }
  /** The game renderer's lookup tables: {attenuation: Uint8Array(256), sssKernel: Uint8Array} (worker.js tables). */
  tables() { return this.call('tables'); }
  /** A light's mask texture, its red channel at most 128 a side: {w, h, data: Uint8Array} or null (worker.js lightMask). */
  lightMask(path) { return this.call('lightMask', path); }
  /** Texture detail for models built from now on: 512 (standard) or 4096 (the game's own sizes). */
  textureSize(size) { return this.call('textureSize', size); }
  /** ArrayBuffer (.glb), skinned and animated, of a player character: {race, face, hair, tail, colors}, or of a minion:
   *  {minion} (chara.js). `keep`: one every start needs, kept in the browser for good (worker.js). */
  character(spec, keep = false) { return this.call('character', spec, keep); }
  close() { for (const w of this.workers) w.terminate(); }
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
