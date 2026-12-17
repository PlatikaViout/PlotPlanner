// glTF (.glb) builder for the game's scene files: meshes, materials, textures and lights.
//
// Images are encoded by `encodeImage(img, kind)` -> Promise<{bytes: Uint8Array, mime}>, with img = {width, height,
// data (RGBA)} and kind 'png' (keeps alpha) or 'jpg': a canvas in the browser (see encode.js), anything in tests.

import {parseMdl, lodMeshes, meshArrays} from './mdl.js';
import {parts, lights, obset, obsetOn, obsetParts, eulerToQuat} from './sgb.js';
import {parseMtrl, decodeTex, blendedLayers, resize, shrink, K_LAYERS, V_LAYERS_MULTI, C_EMISSIVE_COLOR, C_EMISSIVE_COLOR1, C_UV_SCROLL} from './textures.js';

const SKIP_SHADERS = new Set();
// lightshaft.shpk's material constants (g_MaterialParameter; lightshaft.shpk's own table: cb0[0].xyz the shaft's length
// along its local axis, cb0[1].xyz and cb0[2].xyz the directions its dust texture runs along per metre, cb0[2].w a
// strength, cb0[3].xyz its colour, cb0[3].w its brightness seen edge-on, cb0[4].xy the dust's scroll).
const SH_AXIS = 0x827BDD09, SH_U = 0x5926A043, SH_V = 0xC02FF1F9, SH_GAIN = 0x17A52926, SH_EDGE = 0x71DBDA81, SH_COLOR = 0xD27C58B9;
const SH_SCROLL = 0x14D8E13D;  // the dust's scroll: whole texture lengths (U, V) per unit of the game's shaft time
const SH_STREAKS = 0x213CB439, SH_DUST = 0x563B84AF;  // its samplers: g_Sampler0 the streaks, g_Sampler1 the dust
// water.shpk constants (as read from pools and fountains): the water's colour, its deep colour, the wave map's tiling
// and its scroll speed.
const W_COLOR = 0xBA163700, W_DEEP = 0xD315E728, W_TILE = 0x4AD899B7, W_SPEED = 0x0FF95B0C;
// Shader key that makes bg materials multiply the diffuse by vertex colour (e.g. tinted flowers).
const K_VERTEX_TINT = 0x4F4F0636, V_VERTEX_TINT = 0xBD94649A;
// g_SSAOMask and g_MultiSSAOMask (the second layer's): how much of the AO a surface takes, 1 by default in bg.shpk,
// bgcolorchange, bgprop, bguvscroll and crystal. The G-buffer pass writes min(sky sign, g_SSAOMask) to GBuffer3's
// alpha, or for two-layer materials lerp(g_SSAOMask, g_MultiSSAOMask, saturate(vertex alpha)) (bg_0065.asm 209-211,
// bg_0188.asm 284-288). The Minimalist shell's walls and the placeholder wall and floor 0.4, its wood 0.5; most
// fixtures and furniture 1, some furniture 0-0.8.
const C_SSAO_MASK = 0xB7FA33E2, C_SSAO_MASK_MULTI = 0x926E860D;
// The glare weight (bg.shpk's cb0[19].y, 1 by default): how much of a surface's glow the game's glare spreads around
// it. The G-buffer pass writes it beside the glow (GBuffer4's alpha, max(weight, 2/255), bg_0060.asm). Window and door
// glass 1, the door's bil_com_m0000_5n 0.7, the Simple Arched Window's 0.5 (see the viewer's glare pass, GLARE).
const C_GLARE = 0xBFE9D12D;
const NORMAL_MAP_SIZE = 256, EMISSIVE_MAP_SIZE = 256;
export const WALL_SLOT = '/dyna/mat/wl/', FLOOR_SLOT = '/dyna/mat/fl/';
const k4 = k => String(k).padStart(4, '0');

/** Material of an interior wall (HousingInterior type 9) or floor (type 10) fixture. */
export function interiorMaterial(slot, key) {
  const kind = slot === WALL_SLOT ? 'wl' : 'fl';
  return `bgcommon/hou/dyna/mat/${kind}/${k4(key)}/material/rom_${kind}_2${k4(key)}a.mtrl`;
}
export const srgbToLinear = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const r4 = x => Math.round(x * 1e4) / 1e4, r3 = x => Math.round(x * 1e3) / 1e3;

/** Game bg normal maps keep only X/Y (red/green, DirectX convention). Rebuild Z and flip green for glTF. */
export function normalMap(img, maxSize = NORMAL_MAP_SIZE) {
  img = shrink(img, maxSize);
  const d = img.data, out = new Uint8Array(d.length);
  for (let i = 0; i < d.length; i += 4) {
    const x = d[i] / 127.5 - 1, y = d[i + 1] / 127.5 - 1, z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
    out[i] = d[i]; out[i + 1] = 255 - d[i + 1]; out[i + 2] = Math.floor(z * 127.5 + 127.5); out[i + 3] = 255;
  }
  return {width: img.width, height: img.height, data: out};
}

export const opaque = img => { const d = img.data.slice(); for (let i = 3; i < d.length; i += 4) d[i] = 255; return {...img, data: d}; };

