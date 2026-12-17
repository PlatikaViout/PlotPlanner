// The house's plain solid meshes (all but cut-outs, glass, characters and effects: nine in ten of a furnished house's)
// drawn together, in one call for a few hundred of them. three.js draws each mesh on its own, about 4 µs of the
// processor's time, whatever it is drawn for; where only the shape counts they needn't be apart. That is:
//  - The depth of the picture, before the picture (`under`): then no surface behind another is lit, only to be painted
//    over. The lights are most of the graphics card's work, and in a full house that was a third of it or more.
//  - The normals and depth the ambient occlusion reads (`normals`), and the depth for the effects' soft edges (`depth`).
//  - The lamps' shadows (`casters`): six views of the house for each lamp that has them.
// Their shapes are copied, once each, into a few large buffers; where each stands goes along every time, in a small
// texture. So nothing has to be kept in step as items come, go and move: what is drawn is what the scene shows then.
import * as THREE from 'three';

// As three.js's own shader puts a mesh on the screen, operation for operation: the picture's surfaces must land at the
// depth drawn here first. (gl_DrawID: which mesh of the call it is.) Raw shaders: three.js builds its other kinds anew
// for every lighting.
const VERT = `
#ifdef GL_ANGLE_multi_draw
#extension GL_ANGLE_multi_draw : require
#else
#define gl_DrawID _gl_DrawID
uniform int _gl_DrawID;
#endif
precision highp float;
precision highp int;
precision highp sampler2D;
uniform mat4 projectionMatrix;
uniform sampler2D batchingTexture;  // each mesh's modelViewMatrix, four texels each
in vec3 position, normal;
out vec3 vNormal, vPlace;
void main() {
	int w = textureSize( batchingTexture, 0 ).x, i = gl_DrawID * 4;
	ivec2 at = ivec2( i % w, i / w );
	mat4 m = mat4( texelFetch( batchingTexture, at, 0 ), texelFetch( batchingTexture, at + ivec2( 1, 0 ), 0 ), texelFetch( batchingTexture, at + ivec2( 2, 0 ), 0 ), texelFetch( batchingTexture, at + ivec2( 3, 0 ), 0 ) );
	mat3 n = mat3( m );
	vNormal = n * ( normal / vec3( dot( n[0], n[0] ), dot( n[1], n[1] ), dot( n[2], n[2] ) ) );  // (right for any scale, as a normal matrix)
	vec4 mvPosition = vec4( position, 1.0 );
	mvPosition = m * mvPosition;
	vPlace = mvPosition.xyz;
	gl_Position = projectionMatrix * mvPosition;
}`;
// NORMALS: MeshNormalMaterial's (alpha 1: the game's shader type 0, see CutAO.normalFor). DISTANCE: a point light's
// shadow map, MeshDistanceMaterial's (the light is where the camera is). SHADE: a depth cut off by a plane.
const FRAG = `
precision highp float;
precision highp int;
#include <packing>
uniform vec2 reach;
uniform vec4 cut;
in vec3 vNormal, vPlace;
out vec4 outColor;
void main() {
#if defined( NORMALS )
	vec3 n = normalize( vNormal );
	#ifdef TWO_SIDED
	n *= gl_FrontFacing ? 1.0 : - 1.0;
	#endif
	outColor = vec4( n * 0.5 + 0.5, 1.0 );
#elif defined( DISTANCE )
	outColor = packDepthToRGBA( clamp( ( length( vPlace ) - reach.x ) / ( reach.y - reach.x ), 0.0, 1.0 ) );
#else
	#ifdef SHADE
	if ( dot( vPlace, cut.xyz ) + cut.w < 0.0 ) discard;
	#endif
	outColor = vec4( 1.0 );
#endif
}`;
// Each twice: for one-sided meshes and for two-sided. A one-sided mesh casts its shadow from its back faces, as three.js
// has it.
const material = (side, kind, more) => new THREE.RawShaderMaterial({glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, side, blending: THREE.NoBlending,
  defines: {...(kind && {[kind]: ''}), ...(kind === 'NORMALS' && side === THREE.DoubleSide && {TWO_SIDED: ''})},
  uniforms: {reach: {value: new THREE.Vector2()}, cut: {value: new THREE.Vector4()}}, ...more});
