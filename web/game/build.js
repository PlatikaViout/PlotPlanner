// glTF (.glb) builder for the game's scene files: meshes, materials, textures and lights.
//
// Images are encoded by `encodeImage(img, kind)` -> Promise<{bytes: Uint8Array, mime}>, with img = {width, height,
// data (RGBA)} and kind 'png' (keeps alpha) or 'jpg': a canvas in the browser (see encode.js), anything in tests.

import {parseMdl, lodMeshes, meshArrays} from './mdl.js';
import {parts, lights, toggled, obset, obsetOn, eulerToQuat, AVFX_ORDERS} from './sgb.js';
import {parseAvfx, curveAt, VFX_MODEL, VFX_LIGHT_MODEL, VFX_QUAD} from './avfx.js';
import {parseMtrl, decodeTex, emissiveMaskChannel, resize, shrink, K_LAYERS, V_LAYERS_MULTI} from './textures.js';
const latin1 = new TextDecoder('latin1');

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

const spins = p => !!p.rot && ['x', 'y', 'z'].some(a => p.rot[a]?.keys.length > 1);
// A quad particle's mesh: a 1 m square facing +Z, UVs about 0 like the game's effect models (V down).
const QUAD = {pos: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
  nrm: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), col: new Uint8Array(16).fill(255),
  uv: [0, 1, 2, 3].map(() => new Float32Array([-0.5, 0.5, 0.5, 0.5, 0.5, -0.5, -0.5, -0.5])), idx: new Uint16Array([0, 1, 2, 0, 2, 3])};  // turning the way its normal faces, like the effect models' own meshes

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
    this.lights = []; this.ext = new Set(); this.emptyMasks = new Map();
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
    const prims = [], brightened = new Set(), plain = new Set(lodMeshes(info));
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
      if (extras.layer1 && uv1 && col) {  // the second layer's UVs and blend weight (vertex alpha)
        attributes._UV1 = this._add(uv1, 5126, 'VEC2', 34962);
        const w = new Float32Array(col.length / 4);
        for (let v = 0; v < w.length; v++) w[v] = col[v * 4 + 3];
        attributes._BLEND = this._add(w, 5126, 'SCALAR', 34962);
      }
      // A glowWhole material glows only in a model whose vertex colours brighten it somewhere (above the neutral 0.5):
      // the Glade Lantern's paper panel is white there, while the Masonwork Stove, all 0.5 and darker, glowed orange
      // from end to end. (The glow mask is empty in both, the shader keys the same.)
      if (col && extras.glowWhole) for (let v = 0; v < col.length; v += 4) if (Math.max(col[v], col[v + 1], col[v + 2]) > 0.55) { brightened.add(m.mat); break; }
      if (col && extras.vertexTint) {
        // Vertex colour tints the diffuse; 0.5 (127) is neutral. It is a gamma-encoded colour like a texture's, so it
        // is decoded (sRGB) before it multiplies, and divided by the decoded 0.5. Raw, a red gift box's tint came out
        // orange and every tint pale.
        const s2l = x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4, mid = s2l(0.5);
        const c3 = new Float32Array(col.length / 4 * 3);
        for (let v = 0, n = col.length / 4; v < n; v++) for (let c = 0; c < 3; c++) c3[v * 3 + c] = s2l(col[v * 4 + c]) / mid;
        attributes.COLOR_0 = this._add(c3, 5126, 'VEC3', 34962);
      }
      const prim = {attributes, indices: this._add(idx, 5123, 'SCALAR', 34963)};
      if (m.mat < info.materials.length) prim.material = matbase + m.mat;
      prims.push(prim);
    }
    for (let k = 0; k < info.materials.length; k++) {
      const mat = this.mats[matbase + k];
      if (!mat?.extras?.glowWhole || brightened.has(k)) continue;
      delete mat.emissiveTexture; delete mat.emissiveFactor; delete mat.extras.emissive; delete mat.extras.glowWhole;
      if (mat.extensions) { delete mat.extensions.KHR_materials_emissive_strength; if (!Object.keys(mat.extensions).length) delete mat.extensions; }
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

  /** Glow texture: the diffuse colour where the specular map's mask channel is set. null if nothing glows. In the
   *  newer layout (blue mask) an empty mask glows everywhere: the Glade Lantern's channels hold nothing that marks its
   *  paper panel, yet it glows in game (22 housing materials have a glow colour and an empty blue channel). Such a
   *  material is marked glowWhole, and mesh() keeps its glow only where the model brightens it (see there). */
  async maskEmpty(specular, channel) {
    const key = `${specular}|${channel}`;
    if (!this.emptyMasks.has(key)) this.emptyMasks.set(key, (async () => {
      const mask = decodeTex(await this.repo.read(specular), EMISSIVE_MAP_SIZE);
      for (let i = channel; i < mask.data.length; i += 4) if (mask.data[i] >= 8) return false;
      return true;
    })());
    return this.emptyMasks.get(key);
  }
  emissiveImage(diffuse, specular, channel) {
    return this._texture(`${diffuse}|${specular}|emissive${channel}`, async () => {
      const mask = decodeTex(await this.repo.read(specular), EMISSIVE_MAP_SIZE);
      let max = 0;
      for (let i = channel; i < mask.data.length; i += 4) if (mask.data[i] > max) max = mask.data[i];
      const whole = max < 8 && channel === 2;
      if (max < 8 && !whole) return null;
      let base = diffuse ? decodeTex(await this.repo.read(diffuse), EMISSIVE_MAP_SIZE)
                         : {width: mask.width, height: mask.height, data: new Uint8Array(mask.width * mask.height * 4).fill(255)};
      base = resize(base, mask.width, mask.height);
      const out = new Uint8Array(mask.data.length);
      for (let i = 0; i < out.length; i += 4) {
        const m = whole ? 255 : mask.data[i + channel];
        for (let c = 0; c < 3; c++) out[i + c] = Math.round(base.data[i + c] * m / 255);
        out[i + 3] = 255;
      }
      return {width: mask.width, height: mask.height, data: out};
    }, 'jpg');
  }

  /** Roughness and metalness from the specular map, as a glTF metallicRoughness texture: the game's Dawntrail maps
   *  already pack roughness in green and metalness in blue (red is the specular strength: dim in wood grain and
   *  between floorboards; alpha 1 or the glow mask). Red goes in the texture's red, which the viewer reads as such.
   *  Older maps (alpha well below 1 overall) are left out: their channels mean something else. `noMetal`: the
   *  "alpha multi" layout, where blue is the glow mask instead. null if the map doesn't fit. */
  specularImage(path, noMetal) {
    const size = Math.max(NORMAL_MAP_SIZE, this.textureSize / 2);
    return this._texture(`${path}|orm${noMetal ? '0' : ''}|${size}`, async () => {
      const img = decodeTex(await this.repo.read(path), size), d = img.data;
      let alpha = 0;
      for (let i = 3; i < d.length; i += 4) alpha += d[i];
      if (alpha / (d.length / 4) < 0.9 * 255) return null;
      const out = new Uint8Array(d.length);
      for (let i = 0; i < d.length; i += 4) { out[i] = d[i]; out[i + 1] = d[i + 1]; out[i + 2] = noMetal ? 0 : d[i + 2]; out[i + 3] = 255; }
      return {width: img.width, height: img.height, data: out};
    }, 'jpg');
  }

  async material(name) {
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
    if (twoLayers) mat.extras.ssaoMaskMulti = r3(m.constants.get(C_SSAO_MASK_MULTI)?.[0] ?? 1);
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
        const ti = await this.specularImage(m.specular, emissiveMaskChannel(m) === 2);
        if (ti !== null) Object.assign(mat.pbrMetallicRoughness, {metallicRoughnessTexture: {index: ti}, metallicFactor: 1, roughnessFactor: 1});
      } catch (e) { this.warnings.push(`specular ${m.specular}: ${e.message}`); }
    }
    // Two-layer materials (bg.shpk "multi"): a second colour, normal and specular map over the second UV set,
    // blended in by the vertex colour's alpha (0 = first layer only). Many name the same textures twice: nothing to do.
    const L = m.layer1, real = t => t && !/dummy_[dns]\.tex$/.test(t);
    if (L && m.shader === 'bg.shpk' && twoLayers && real(L.diffuse) &&
        (L.diffuse !== m.diffuse || L.normal !== m.normal || L.specular !== m.specular)) {
      try {
        const layer = {map: await this.image(L.diffuse, 'rgb')};
        if (real(L.normal)) layer.normal = await this.image(L.normal, 'normal');
        if (real(L.specular)) { const ti = await this.specularImage(L.specular, false); if (ti !== null) layer.orm = ti; }
        mat.extras.layer1 = layer;
      } catch (e) { this.warnings.push(`second layer ${L.diffuse}: ${e.message}`); }
    }
    const strength = Math.max(...m.emissive);
    // No glow from materials with shader key 0xA9A3EE25 = 0x72AAA9AE and only the placeholder specular map: there is
    // nothing to mask the glow with, and in game they don't glow (the Jumbo Starlight Sentinel's and the Starlight
    // Sapling's needles, g_EmissiveColor 1 1 1: glowing, they lost all their light and shade).
    const unmasked = /\/dummy_s\.tex$/.test(m.specular ?? '') && m.keys.some(([k, v]) => k === 0xA9A3EE25 && v === 0x72AAA9AE);
    if (strength > 0.001 && m.specular && !unmasked) {
      // Glowing parts (lamp shades, bulbs, screens): g_EmissiveColor masked by the specular map.
      try {
        const ti = await this.emissiveImage(m.diffuse, m.specular, emissiveMaskChannel(m));
        if (ti !== null) {
          mat.emissiveTexture = {index: ti};
          if (emissiveMaskChannel(m) === 2 && await this.maskEmpty(m.specular, 2)) mat.extras.glowWhole = true;
          // Up to 1 the colour carries the strength itself; above, glTF needs it as a separate strength. (Scaled to 1
          // regardless, a weak glow such as the Stuffed Alpha's 0.01 shone at full colour.)
          mat.emissiveFactor = m.emissive.map(c => r4(strength > 1 ? c / strength : c));
          if (strength > 1) {
            mat.extensions = {KHR_materials_emissive_strength: {emissiveStrength: r3(strength)}};
            this.ext.add('KHR_materials_emissive_strength');
          }
          mat.extras.emissive = m.emissive.map(r4);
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
  lightNode(L) {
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
    const node = {name: `light_${L.type}`, translation: [...L.t], rotation: eulerToQuat(...L.r)};
    if (flip) {
      this.nodes.push({name: 'light', rotation: flip, extensions: {KHR_lights_punctual: {light: this.lights.length - 1}}});
      node.children = [this.nodes.length - 1];
    } else node.extensions = {KHR_lights_punctual: {light: this.lights.length - 1}};
    this.nodes.push(node);
    return this.nodes.length - 1;
  }

  /** `switched`: the item's in-game on/off switch drives this part (or a group it is in). */
  async nodeFor(path, t = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1], depth = 0, inDoor = false, switched = false) {
    const node = {name: path.slice(path.lastIndexOf('/') + 1), translation: [...t], rotation: eulerToQuat(...r), scale: [...s]};
    this.nodes.push(node); const idx = this.nodes.length - 1;
    if (path.endsWith('.mdl')) {
      const mi = await this.mesh(path);
      if (mi !== null) node.mesh = mi;
    } else if (path.endsWith('.avfx')) {
      const kids = await this.effect(path).catch(e => { this.warnings.push(`${path}: ${e.message}`); return []; });
      if (kids.length) node.children = kids;
      // An effect the item's switch turns on and off starts off (steam on a meal, a lamp's glow, the Blunderville
      // Hammer's swing), unless it shows the item's own picture (a texture made for the item, i1604_… on the Everkeep
      // Monitor): that is a screen, which stays on.
      if (switched && kids.length) {
        const own = await this.repo.read(path).then(d => parseAvfx(d).textures.some(x => /\/i\d{4}/.test(x))).catch(() => false);
        if (!own) node.extras = {toggle: true};
      }
    } else if (depth < 4) {
      const data = await this.repo.read(path), kids = [];
      // Doors (partition doors and the like) play an open sound; their leaves are the extra models with a letter
      // after the key (fun_b0_m0405a.mdl, or fun_b0_m0584_a.mdl on the Trick Bookshelf Partition), unturned. A leaf off the middle is placed at its hinge and swings; one
      // in the middle slides (some doors keep their leaves in a group of their own). Marked in the node's extras for
      // the viewer to animate.
      const door = inDoor || latin1.decode(data).includes('_open.scd');
      const ids = toggled(data);
      // Windows, skylights and the house's doors glow by day only: their scene file names an object set the game
      // switches by time of day (bg.shpk multiplies each glow by the instance's emissive power). Its state at noon and
      // at midnight (Fair Skies) goes in the extras, for the viewer's Day and Night.
      const ob = obset(data);
      if (ob) try {
        const o = await this.repo.read(ob), day = obsetOn(o, 12 * 3600), night = obsetOn(o, 0);
        if (day !== null && night !== null) node.extras = {...node.extras, glowTime: {day, night}};
      } catch (e) { this.warnings.push(`${ob}: ${e.message}`); }
      for (const p of parts(data)) {
        const kid = await this.nodeFor(p.path, p.t, p.r, p.s, depth + 1, door, switched || ids.has(p.id));
        if (door && /m\d{4}_?[a-z]\.mdl$/.test(p.path) && p.r.every(x => Math.abs(x) < 1e-3))
          this.nodes[kid].extras = {door: Math.hypot(p.t[0], p.t[2]) > 0.2 ? 'swing' : 'slide'};
        kids.push(kid);
      }
      for (const L of lights(data)) kids.push(this.lightNode(L));
      if (kids.length) node.children = kids;
    }
    return idx;
  }

  /** A visual effect (.avfx): its mesh particles (flames, running water, glows) as nodes, one per emitter, placed where
   *  the effect puts them at its start. Each mesh's material carries what the viewer animates in extras.vfx: the draw
   *  mode, the colour curves, the UV sets (scale and scroll curves) and which set the colour and distortion textures
   *  use. The colour texture is the material's base colour, the distortion texture (warps the colour lookup: the
   *  flicker of a flame) its occlusion texture, the mask textures its emissive and metal/rough textures. A quad particle (one sprite) is a square mesh that the
   *  viewer turns to the camera. Streams of sprites (embers, sparks, drops) aren't drawn yet. */
  async effect(path) {
    const fx = parseAvfx(await this.repo.read(path)), kids = [], meshOf = new Map();
    // Where a part rests: one that lives as long as the effect (life -1) takes each curve's settled value, the last
    // key when the curve holds there (the G-Warrior MG's beam rises over 12 frames, then stays: at its start it was a
    // flat square). One re-made over and over (a finite life) replays its curves, so it is taken at its start.
    let settle = false;
    const at = (c, i = 4, def = 0) => curveAt(c, settle && c && c.post !== 1 ? c.keys[c.keys.length - 1][0] : 0, i) ?? def;
    const place = (n, p, defScale = 1) => {
      if (!p) return;
      settle = !(p.life > 0);
      n.translation = [at(p.pos?.x), at(p.pos?.y), at(p.pos?.z)].map(r4);
      n.rotation = eulerToQuat(at(p.rot?.x), at(p.rot?.y), at(p.rot?.z), AVFX_ORDERS[p.rotOrder] ?? 'XYZ');
      const all = at(p.scl?.all, 4, defScale);
      n.scale = [at(p.scl?.x, 4, 1) * all, at(p.scl?.y, 4, 1) * all, at(p.scl?.z, 4, 1) * all].map(r4);
    };
    // An emitter another one makes (and the effect's timeline doesn't start itself) sits inside its maker's transform;
    // every other emitter stands on its own, as before (the timeline's list isn't trusted to leave any out).
    const start = new Set(fx.started), made = new Set(fx.emitters.flatMap(e => e.spawns).filter(i => !start.has(i)));
    const roots = fx.emitters.map((e, i) => i).filter(i => !made.has(i));
    const emitter = async (ei, depth) => {
      const e = fx.emitters[ei];
      if (!e || depth > 4) return null;
      const parts = [];
      for (const {particle} of e.items) {
        const p = fx.particles[particle];
        const quad = p?.type === VFX_QUAD;
        if (!p || !p.color1 || !(quad || ((p.type === VFX_MODEL || p.type === VFX_LIGHT_MODEL) && fx.models[p.model]))) continue;
        // A noise texture as the colour belongs to the game's refraction (heat haze, a water sheet's shimmer), which
        // isn't drawn: added as colour it washes the whole sheet white.
        if (/\/noise[^/]*$/.test(fx.textures[p.color1.tex] ?? '')) continue;
        // An item's silhouette (a mask texture) tinted by a shimmering aura texture: the Titania Shadow Box's wings and
        // the Blades of Innocence's fan. Not seen in game, so not drawn.
        if (/\/mask[^/]*$/.test(fx.textures[p.color1.tex] ?? '') && [p.color2, p.color3].some(c => /\/aura[^/]*$/.test(fx.textures[c?.tex] ?? ''))) continue;
        // Half a glow (glow603/604: a quarter glow, mirrored across U only): the game draws it with its flat bright edge
        // somewhere not yet known (the Indirect Stand Lighting's glow sits on the lamp head and rises up the wall). Drawn
        // centred, the edge hung in mid-air like a box, so it is left out.
        if (quad && /\/glow60[34][^/]*$/.test(fx.textures[p.color1.tex] ?? '') && p.uvSets[p.color1.set]?.scale?.x && curveAt(p.uvSets[p.color1.set].scale.x, 0) === 2) continue;
        const key = `${particle}`;
        if (!meshOf.has(key)) meshOf.set(key, await this.effectMesh(fx, p));
        if (meshOf.get(key) === null) continue;
        const node = {name: `vfx_${particle}`, mesh: meshOf.get(key)};
        place(node, p);
        // The viewer turns it (the material's extras.vfx.spin). The part's own scale comes before its turn (the Altar to
        // Pazuzu's ring is stretched along its axis, then stood up), so the viewer applies that too.
        if (spins(p)) { node.rotation = [0, 0, 0, 1]; node.extras = {vfxScale: node.scale}; node.scale = [1, 1, 1]; }
        this.nodes.push(node); parts.push(this.nodes.length - 1);
      }
      for (const c of e.spawns) if (made.has(c)) { const n = await emitter(c, depth + 1); if (n !== null) parts.push(n); }
      if (!parts.length) return null;
      const en = {name: 'vfx_emitter', children: parts};
      place(en, e);
      this.nodes.push(en); return this.nodes.length - 1;
    };
    for (const ei of roots) { const n = await emitter(ei, 0); if (n !== null) kids.push(n); }
    // The header's revised transform holds every emitter.
    const R = fx.revised;
    if (!kids.length || (R.pos.every(v => !v) && R.rot.every(v => !v) && R.scale.every(v => v === 1))) return kids;
    this.nodes.push({name: 'vfx_revised', translation: R.pos.map(r4), rotation: eulerToQuat(...R.rot), scale: R.scale.map(r4), children: kids});
    return [this.nodes.length - 1];
  }

  async effectMesh(fx, p) {
    const m = p.type === VFX_QUAD ? QUAD : fx.models[p.model];
    const attributes = {POSITION: this._add(m.pos, 5126, 'VEC3', 34962, true), NORMAL: this._add(m.nrm, 5126, 'VEC3', 34962)};
    attributes.COLOR_0 = this._add(m.col, 5121, 'VEC4', 34962); this.accs[attributes.COLOR_0].normalized = true;
    m.uv.forEach((u, i) => { attributes[`TEXCOORD_${i}`] = this._add(u, 5126, 'VEC2', 34962); });
    const tex = (s, mode) => s && fx.textures[s.tex] ? this.image(fx.textures[s.tex], mode).catch(() => null) : null;
    const color = await tex(p.color1, 'rgba'), distort = await tex(p.distort, 'rgba');
    if (color === null) return null;
    const masks = [];
    for (const sl of [p.color2, p.color3]) {
      const t = await tex(sl, 'rgba');
      if (t !== null && t !== undefined) masks.push({t, set: sl.set, color: sl.color, alpha: sl.alpha, border: sl.border, c2a: sl.c2a});
    }
    // Turning to the camera (RotationDirectionBase): screen, camera and move-direction billboards (5, 6, 7) face it
    // fully (1); billboards about Y, camera billboards about Y and tree billboards (4, 8, 9) turn about the upright (2).
    // The others keep the effect's own turn (the Waterfall Partition's pool surface is a quad lying flat).
    const face = [5, 6, 7].includes(p.facing) ? 1 : [4, 8, 9].includes(p.facing) ? 2 : 0;
    // A turn over time (the Hand-poured Coffee's steam spins), as Euler XYZ curves.
    const spin = spins(p) ? {x: p.rot.x, y: p.rot.y, z: p.rot.z, order: AVFX_ORDERS[p.rotOrder] ?? 'XYZ'} : null;
    const vfx = {mode: p.mode, life: p.life, light: p.type === VFX_LIGHT_MODEL, rgb: p.color.rgb, a: p.color.a, face, fresnel: p.fresnel, spin, cull: p.cull, depthTest: p.depthTest, depthWrite: p.depthWrite, soft: p.soft, softRange: fx.softRange, tint: fx.revised.color.map(r4),
      // UV set n reads the model's UV channel n (CUvT is how the UVs are made, by parameter or by pixel position, not a channel).
      sets: p.uvSets.map((u, i) => ({ch: Math.min(i, 3), sx: u.scale?.x, sy: u.scale?.y, ox: u.scroll?.x, oy: u.scroll?.y})),
      colorSet: p.color1.set, distortSet: p.distort?.set ?? -1, distortPower: p.distort?.power ?? null,
      colorBorder: p.color1.border, colorC2a: p.color1.c2a, masks: masks.map(({set, color, alpha, border, c2a}) => ({set, color, alpha, border, c2a}))};
    const mat = {name: 'vfx', doubleSided: true, alphaMode: 'BLEND', extras: {vfx},
      pbrMetallicRoughness: {baseColorTexture: {index: color}, metallicFactor: 0, roughnessFactor: 1}};
    if (distort !== null && distort !== undefined) mat.occlusionTexture = {index: distort};
    // The mask textures (TC2, TC3: soft edges, a second scrolling layer) ride in the emissive and metal/rough slots.
    if (masks[0]) mat.emissiveTexture = {index: masks[0].t};
    if (masks[1]) mat.pbrMetallicRoughness.metallicRoughnessTexture = {index: masks[1].t};
    this.mats.push(mat);
    this.meshes.push({name: 'vfx', primitives: [{attributes, indices: this._add(m.idx, 5123, 'SCALAR', 34963), material: this.mats.length - 1}]});
    return this.meshes.length - 1;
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