/** The images in a .glb whose builder was `named`, encoded: [their key (see _texture), {bytes, mime}] each. */
export function* glbImages(glb) {
  const v = new DataView(glb), len = v.getUint32(12, true), {images, bufferViews} = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, len)));
  for (const {bufferView, mimeType, extras} of images ?? []) {
    const {byteOffset, byteLength} = bufferViews[bufferView];
    if (extras?.key) yield [extras.key, {bytes: new Uint8Array(glb, 28 + len + byteOffset, byteLength), mime: mimeType}];
  }
}

export class GlbBuilder {
  /** `images`: a Map shared between builders (key -> Promise of encoded image or null), so a texture used by many
   *  models is decoded and encoded once. */
  /** `textureSize`: the largest colour texture kept (pixels across); normal maps get half, at least 256. */
  constructor(repo, {swaps = {}, encodeImage, images = new Map(), textureSize = 512} = {}) {
    this.repo = repo; this.swaps = swaps; this.encodeImage = encodeImage; this.imageCache = images; this.textureSize = textureSize;
    this.chunks = []; this.binLength = 0;
    this.views = []; this.accs = []; this.meshes = []; this.nodes = []; this.mats = []; this.meshCache = new Map();
    this.images = []; this.textures = []; this.texIndex = new Map(); this.warnings = [];
    this.lights = []; this.ext = new Set();
  }

  _append(bytes) {
    const pad = (4 - this.binLength % 4) % 4;
    if (pad) { this.chunks.push(new Uint8Array(pad)); this.binLength += pad; }
    const off = this.binLength;
    this.chunks.push(bytes); this.binLength += bytes.length;
    return off;
  }

