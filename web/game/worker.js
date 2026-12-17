// The importer, run in a worker so the page stays responsive while it reads the game. Requests come from
// client.js as {id, op, args}; answers go back as {id, result} or {id, error}.
//
// Everything built is kept in the browser's Cache Storage, per game version: the next visit (or the next time a
// model is needed) reads it from there instead of the game. A game patch means a new version and a fresh cache.

import {Repo} from './sqpack.js';
import {GameLibrary} from './library.js';
import {fileGetter} from './folder.js';
import {encodeImage} from './encode.js';
import {decodeTex} from './textures.js';

const FORMAT = 53;  // bump when the builder's output changes, so old cached files are not used
const PREFIX = 'plot-planner-game/';
const CHARA_FORMAT = 55;  // bump when chara.js output changes (characters only, the furniture cache stays)
const COLLISION_FORMAT = 3;  // bump when collision.js output changes
let lib = null, store = null, version = null;
const inflight = new Map();  // cache key -> Promise, so the same model asked for twice is built once

const log = msg => postMessage({log: msg});

async function openStore() {
  if (!self.caches) return null;  // e.g. a page opened from file://
  try {
    const name = `${PREFIX}${FORMAT}/${version}`;
    for (const n of await caches.keys()) if (n.startsWith(PREFIX) && n !== name) await caches.delete(n);
    return await caches.open(name);
  } catch (e) { log(`no cache: ${e.message}`); return null; }  // private windows may refuse
}

const urlOf = key => `${self.location.origin}/${PREFIX}${key}`;
/** The cached bytes for `key` (ArrayBuffer, or null for "nothing there"), else make(), store and return it (`marks`: more
 *  headers to store it with). */
function cached(key, type, make, marks = {}) {
  if (inflight.has(key)) return inflight.get(key);
  const url = urlOf(key);
  const p = (async () => {
    const hit = store && await store.match(url);
    if (hit) return hit.headers.get('x-none') ? null : hit.arrayBuffer();
    const bytes = await make();
    const res = bytes ? new Response(bytes, {headers: {'content-type': type, ...marks}}) : new Response('', {headers: {'x-none': '1'}});
    if (store) await store.put(url, res.clone()).catch(e => log(`cache: ${e.message}`));
    return bytes ? res.arrayBuffer() : null;
  })();
  inflight.set(key, p);
  p.finally(() => inflight.delete(key));
  return p;
}
/** By who they are (their settings, without the gear): the character last shown straight from the cache. It holds the
 *  pictures of the face, hair, skin and gear, encoded: the next outfit takes them from there, instead of making them all
 *  again (the first one after a start that built nothing). */