const both = (side, kind, more) => [material(side, kind, more), material(THREE.DoubleSide, kind, more)];
const DEPTH = both(THREE.FrontSide, '', {colorWrite: false});
// The picture's depth lies a hair behind the surfaces that follow, which then pass whatever their last bits say.
const UNDER = both(THREE.FrontSide, '', {colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 16});
const NORMALS = both(THREE.FrontSide, 'NORMALS'), SHADE = both(THREE.BackSide, 'SHADE'), DISTANCE = both(THREE.BackSide, 'DISTANCE');
// (what three.js's shadow pass reads a mesh's shadow side from, then sets on the material it draws: the same again)
const CAST = [new THREE.MeshBasicMaterial({shadowSide: THREE.BackSide}), new THREE.MeshBasicMaterial({shadowSide: THREE.DoubleSide})];

const _m = new THREE.Matrix4(), _sphere = new THREE.Sphere(), _frustum = new THREE.Frustum(), _plane = new THREE.Plane();

/** The meshes of one page and side: what three.js takes for a BatchedMesh (its call for many pieces at once), filled
 *  here each time. */
class Pieces extends THREE.Mesh {
  constructor(geometry, side) {
    super(geometry, UNDER[side]);
    Object.assign(this, {isBatchedMesh: true, colorTexture: null, _colorsTexture: null, _multiDrawInstances: null, _multiDrawCount: 0, side,
      frustumCulled: false, matrixAutoUpdate: false, matrixWorldAutoUpdate: false, castShadow: false, receiveShadow: false, renderOrder: -1000});
    this.room(64);
  }
  room(n) {
    const starts = this._multiDrawStarts, counts = this._multiDrawCounts, old = this._matricesTexture;
    this._multiDrawStarts = new Int32Array(n); this._multiDrawCounts = new Int32Array(n);
    this._matricesTexture = new THREE.DataTexture(new Float32Array(n * 16), 256, n / 64, THREE.RGBAFormat, THREE.FloatType);
    if (!old) return;
    this._multiDrawStarts.set(starts); this._multiDrawCounts.set(counts); this._matricesTexture.image.data.set(old.image.data); old.dispose();
  }
  put(shape, view, world) {
    const i = this._multiDrawCount++;
    if (i === this._multiDrawStarts.length) this.room(i * 2);
    this._multiDrawStarts[i] = shape.start * 4; this._multiDrawCounts[i] = shape.count;  // (the start in bytes)
    _m.multiplyMatrices(view, world).toArray(this._matricesTexture.image.data, i * 16);
  }
  raycast() {}
}

/** Those that cast shadows: all of them, and at each drawing the ones its camera sees. */
class Casters extends Pieces {
  constructor(geometry, side) {
    super(geometry, side);
    this.castShadow = true; this.material = CAST[side]; this.customDistanceMaterial = DISTANCE[side];
    this.meshes = []; this.shapes = []; this.spheres = [];
  }
  add(mesh, shape) {
    const i = this.meshes.length, s = this.spheres[i] ??= new THREE.Sphere();
    this.meshes.push(mesh); this.shapes.push(shape); s.copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);
    if (!mesh.frustumCulled) s.radius = Infinity;
  }
  aim(cam) {
    const view = cam.matrixWorldInverse;
    _frustum.setFromProjectionMatrix(_m.multiplyMatrices(cam.projectionMatrix, view));
    this._multiDrawCount = 0;
    for (let i = 0; i < this.meshes.length; i++) if (this.meshes[i].visible && _frustum.intersectsSphere(this.spheres[i])) this.put(this.shapes[i], view, this.meshes[i].matrixWorld);
    this._matricesTexture.needsUpdate = true;
  }
  onBeforeShadow(renderer, mesh, cam, shadowCam) {
    this.aim(shadowCam);
    const m = DISTANCE[this.side]; m.uniforms.reach.value.set(shadowCam.near, shadowCam.far); m.uniformsNeedUpdate = true;
  }
  onBeforeRender(renderer, scene, cam) { this.aim(cam); }
}