  _add(arr, comp, type, target, minmax = false) {
    const off = this._append(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
    this.views.push({buffer: 0, byteOffset: off, byteLength: arr.byteLength, target});
    const n = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4}[type];
    const a = {bufferView: this.views.length - 1, componentType: comp, count: arr.length / n, type};
    if (minmax) {
      a.min = [Infinity, Infinity, Infinity]; a.max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < arr.length; i += 3) for (let c = 0; c < 3; c++) {
        if (arr[i + c] < a.min[c]) a.min[c] = arr[i + c];
        if (arr[i + c] > a.max[c]) a.max[c] = arr[i + c];
      }
    }
    this.accs.push(a); return this.accs.length - 1;
  }

  async mesh(path) {
    if (this.meshCache.has(path)) return this.meshCache.get(path);
    const data = await this.repo.read(path), info = parseMdl(data), lod = info.lods[0];
    const matbase = this.mats.length;
    for (const name of info.materials) this.mats.push(await this.material(name));
    const prims = [], plain = new Set(lodMeshes(info));
    for (const i of lodMeshes(info, 0, true)) {
      const m = info.meshes[i];
      const extras = m.mat < info.materials.length ? this.mats[matbase + m.mat].extras ?? {} : {};
      if (SKIP_SHADERS.has(extras.shader)) continue;
      if (!plain.has(i) && extras.shader !== 'lightshaft.shpk') continue;  // the shaft range, its material not read: not a solid sheet
      let {pos, posW, nrm, uv, uv1, col, idx} = meshArrays(data, m, lod);
      // A light shaft (a window's beam of daylight: lightshaft.shpk): crossed sheets, drawn added to the picture. The
      // vertex colour's red is how far along the shaft a vertex lies (0 at the window, 1 at its end: the game's shader
      // swings that end along the daylight's direction), its alpha the vertex's brightness.
      if (extras.shader === 'lightshaft.shpk') {
        if (!pos?.length || !idx.length || !col || !nrm) continue;  // the game's shader turns the normal (none: no facing)
        const sc = new Float32Array(col.length / 2);
        for (let v = 0; v < sc.length / 2; v++) { sc[v * 2] = col[v * 4]; sc[v * 2 + 1] = col[v * 4 + 3]; }
        const attributes = {POSITION: this._add(pos, 5126, 'VEC3', 34962, true), _SHAFT: this._add(sc, 5126, 'VEC2', 34962)};
        attributes.NORMAL = this._add(nrm, 5126, 'VEC3', 34962);
        if (uv) attributes.TEXCOORD_0 = this._add(uv, 5126, 'VEC2', 34962);
        prims.push({attributes, indices: this._add(idx, 5123, 'SCALAR', 34963), material: matbase + m.mat});
        continue;
      }
      // Water: only surfaces facing up (the level of a pool, pond, bathtub or tank). The game also uses its water
      // material for aquarium tank sides and showcase glass, which drawn this way came out as milky, striped sheets
      // hiding the fish and the shelves.
      if (extras.shader === 'water.shpk' && nrm && idx.length) {
        const up = [];
        for (let t = 0; t < idx.length; t += 3)
          if (nrm[idx[t] * 3 + 1] + nrm[idx[t + 1] * 3 + 1] + nrm[idx[t + 2] * 3 + 1] > 3 * 0.7) up.push(idx[t], idx[t + 1], idx[t + 2]);
        idx = new idx.constructor(up);
      }
      if (!pos || !pos.length || !idx.length) continue;
      const attributes = {POSITION: this._add(pos, 5126, 'VEC3', 34962, true)};
      if (nrm) attributes.NORMAL = this._add(nrm, 5126, 'VEC3', 34962);
      if (uv) attributes.TEXCOORD_0 = this._add(uv, 5126, 'VEC2', 34962);
      // The bg shaders' ambient strength per vertex, kept in the position's w (0.25-1 on furniture, 0.6-1 on a house's
      // walls, stairs and door frames): their G-buffer vertex shaders pass |m_SkyVisibility| × position.w on (the
      // instance's, g_InstancingData; bg_0023, bgcolorchange_0005, bguvscroll, bgcrestchange, bgprop alike: TEXCOORD4.w),
      // the pixel shaders write it to G-buffer 3.z (saturated), and the room composite multiplies the ambient zone's
      // light by it (0xcc18b55f_0001.asm: x0[3], r13 = r5.w × SH). Every bg mesh gets one, 1 where the position has no
      // w (as the game's input stage fills it), so a material never lacks it (index.html: GAME_VAMB). bgdecal writes no
      // G-buffer 3 in game (a decal takes the surface's): here it keeps its own.
      if (/^bg/.test(extras.shader ?? '')) attributes._AMB = this._add(posW ?? new Float32Array(pos.length / 3).fill(1), 5126, 'SCALAR', 34962);
      if (extras.layer1?.scroll && uv) attributes._UV1 = this._add(uv1 ?? uv, 5126, 'VEC2', 34962);  // (its weight is a texture)
      else if (extras.layer1 && uv1 && col) {  // the second layer's UVs and blend weight (vertex alpha)
        attributes._UV1 = this._add(uv1, 5126, 'VEC2', 34962);
        const w = new Float32Array(col.length / 4);
        for (let v = 0; v < w.length; v++) w[v] = col[v * 4 + 3];
        attributes._BLEND = this._add(w, 5126, 'SCALAR', 34962);
      }
      if (col && extras.vertexTint) {
        // Vertex colour tints the diffuse; 0.5 (127) is neutral. It is a gamma-encoded colour like a texture's, so it
        // is decoded (sRGB) before it multiplies, and divided by the decoded 0.5. Raw, a red gift box's tint came out
        // orange and every tint pale.
        const s2l = x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4, mid = s2l(0.5);
        const c3 = new Float32Array(col.length / 4 * 3);
        for (let v = 0, n = col.length / 4; v < n; v++) for (let c = 0; c < 3; c++) c3[v * 3 + c] = s2l(col[v * 4 + c]) / mid;
        attributes.COLOR_0 = this._add(c3, 5126, 'VEC3', 34962);
      }
      // Two layers of different pictures (the Exciting Balloon's ears), or with the second elsewhere on it (the Armorcraft
      // Forge's coals), can't be baked into one glow picture: the viewer mixes them.
      if (extras.glowBy && uv && uv1 && (extras.glowBy.two || uv.some((u, i) => Math.abs(u - uv1[i] - Math.round(u - uv1[i])) > 0.1))) {
        attributes._UV1 = this._add(uv1, 5126, 'VEC2', 34962);
        attributes._BLEND = this._add(Float32Array.from({length: uv.length / 2}, (_, v) => col ? col[v * 4 + 3] : 0.5), 5126, 'SCALAR', 34962);
        this.mats.push(await this.material(info.materials[m.mat], true));
        prims.push({attributes, indices: this._add(idx, 5123, 'SCALAR', 34963), material: this.mats.length - 1}); continue;
      }
      // The newer glow mask (blendGlow) moves with the vertex colour's alpha: 0.5 leaves it, 1 takes the whole glow away
      // (a few models have both in one mesh: split), in between some of it (the Raging Vortex Couch).
      if (col && extras.glowBy && !extras.glowBy.both) {
        const a = v => col[v * 4 + 3], off = [], on = []; let sum = 0;
        for (let q = 0; q < idx.length; q += 3) { const t = [idx[q], idx[q + 1], idx[q + 2]]; if (t.every(v => a(v) > 0.98)) off.push(...t); else { on.push(...t); for (const v of t) sum += a(v); } }
        const more = on.length ? Math.round((sum / on.length * 2 - 1) * 32) / 32 : 0, base = this.mats[matbase + m.mat];
        const variant = async shift => {
          const c = structuredClone(base), ti = shift === null ? null : await this.blendGlow(extras.glowBy, shift).catch(() => null);
          if (ti !== null) c.emissiveTexture = {index: ti};
          else { delete c.emissiveTexture; delete c.emissiveFactor; delete c.extras.emissive; if (c.extensions) { delete c.extensions.KHR_materials_emissive_strength; if (!Object.keys(c.extensions).length) delete c.extensions; } }
          this.mats.push(c); return this.mats.length - 1;
        };
        if (off.length) { prims.push({attributes, indices: this._add(new idx.constructor(off), 5123, 'SCALAR', 34963), material: await variant(null)}); if (!on.length) continue; idx = new idx.constructor(on); }
        if (Math.abs(more) > 0.05) { prims.push({attributes, indices: this._add(idx, 5123, 'SCALAR', 34963), material: await variant(more)}); continue; }
      }
      const prim = {attributes, indices: this._add(idx, 5123, 'SCALAR', 34963)};
      if (m.mat < info.materials.length) prim.material = matbase + m.mat;
      prims.push(prim);
    }
    let index = null;
    if (prims.length) {  // else nothing visible (e.g. only light-shaft geometry)
      const md = {name: path.slice(path.lastIndexOf('/') + 1), primitives: prims};
      // The model header's flags1 0x02 (LightShadowDisabled, on candles and lamps): it casts no shadow from the house's
      // lights (the game's own lamps start their shadow 0.1 m out, inside their shade, and rely on it).
      if (info.flags1 & 0x02) md.extras = {lightShadowDisabled: true};
      this.meshes.push(md);
      index = this.meshes.length - 1;
    }
    this.meshCache.set(path, index);
    return index;
  }

  /** A texture index for an encoded image; `make()` gives the image to encode (or null: no texture). */
  async _texture(key, make, kind) {
    if (this.texIndex.has(key)) return this.texIndex.get(key);
    if (!this.imageCache.has(key)) this.imageCache.set(key, (async () => {
      const img = await make();
      return img && this.encodeImage(img, kind);
    })());
    let enc;
    try { enc = await this.imageCache.get(key); } catch (e) { this.imageCache.delete(key); throw e; }
    let ti = null;
    if (enc) {
      const off = this._append(enc.bytes);
      this.views.push({buffer: 0, byteOffset: off, byteLength: enc.bytes.length});
      this.images.push({bufferView: this.views.length - 1, mimeType: enc.mime, ...this.named && {extras: {key}}});
      this.textures.push({source: this.images.length - 1, sampler: 0});
      ti = this.textures.length - 1;
    }
    this.texIndex.set(key, ti);
    return ti;
  }

  /** mode: 'rgb' (jpeg), 'rgba' (png, keeps alpha) or 'normal' (rebuilt normal map, jpeg). */
  image(path, mode) {
    const size = this.textureSize;
    return this._texture(`${path}|${mode}|${size}`, async () => {
      const img = decodeTex(await this.repo.read(path), size);
      return mode === 'normal' ? normalMap(img, Math.max(NORMAL_MAP_SIZE, size / 2)) : mode === 'rgb' ? opaque(img) : img;
    }, mode === 'rgba' ? 'png' : 'jpg');
  }

  /** A texture's alpha channel as a grey picture. */
  alphaImage(path) {
    const size = this.textureSize;
    return this._texture(`${path}|alpha|${size}`, async () => {
      const img = decodeTex(await this.repo.read(path), size), d = img.data;
      for (let i = 0; i < d.length; i += 4) { d[i] = d[i + 1] = d[i + 2] = d[i + 3]; d[i + 3] = 255; }
      return img;
    }, 'jpg');
  }

  /** Glow texture: the diffuse colour where the specular map's alpha is set. null if nothing glows. */
  emissiveImage(diffuse, specular) {
    return this._texture(`${diffuse}|${specular}|emissive3`, async () => {
      const mask = decodeTex(await this.repo.read(specular), EMISSIVE_MAP_SIZE);
      return this.glowImage(diffuse, mask, i => mask.data[i + 3] / 255);
    }, 'jpg');
  }
  /** The same in the newer texture layout (bg.shpk's "alpha multi"), whose two layers the second normal map's alpha mixes,
   *  moved by `shift` (the vertex colour's alpha × 2 - 1): each layer glows in a colour of its own, the second's almost always
   *  none, so the first's glow is what the mix leaves of it (`second`: only the second glows, the Armorcraft Forge; `both`:
   *  both in the same colour, the Guildleve Counter).
   *  (bg.shpk's pixel shader 1931. The specular map's blue, once taken for the mask, is metalness there too.) */
  blendGlow({diffuse, normal, second, both}, shift = 0) {
    return this._texture(`${diffuse}|${normal}|glow${both ? 'B' : second ? 2 : 1}${shift}`, async () => {
      const mask = decodeTex(await this.repo.read(normal), EMISSIVE_MAP_SIZE);
      // (The viewer squares the texture, as the game the colour alone: hence the mask's root.)
      return this.glowImage(diffuse, mask, i => { const b = Math.min(Math.max(mask.data[i + 3] / 255 + shift, 0), 1); return both ? 1 : Math.sqrt(second ? b : 1 - b); });
    }, 'jpg');
  }
  async glowImage(diffuse, mask, share) {
    const out = new Uint8Array(mask.data.length); let max = 0;
    for (let i = 0; i < out.length; i += 4) max = Math.max(max, share(i));
    if (max < 8 / 255) return null;
    const base = diffuse && resize(decodeTex(await this.repo.read(diffuse), EMISSIVE_MAP_SIZE), mask.width, mask.height).data;
    for (let i = 0; i < out.length; i += 4) { const m = share(i); for (let c = 0; c < 3; c++) out[i + c] = Math.round((base ? base[i + c] : 255) * m); out[i + 3] = 255; }
    return {width: mask.width, height: mask.height, data: out};
  }

  /** Roughness and metalness from the specular map, as a glTF metallicRoughness texture: the game's Dawntrail maps
   *  already pack roughness in green and metalness in blue (red is the specular strength: dim in wood grain and
   *  between floorboards; alpha 1 or the glow mask). Red goes in the texture's red, which the viewer reads as such.
   *  Older maps (alpha well below 1 overall) are left out: their channels mean something else. null if the map doesn't fit. */
  specularImage(path) {
    const size = Math.max(NORMAL_MAP_SIZE, this.textureSize / 2);
    return this._texture(`${path}|orm|${size}`, async () => {
      const img = decodeTex(await this.repo.read(path), size), d = img.data;
      let alpha = 0;
      for (let i = 3; i < d.length; i += 4) alpha += d[i];
      if (alpha / (d.length / 4) < 0.9 * 255) return null;
      const out = new Uint8Array(d.length);
      for (let i = 0; i < d.length; i += 4) { out[i] = d[i]; out[i + 1] = d[i + 1]; out[i + 2] = d[i + 2]; out[i + 3] = 255; }
      return {width: img.width, height: img.height, data: out};
    }, 'jpg');
  }

  /** A material. `mixed`: an "alpha multi" one whose layers the viewer mixes (mesh()). */
  async material(name, mixed = false) {
    for (const [slot, key] of Object.entries(this.swaps)) if (name.includes(slot)) name = interiorMaterial(slot, key);
    const mat = {name: name.slice(name.lastIndexOf('/') + 1), doubleSided: true,
      pbrMetallicRoughness: {baseColorFactor: [0.8, 0.77, 0.72, 1], metallicFactor: 0, roughnessFactor: 0.85}};
    let m;
    try { m = parseMtrl(await this.repo.read(name)); } catch (e) { this.warnings.push(`material ${name}: ${e.message}`); return mat; }
    // The game hides back faces unless the material says otherwise. Drawing them anyway made flat items built as
    // two back-to-back sheets (posters, the Occult Crescent Map) fight over the same pixels: flicker, or the
    // paper back showing over the front.
    mat.doubleSided = !(m.flags & 1);
    if (m.shader === 'water.shpk') return this.waterMaterial(mat, m);
    if (m.shader === 'lightshaft.shpk') return this.shaftMaterial(mat, m);
    const dyeable = m.shader === 'bgcolorchange.shpk';
    mat.extras = {dyeable, shader: m.shader, vertexTint: m.keys.some(([k, v]) => k === K_VERTEX_TINT && v === V_VERTEX_TINT)};
    // The AO mask (C_SSAO_MASK): the material's own, so a swapped wall or floor carries its fixture's (`name` is that
    // fixture's by now).
    const twoLayers = m.keys.some(([k, v]) => k === K_LAYERS && v === V_LAYERS_MULTI);
    mat.extras.ssaoMask = r3(m.constants.get(C_SSAO_MASK)?.[0] ?? 1);
    if (twoLayers || mixed) mat.extras.ssaoMaskMulti = r3(m.constants.get(C_SSAO_MASK_MULTI)?.[0] ?? 1);
    if (m.diffuse) {
      try {
        // Dyeable textures keep alpha: it is the dye mask (1 = takes the dye/default colour), never a cut-out, whatever
        // g_AlphaThreshold says: bgcolorchange.shpk (disassembled) discards only for its fade-in dither. (Cut by it, the
        // Glade Sideboard lost its handles and legs, and its Bark Brown with them.)
        const cut = m.alpha > 0 && !dyeable, lin = m.color.map(c => r4(srgbToLinear(c)));
        mat.pbrMetallicRoughness.baseColorTexture = {index: await this.image(m.diffuse, cut || dyeable ? 'rgba' : 'rgb')};
        if (dyeable) { mat.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, 1]; mat.extras.defaultColor = lin; }
        else mat.pbrMetallicRoughness.baseColorFactor = [...lin, 1];  // glTF factors are linear
        if (cut) { mat.alphaMode = 'MASK'; mat.alphaCutoff = r3(m.alpha); }
      } catch (e) { this.warnings.push(`texture ${m.diffuse}: ${e.message}`); }
    }
    if (m.normal && !m.normal.endsWith('dummy_n.tex')) {
      try { mat.normalTexture = {index: await this.image(m.normal, 'normal')}; }
      catch (e) { this.warnings.push(`normal ${m.normal}: ${e.message}`); }
    }
    if (m.specular && !m.specular.endsWith('dummy_s.tex')) {
      try {
        const ti = await this.specularImage(m.specular);
        if (ti !== null) Object.assign(mat.pbrMetallicRoughness, {metallicRoughnessTexture: {index: ti}, metallicFactor: 1, roughnessFactor: 1});
      } catch (e) { this.warnings.push(`specular ${m.specular}: ${e.message}`); }
    }
    // Pictures behind drifting haze (bguvscroll.shpk with two layers: the Phasmascapes, the Exciting Neon Wall Light):
    // the second layer is the picture, mixed over the first by its normal map's alpha, in the shader (bguvscroll_0026.asm):
    // colour mix(c0, c1, a), glow mix(c0² × glow 0, c1² × glow 1, a), no mask on the glow. The layers' UVs move, and the
    // first's alpha cuts (the wall light's tubes go on and off one after the other).
    if (m.shader === 'bguvscroll.shpk' && m.layer1?.diffuse && m.layer1.normal) {
      try {
        const c = (id, n) => [...(m.constants.get(id) ?? [])].slice(0, n).map(r4);
        mat.extras.layer1 = {map: await this.image(m.layer1.diffuse, 'rgb'), mask: await this.alphaImage(m.layer1.normal),
          scroll: c(C_UV_SCROLL, 4), glow: [c(C_EMISSIVE_COLOR, 3), c(C_EMISSIVE_COLOR1, 3)]};
        mat.emissiveTexture = mat.pbrMetallicRoughness.baseColorTexture; mat.emissiveFactor = [1, 1, 1];  // (the glow itself: the viewer's shader)
        mat.extras.glare = r3(m.constants.get(C_GLARE)?.[0] ?? 1);
        return mat;
      } catch (e) { this.warnings.push(`second layer ${m.layer1.diffuse}: ${e.message}`); }
    }
    // Two-layer materials (bg.shpk "multi"): a second colour, normal and specular map over the second UV set,
    // blended in by the vertex colour's alpha (0 = first layer only). Many name the same textures twice: nothing to do,
    // unless they glow differently: each layer's glow is its own colour, unmasked (the Smithing Bench's embers).
    const L = m.layer1, real = t => t && !/dummy_[dns]\.tex$/.test(t);
    const glow1 = [...(m.constants.get(C_EMISSIVE_COLOR1) ?? [0, 0, 0])].slice(0, 3), glows = twoLayers && Math.max(...m.emissive, ...glow1) > 0.001;
    if (L && m.shader === 'bg.shpk' && (mixed || twoLayers) && real(L.diffuse) && (mixed || L.diffuse !== m.diffuse || L.normal !== m.normal ||
        L.specular !== m.specular || (glows && glow1.some((x, i) => Math.abs(x - m.emissive[i]) > 1e-3)))) {
      try {
        const layer = {map: await this.image(L.diffuse, mixed && m.alpha > 0 ? 'rgba' : 'rgb')};
        if (real(L.normal)) layer.normal = await this.image(L.normal, 'normal');
        if (real(L.specular)) { const ti = await this.specularImage(L.specular); if (ti !== null) layer.orm = ti; }
        mat.extras.layer1 = layer;
        if (mixed) layer.mask = await this.alphaImage(L.normal);
        if ((mixed || glows) && mat.pbrMetallicRoughness.baseColorTexture) {
          layer.glow = [m.emissive, glow1].map(c => c.map(r4));  // (the glow itself: the viewer's shader)
          mat.emissiveTexture = mat.pbrMetallicRoughness.baseColorTexture; mat.emissiveFactor = [1, 1, 1]; mat.extras.glare = r3(m.constants.get(C_GLARE)?.[0] ?? 1);
          return mat;
        }
      } catch (e) { this.warnings.push(`second layer ${L.diffuse}: ${e.message}`); }
    }
    const blended = blendedLayers(m), second = blended && Math.max(...m.emissive) <= 0.001, glow = second ? glow1 : m.emissive;
    const both = blended && !second && Math.max(...glow1) > 0.001, strength = Math.max(...glow);
    // No glow from materials with shader key 0xA9A3EE25 = 0x72AAA9AE and only the placeholder specular map: there is
    // nothing to mask the glow with, and in game they don't glow (the Jumbo Starlight Sentinel's and the Starlight
    // Sapling's needles, g_EmissiveColor 1 1 1: glowing, they lost all their light and shade).
    const unmasked = /\/dummy_s\.tex$/.test(m.specular ?? '') && m.keys.some(([k, v]) => k === 0xA9A3EE25 && v === 0x72AAA9AE);
    if (strength > 0.001 && m.specular && !unmasked) {
      // Glowing parts (lamp shades, bulbs, screens): g_EmissiveColor masked by the specular map, or by the layers' mix.
      const by = blended && {diffuse: second ? L?.diffuse ?? m.diffuse : m.diffuse, normal: L?.normal ?? m.normal, second, ...(both && {both}), ...(L?.normal && real(L.diffuse) && L.diffuse !== m.diffuse && {two: true})};
      try {
        const ti = by ? by.normal && await this.blendGlow(by) : await this.emissiveImage(m.diffuse, m.specular);
        if (ti !== null) {
          mat.emissiveTexture = {index: ti};
          if (by) mat.extras.glowBy = by;
          // Up to 1 the colour carries the strength itself; above, glTF needs it as a separate strength. (Scaled to 1
          // regardless, a weak glow such as the Stuffed Alpha's 0.01 shone at full colour.)
          mat.emissiveFactor = glow.map(c => r4(strength > 1 ? c / strength : c));
          if (strength > 1) {
            mat.extensions = {KHR_materials_emissive_strength: {emissiveStrength: r3(strength)}};
            this.ext.add('KHR_materials_emissive_strength');
          }
          mat.extras.emissive = glow.map(r4);
          mat.extras.glare = r3(m.constants.get(C_GLARE)?.[0] ?? 1);
        }
      } catch (e) { this.warnings.push(`emissive ${m.specular}: ${e.message}`); }
    }
    return mat;
  }

  /** Water (water.shpk: pools, fountains, bathtubs): see-through and glossy in the water's colour, its wave normal
   *  map tiled and scrolled by the viewer (extras.water). The game's own water also refracts and foams; not drawn. */
  async waterMaterial(mat, m) {
    const c = id => m.constants.get(id), lin = v => v.slice(0, 3).map(x => r4(Math.min(Math.max(x, 0), 1)));
    const color = c(W_COLOR) ?? c(W_DEEP) ?? [0.2, 0.3, 0.35];
    mat.alphaMode = 'BLEND';
    mat.pbrMetallicRoughness = {baseColorFactor: [...lin(color), 0.5], metallicFactor: 0, roughnessFactor: 0.05};
    // Of the two wave maps, the second (_n_wave_200a and the like) is a true normal map in every water seen.
    const waves = m.samplers.map(([, t]) => t).filter(t => /_n_wave|_n\.tex$/.test(t));
    const wave = waves[waves.length - 1];
    if (wave) {
      try { mat.normalTexture = {index: await this.image(wave, 'normal'), scale: 1}; }
      catch (e) { this.warnings.push(`water waves ${wave}: ${e.message}`); }
    }
    mat.extras = {shader: m.shader};
    mat.extras.water = {tile: (c(W_TILE) ?? [3.333, 3.333]).map(r4), speed: (c(W_SPEED) ?? [0.1, 0.1]).map(r4)};
    return mat;
  }

  /** A light shaft's material (lightshaft.shpk): its two textures, kept linear as the game samples them (the streaks
   *  across the sheets as the metallic-roughness texture, the dust it scrolls through them as the occlusion texture: the
   *  slots glTF keeps linear), and its constants in extras.shaft. */
  async shaftMaterial(mat, m) {
    const c = (id, d) => (m.constants.get(id) ?? d).map(r4);
    const tex = id => (m.samplers.find(([s]) => s >>> 0 === id) ?? [])[1];
    mat.doubleSided = true; mat.alphaMode = 'BLEND';
    mat.pbrMetallicRoughness = {baseColorFactor: [1, 1, 1, 1], metallicFactor: 1, roughnessFactor: 1};
    for (const [id, put] of [[SH_STREAKS, i => { mat.pbrMetallicRoughness.metallicRoughnessTexture = {index: i}; }], [SH_DUST, i => { mat.occlusionTexture = {index: i}; }]]) {
      const t = tex(id);
      if (t) try { put(await this.image(t, 'rgb')); } catch (e) { this.warnings.push(`light shaft ${t}: ${e.message}`); }
    }
    mat.extras = {shader: m.shader, shaft: {axis: c(SH_AXIS, [0, 0, 1]), u: c(SH_U, [0, 0, -1]), v: c(SH_V, [0, -1, 0]),
      gain: c(SH_GAIN, [0.25])[0], edge: c(SH_EDGE, [0])[0], color: c(SH_COLOR, [1, 1, 1]).slice(0, 3), scroll: c(SH_SCROLL, [0, 0]).slice(0, 2)}};
    return mat;
  }

  /** Game light -> KHR_lights_punctual node. Raw game values go in extras so the viewer can tune them. */
  lightNode(L, show = null, part = null) {
    const light = {type: 'point', color: L.color.map(c => r4(srgbToLinear(c))), intensity: L.intensity,
      extras: {game: {type: L.type, intensity: L.intensity, range: L.range, attenuation: L.attenuation, cone: L.cone, soft: L.soft,
        size: L.s.slice(0, 2).map(r4), specular: L.specular, objectShadows: L.objectShadows, charaShadows: L.charaShadows, ssao: L.ssao,
        shadowNear: r3(L.shadowNear), ...(L.tex ? {tex: L.tex} : {})}}};  // plane lights: the scale is the rectangle's width and height
    let flip = null;
    if (L.type === 'spot' || L.type === 'plane') {
      // Game spots/plane lights shine along local +Z; glTF spots along -Z: turn the light 180° about Y.
      const cone = Math.min(Math.max(L.cone, 1), 179) * Math.PI / 180 / 2;
      light.type = 'spot';
      light.spot = {innerConeAngle: r4(cone * 0.6), outerConeAngle: r4(Math.min(cone, Math.PI / 2 - 0.01))};
      flip = [0, 1, 0, 0];
    }
    this.lights.push(light);
    const node = {name: `light_${L.type}`, translation: [...L.t], rotation: eulerToQuat(...L.r)}, extras = show && {extras: {show}};
    if (flip) {
      this.nodes.push({name: 'light', rotation: flip, ...extras, extensions: {KHR_lights_punctual: {light: this.lights.length - 1}}});
      node.children = [this.nodes.length - 1];
    } else Object.assign(node, {...extras, extensions: {KHR_lights_punctual: {light: this.lights.length - 1}}});
    if (part) node.extras = {...node.extras, part};
    this.nodes.push(node);
    return this.nodes.length - 1;
  }

  /** An item's scene file as a node. `sw`: what its switch does (switch.js), in the nodes' extras for the viewer: on the
   *  item `switch` {kind, on} if it has one; on a part that isn't always on `show`, on a model whose glow isn't `glow`,
   *  each [as placed, switched] (1 on, 0 off). A part that never is on is left out. */
  async itemNode(path, sw, moves) {
    const n = await this.movingNode(moves, path, undefined, undefined, undefined, 0, sw?.parts);
    // (A switch that only moves something: touched is on. Such an item comes as placed, off; so does one that stands open then.)
    // (The Factory Automatic Door is one, too, though other lamps light up on it: no state is the lit one.)
    const kind = moves?.touched && (sw.moves || (sw.kind === 'object' && !sw.on)) ? 'moves' : sw?.moves ? null : sw?.kind;
    if (kind) this.nodes[n].extras = {...this.nodes[n].extras, switch: {kind, on: kind === 'moves' ? 1 : sw.on, off: kind === 'moves' || (moves?.opens && sw.on === 1) || undefined}};
    return n;
  }
  /** nodeFor for a scene in which something moves (`moves`: itemMoves(), or null): what does in `moves`, in its node's
   *  extras, and on each part that is moved (or whose light or glow fades) its key there, `part`. */
  async movingNode(moves, ...args) {
    this.moving = moves?.parts;
    const n = await this.nodeFor(...args).finally(() => { this.moving = null; });
    if (moves) this.nodes[n].extras = {...this.nodes[n].extras, moves: {groups: moves.groups}};
    return n;
  }
  /** `sw`, `key`: the switch's parts and this one's place among them (itemNode). Null for a part that is never shown. */
  async nodeFor(path, t = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1], depth = 0, sw = null, key = '', inst = null) {
    const part = inst?.hours ? null : sw?.get(key);  // (what the time of day shows is on then)
    if (part && !part.on[0] && !part.on[1]) return null;
    const node = {name: path.slice(path.lastIndexOf('/') + 1), translation: [...t], rotation: eulerToQuat(...r), scale: [...s]};
    this.nodes.push(node); const idx = this.nodes.length - 1;
    if (part && part.on[0] !== part.on[1]) node.extras = {show: part.on};
    if (part?.glow && !inst?.glowTime && !(part.glow[0] && part.glow[1])) node.extras = {...node.extras, glow: part.glow};
    if (inst?.glowTime) node.extras = {...node.extras, glowTime: inst.glowTime};
    if (key && this.moving?.has(key)) node.extras = {...node.extras, part: key};
    if (path.endsWith('.mdl')) {
      const mi = await this.mesh(path);
      if (mi !== null) node.mesh = mi;
    } else if (path.endsWith('.avfx')) {
      // An effect is drawn by the viewer (fx.js), from the game's file: here only where it is and what it plays, as placed and
      // switched: each [its own start, the triggers fired] (switch.js). `inst`: its place's own colour and hours (below).
      node.extras = {...node.extras, fx: {path, plays: part?.plays ?? [[true, []], [true, []]], ...(part?.every ? {every: part.every} : {}), ...inst}};
    } else if (depth < 4) {
      const data = await this.repo.read(path), kids = [];
      // Windows, skylights and the house's doors glow by day only, many lamps and stalls by night only: their scene file
      // names an object set the game switches by time of day (bg.shpk multiplies each glow by the instance's emissive
      // power) and lists the models it is for. Its state at noon and at midnight (Fair Skies) goes in those models'
      // extras, for the viewer's Day and Night.
      const ob = obset(data); let hours = null, set = null;
      if (ob) try {
        const o = await this.repo.read(ob), day = obsetOn(o, 12 * 3600), night = obsetOn(o, 0);
        if (day !== null && night !== null) { hours = {day, night}; set = obsetParts(data); }
      } catch (e) { this.warnings.push(`${ob}: ${e.message}`); }
      for (const p of parts(data)) {
        const inst = {};
        if (set?.glow.has(p.id) && p.path.endsWith('.mdl')) inst.glowTime = hours;
        if (p.path.endsWith('.avfx') && p.at !== undefined) {  // an effect's place: its colour; whether it plays by itself (an item's, with `sw`, knows more)
          const c = data.subarray(p.at + 0x3C, p.at + 0x40);
          if (c.some(x => x !== 255)) inst.tint = [...c].map(x => r4(x / 255));
          const v = new DataView(data.buffer, data.byteOffset), at = o => r4(v.getFloat32(p.at + o, true));  // (its own clip ranges: 0 for the effect's)
          if (at(0x44) || at(0x48)) inst.near = [at(0x48), at(0x44)];
          if (data[p.at + 0x41]) inst.far = [0, 0]; else if (at(0x4C) || at(0x50)) inst.far = [at(0x4C), at(0x50)];
          if (at(0x58) !== 1) inst.room = at(0x58);
          if (set?.shown.has(p.id)) inst.hours = hours; else if (!sw && !data[p.at + 0x40]) continue;
        }
        const kid = await this.nodeFor(p.path, p.t, p.r, p.s, depth + 1, sw, `${key && key + '/'}${p.id}`, inst);
        if (kid !== null) kids.push(kid);
      }
      for (const L of lights(data)) {
        const at = `${key && key + '/'}${L.id}`, on = sw?.get(at)?.on ?? [1, 1];
        if (on[0] || on[1]) kids.push(this.lightNode(L, on[0] === on[1] ? null : on, this.moving?.has(at) ? at : null));
      }
      if (kids.length) node.children = kids;
    }
    return idx;
  }

  /** The finished .glb (Uint8Array) with `root` as the scene's node. */
  write(root) {
    const gltf = {asset: {version: '2.0', generator: 'PlotPlanner'}, scene: 0, scenes: [{nodes: [root]}],
      nodes: this.nodes, meshes: this.meshes, materials: this.mats, images: this.images, textures: this.textures,
      samplers: [{wrapS: 10497, wrapT: 10497}], buffers: [{byteLength: this.binLength}], bufferViews: this.views, accessors: this.accs};
    if (this.skins?.length) gltf.skins = this.skins;
    if (this.animations?.length) gltf.animations = this.animations;
    if (this.lights.length) { this.ext.add('KHR_lights_punctual'); gltf.extensions = {KHR_lights_punctual: {lights: this.lights}}; }
    if (this.ext.size) gltf.extensionsUsed = [...this.ext].sort();
    let js = new TextEncoder().encode(JSON.stringify(gltf));
    if (js.length % 4) { const p = new Uint8Array(js.length + (4 - js.length % 4)).fill(0x20); p.set(js); js = p; }
    const binLen = this.binLength + (4 - this.binLength % 4) % 4;
    const out = new Uint8Array(28 + js.length + binLen), v = new DataView(out.buffer);
    v.setUint32(0, 0x46546C67, true); v.setUint32(4, 2, true); v.setUint32(8, out.length, true);
    v.setUint32(12, js.length, true); v.setUint32(16, 0x4E4F534A, true); out.set(js, 20);
    v.setUint32(20 + js.length, binLen, true); v.setUint32(24 + js.length, 0x004E4942, true);
    let p = 28 + js.length;
    for (const c of this.chunks) { out.set(c, p); p += c.length; }
    return out;
  }
}