const shown = new Map();
async function usePictures(who) {
  const key = shown.get(who); shown.delete(who);
  if (!key) return;
  try { const hit = await store?.match(urlOf(key)); if (hit) lib.addImages(await hit.arrayBuffer()); } catch (e) { log(`cache: ${e.message}`); }  // (then they're made)
}
/** The characters kept: those every start needs, and the last made (about 10 MB each, and every outfit tried on is one). */
const KEPT_CHARACTERS = 24;
async function trimCharacters() {
  try {
    const worn = [];  // (the oldest first)
    for (const r of await store?.keys() ?? []) {
      if (!r.url.includes(`/${PREFIX}character/`)) continue;
      if (!r.url.includes(`/${CHARA_FORMAT}-`) || !(await store.match(r))?.headers.get('x-keep')) worn.push(r);
    }
    for (const r of worn.slice(0, -KEPT_CHARACTERS)) await store.delete(r);
  } catch (e) { log(`cache: ${e.message}`); }
}
const enc = new TextEncoder(), dec = new TextDecoder();
// Models built with more texture detail are kept apart; standard ones keep their old names.
// The size is taken when a request arrives and passed down: read after the build's first waits, a change of texture detail
// meanwhile (broadcast to every worker) built one size and stored it under the other's name, for good.
const detail = (size = lib.textureSize) => size === 512 ? '' : `-t${size}`;
async function cachedJson(key, make) {
  const b = await cached(key, 'application/json', async () => enc.encode(JSON.stringify(await make())));
  return JSON.parse(dec.decode(b));
}
async function digest(obj) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(JSON.stringify(obj))));
  return [...h.subarray(0, 12)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** What a house's shell is built from, and kept by. v: bump when the shells change but the furniture doesn't (2: apartments,
 *  which were built as a medium house). */
const shellKey = spec => ({v: 2, houseSize: spec.houseSize, interiorFixture: spec.interiorFixture ?? [],
                           exteriorFixture: (spec.exteriorFixture ?? []).filter(f => f.type === 'Window' || f.type === 'Door')});

const OPS = {
  /** Use the game folder `source` (see folder.js): {version}, or an error saying what is wrong with it. */
  async init(source) {
    const getFile = fileGetter(source), repo = new Repo(getFile);
    version = await repo.version();
    if (!version) throw new Error('That folder is not the game folder: ffxivgame.ver is missing.');
    if (!await getFile('sqpack/ffxiv/0a0000.win32.index'))
      throw new Error('The game data (sqpack/ffxiv) is missing from this folder.');
    lib = new GameLibrary(repo, {encodeImage, log});
    store = await openStore();
    return {version};
  },
  catalog: () => cachedJson('catalog.json', () => lib.catalog()),
  fixtures: () => cachedJson('fixtures-3.json', () => lib.fixtures()),  // -3: bump when the house options change (2: apartments, 3: sizes per style)
  gear: () => cachedJson('gear-3.json', () => lib.gear()),  // -3: bump when gearList's output changes
  async icon(iconId) {
    const b = await cached(`icon/${iconId}.png`, 'image/png', async () => (await lib.icon(iconId))?.bytes);
    return b && new Blob([b], {type: 'image/png'});
  },
  /** Texture detail for what is built from now on: 512 (standard) or 4096 (the game's own sizes), see GlbBuilder. */
  textureSize(size) { lib.textureSize = size === 4096 ? 4096 : 512; },
  model(itemId, materialItem) {
    const size = lib.textureSize;
    return cached(`model/${itemId}-${materialItem || 0}${detail(size)}.glb`, 'model/gltf-binary', () => lib.model(itemId, materialItem || null, size));
  },
  /** A character's .glb (see buildCharacter) or a minion's; `keep`: every start needs it (trimCharacters). */
  async character(spec, keep) {
    // (The minions by name: an older library, still in the browser's cache, would leave a character under the digest.)
    const key = `character/${CHARA_FORMAT}-${spec.minion ? `minion-${spec.minion}` : await digest(spec)}.glb`, who = JSON.stringify({...spec, gear: null});
    let made = false;
    const glb = await cached(key, 'model/gltf-binary', async () => { made = true; await usePictures(who); return lib.character(spec); }, keep ? {'x-keep': '1'} : {});
    if (made) trimCharacters(); else shown.set(who, key);
    return glb;
  },
  /** The room's reflection cubemap (an EnvLocation .tex): six RGBA faces of `size`², one after the other
   *  (+x, -x, +y, -y, +z, -z, as the game stores them), after a u32 size. */
  envMap(path) {
    return cached(`env/${path}.bin`, 'application/octet-stream', async () => {
      const data = await lib.repo.read(path, {allLods: true});
      const faces = [0, 1, 2, 3, 4, 5].map(i => decodeTex(data, 256, i)), size = faces[0].width;
      const out = new Uint8Array(4 + size * size * 4 * 6);
      new DataView(out.buffer).setUint32(0, size, true);
      faces.forEach((f, i) => out.set(f.data, 4 + i * size * size * 4));
      return out;
    });
  },
  /** The renderer's own lookup textures (common/graphics/texture, named in the game's executable), raw:
   *  attenuation: the lights' falloff table, 256 bytes over d² / range² (pointlighting.shpk g_SamplerAttenuation);
   *  sssKernel: the skin blur's kernels, 32×64 RGBA half floats (a row per subsurface profile; see SSS_KERNEL). */
  async tables() {
    const raw = async path => { const d = await lib.repo.read(path); return d.subarray(new DataView(d.buffer, d.byteOffset).getUint32(0x1C, true) || 0x50); };
    return {attenuation: (await raw('common/graphics/texture/-attenuation.tex')).slice(0, 256),
            sssKernel: (await raw('common/graphics/texture/-sss_kernel_ssst.tex')).slice(0, 32 * 64 * 8)};
  },
  /** A light's mask texture (a plane light's: the window's opening and bars), its red channel at most 128 pixels a side
   *  (box-filtered): {w, h, data: Uint8Array(w × h)}, rows from the top. null if it can't be read. */
  async lightMask(path) {
    const b = await cached(`mask/${path}.bin`, 'application/octet-stream', async () => {
      const data = await lib.repo.read(path);  // a read that fails throws: not kept, asked again later
      let img;
      try { img = decodeTex(data, 4096); } catch { return null; }  // a format it can't read: kept as none
      const f = Math.max(1, Math.ceil(Math.max(img.width, img.height) / 128)), w = Math.max(1, Math.floor(img.width / f)), h = Math.max(1, Math.floor(img.height / f));
      const out = new Uint8Array(8 + w * h), v = new DataView(out.buffer);
      v.setUint32(0, w, true); v.setUint32(4, h, true);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) sum += img.data[(Math.min(y * f + j, img.height - 1) * img.width + Math.min(x * f + i, img.width - 1)) * 4];
        out[8 + y * w + x] = Math.round(sum / (f * f));
      }
      return out;
    });
    if (!b) return null;
    const v = new DataView(b), w = v.getUint32(0, true), h = v.getUint32(4, true);
    return {w, h, data: new Uint8Array(b, 8, w * h)};
  },
  async shell(spec) {
    const size = lib.textureSize, key = shellKey(spec);
    return cached(`shell/${await digest(key)}${detail(size)}.glb`, 'model/gltf-binary', () => lib.shell(key, size));
  },
  /** An effect's file (.avfx) as it is, and one of its textures as {width, height, data: RGBA}: pixels, not a picture (a
   *  browser drops the colour where a picture is see-through, which the effects need; `#3` after the path: the fourth of a
   *  cube's six). Read from the game each time: quick. */
  async effect(path) { return (await lib.repo.read(path)).slice(); },
  async effectTexture(path) { const [file, face = 0] = path.split('#'), {width, height, data} = decodeTex(await lib.repo.read(file), 4096, +face); return {width, height, data}; },
  /** What a character walks on and bumps into (collision.js): an item's (by its id; its float distance first) or a
   *  house's (by its spec, as shell). */
  async collision(of) {
    const key = typeof of === 'object' && shellKey(of);
    return cached(`collision/${COLLISION_FORMAT}-${key ? await digest(key) : of}.bin`, 'application/octet-stream', () => key ? lib.shellCollision(key) : lib.collision(of));
  },
};

onmessage = async ({data: {id, op, args}}) => {
  try {
    if (op !== 'init' && !lib) throw new Error('no game folder yet');
    const result = await OPS[op](...args);
    // Keep the textures encoded for one house from piling up over a long session.
    if (lib && lib.images.size > 3000) lib.images.clear();
    postMessage({id, result});  // copied, not transferred: a buffer may go to two requests for the same model
  } catch (e) {
    console.error(e);
    postMessage({id, error: e.message || String(e)});
  }
};