/** A large buffer of shapes. */
class Page {
  constructor(vertices, indices) {
    const g = this.geometry = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
    g.boundingSphere = new THREE.Sphere();  // (or three.js works it out from every vertex)
    this.vertices = this.indices = 0;
    this.seen = [new Pieces(g, 0), new Pieces(g, 1)]; this.casts = [new Casters(g, 0), new Casters(g, 1)];
  }
  fits(g) { return this.vertices + g.attributes.position.count <= this.geometry.attributes.position.count && this.indices + g.index.count <= this.geometry.index.count; }
  /** Copy a shape in: where it lies. */
  add(g) {
    const {position, normal} = this.geometry.attributes, index = this.geometry.index, v = this.vertices, n = g.attributes.position.count, start = this.indices, count = g.index.count, from = g.index.array;
    position.array.set(g.attributes.position.array, v * 3); normal.array.set(g.attributes.normal.array, v * 3);
    for (let i = 0; i < count; i++) index.array[start + i] = from[i] + v;
    for (const [a, at, size] of [[position, v * 3, n * 3], [normal, v * 3, n * 3], [index, start, count]]) { a.addUpdateRange(at, size); a.needsUpdate = true; }
    this.vertices += n; this.indices += count;
    return {page: this, start, count, position: g.attributes.position};
  }
  dispose() { this.geometry.dispose(); for (const s of [...this.seen, ...this.casts]) s._matricesTexture.dispose(); }
}

const FIRST_VERTICES = 1 << 17, MOST_VERTICES = 1 << 20;
const plainAttribute = a => a?.array instanceof Float32Array && a.itemSize === 3 && !a.isInterleavedBufferAttribute;
const holder = () => Object.assign(new THREE.Object3D(), {matrixAutoUpdate: false, matrixWorldAutoUpdate: false});

export class Batch {
  constructor(renderer) {
    this.info = renderer.info;
    this.pages = []; this.shapes = new WeakMap();  // a mesh's geometry -> where its copy lies (Page.add)
    this.apart = new Set();  // meshes never drawn together for a camera (gather: they go to this.rest)
    // What draws them: in the scene it is hidden (under), so that nothing else that goes through the scene meets it.
    this.root = Object.assign(holder(), {visible: false});
    this.rest = [];  // the other meshes in view at the last gather
    this.castRoot = holder(); this.castRest = [];  // what casts shadows, and the other meshes among it (casters)
  }
  /** Whether a mesh can be drawn here: solid all over, as it stands in its buffers. */
  takes(o) {
    const m = o.material, g = o.geometry;
    return m.isMeshStandardMaterial && !m.transparent && m.depthWrite && m.depthTest && !(m.alphaTest > 0) && !m.alphaHash && !m.polygonOffset && !m.wireframe && m.visible && m.side !== THREE.BackSide &&
      !o.isSkinnedMesh && !o.isInstancedMesh && !o.userData.vfx && !m.userData.aoType7 && !g.morphAttributes.position && g.index && g.drawRange.count === Infinity &&
      plainAttribute(g.attributes.position) && plainAttribute(g.attributes.normal) && o.matrixWorld.determinant() > 0;  // (mirrored: its faces turn the other way)
  }
  shape(g) {
    let s = this.shapes.get(g);
    if (s && s.position === g.attributes.position) return s;
    let p = this.pages.at(-1);
    if (!p?.fits(g)) {
      const n = Math.max(Math.min(FIRST_VERTICES << this.pages.length, MOST_VERTICES), g.attributes.position.count);
      p = new Page(n, Math.max(n * 3, g.index.count)); this.pages.push(p); this.root.add(...p.seen);
    }
    this.shapes.set(g, s = p.add(g));
    this.info.render.frame++;  // three.js sends a changed shape once for each of its frame numbers: not skipped if this one's was already
    return s;
  }
  /** Take what the scene shows to a camera now (its matrices are current): the meshes drawn together, and this.rest, the
   *  others; `without`: a set of meshes left out of both. */
  gather(scene, cam, without = null) {
    const view = cam.matrixWorldInverse, rest = this.rest; rest.length = 0;
    for (const p of this.pages) for (const s of p.seen) s._multiDrawCount = 0;
    _frustum.setFromProjectionMatrix(_m.multiplyMatrices(cam.projectionMatrix, view));
    const walk = o => {
      if (!o.visible) return;
      if (o.isMesh && !without?.has(o) && o.layers.test(cam.layers)) {
        const g = o.geometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        if (!o.frustumCulled || _frustum.intersectsSphere(_sphere.copy(g.boundingSphere).applyMatrix4(o.matrixWorld))) {
          if (!this.apart.has(o) && this.takes(o)) { const s = this.shape(g); s.page.seen[o.material.side === THREE.DoubleSide ? 1 : 0].put(s, view, o.matrixWorld); } else rest.push(o);
        }
      }
      const c = o.children; for (let i = 0; i < c.length; i++) walk(c[i]);
    };
    walk(scene);
    for (const p of this.pages) for (const s of p.seen) if (s.visible = s._multiDrawCount > 0) s._matricesTexture.needsUpdate = true;
  }
  /** Draw only their normals and depth, or their depth alone, into the renderer's target as it is. */
  normals(renderer, cam) { this.draw(renderer, cam, NORMALS); }
  depth(renderer, cam) { this.draw(renderer, cam, DEPTH); }
  draw(renderer, cam, materials) {
    const was = this.root.visible, put = list => { for (const p of this.pages) for (const s of p.seen) s.material = list[s.side]; };
    put(materials); this.root.visible = true;
    try { renderer.render(this.root, cam); } finally { this.root.visible = was; put(UNDER); }
  }
  /** Draw the scene (root is in it), their depth first. */
  under(draw) { this.root.visible = true; try { draw(); } finally { this.root.visible = false; } }
  /** What the scene shows that casts shadows, to draw those from in its place: an object with the plain solid meshes
   *  together and, beside them, the others (this.castRest). For three.js's shadow maps of point lights, or to render
   *  (shade). */
  casters(scene, cam, leave = null) {  // leave: a set of objects left out, with all in them
    const rest = this.castRest; rest.length = 0;
    for (const p of this.pages) for (const c of p.casts) c.meshes.length = c.shapes.length = 0;
    const walk = o => {
      if (!o.visible || leave?.has(o)) return;
      if (o.castShadow && (o.isMesh || o.isLine || o.isPoints) && o.layers.test(cam.layers)) {
        const side = !o.isMesh || !this.takes(o) ? null : o.material.shadowSide ?? (o.material.side === THREE.DoubleSide ? THREE.DoubleSide : THREE.BackSide);
        if (side === THREE.BackSide || side === THREE.DoubleSide) {
          if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
          const s = this.shape(o.geometry); s.page.casts[side === THREE.DoubleSide ? 1 : 0].add(o, s);
        } else rest.push(o);
      }
      const c = o.children; for (let i = 0; i < c.length; i++) walk(c[i]);
    };
    walk(scene);
    this.castRoot.children = [...this.pages.flatMap(p => p.casts.filter(c => c.meshes.length)), ...rest];
    return this.castRoot;
  }
  /** Draw those casters' depth as a camera sees it, but for what lies behind a plane; the others' materials (and the
   *  renderer's clipping, for them) are the caller's to set. */
  shade(renderer, cam, plane) {
    const put = list => { for (const p of this.pages) for (const c of p.casts) c.material = list[c.side]; };
    put(SHADE); _plane.copy(plane).applyMatrix4(cam.matrixWorldInverse);
    for (const m of SHADE) { m.uniforms.cut.value.set(..._plane.normal, _plane.constant); m.uniformsNeedUpdate = true; }
    try { renderer.render(this.castRoot, cam); } finally { put(CAST); }
  }
  /** Forget every shape: another house. (What is drawn next is copied in again.) */
  clear() {
    for (const p of this.pages) p.dispose();
    this.pages = []; this.shapes = new WeakMap(); this.root.clear(); this.rest.length = this.castRest.length = 0; this.castRoot.children = [];
  }
}
