// Draws the game's effects (what fxsim.js works out) with the game's own formulas: every particle in view goes into one
// texture of numbers, and each kind of particle of an effect is one draw for all its copies in the house. The sprites of a
// stream (embers, sparks, drops) are made in the vertex shader, from the particle's age and seed. See docs/FORMATS.md,
// "Effects". (Raw shaders: three.js builds its others once for every number of lights and every target.)
import {readAvfx, PT} from './avfx.js';
import {prepare, simulate, write, texels, mul, hash, TEXELS, TRAIL} from './fxsim.js';

const WIDE = 1024;  // the numbers' texture, texels across
const GONE = 15;  // frames in which what is switched off fades (most of the game's: 10 to 30)
const MESH = 0, QUAD = 1, SPRITE = 2, BEAM = 3, PATH = 4, DISC = 5;  // what the plain shader draws (kind)

const VS = `precision highp float; precision highp int; precision highp sampler2D;
uniform mat4 viewMatrix, projectionMatrix; uniform vec3 cameraPosition;
in vec3 position, nrm; in vec2 t0, t1, t2, t3; in vec4 fxc;
uniform sampler2D fxData; uniform int base, stride, subs, kind, face; uniform float pull; uniform ivec4 slotSet, slotCh; uniform ivec2 warpSet; uniform vec2 disc;
// (centroid: where an edge cuts a pixel, read within the shape, not at the pixel's middle beyond it)
centroid out vec2 vU1, vU2, vU3, vU4, vD; centroid out vec4 vC; out vec4 vSide, vFace; centroid out vec3 vN, vV; out vec3 vMisc;
int who;
vec4 D(int k) { int i = base + who * stride + k; return texelFetch(fxData, ivec2(i % ${WIDE}, i / ${WIDE}), 0); }
vec2 uvBy(int s, vec2 q) { return vec2(dot(D(9 + s * 2).xyz, vec3(q, 1.0)), dot(D(10 + s * 2).xyz, vec3(q, 1.0))); }
vec2 ch(int c) { return c == 1 ? t1 : c == 2 ? t2 : c == 3 ? t3 : t0; }
vec3 turn(vec3 p, vec3 a) {  // about Z, then X, then Y
  vec3 c = cos(a), s = sin(a);
  p = vec3(p.x * c.z - p.y * s.z, p.x * s.z + p.y * c.z, p.z);
  p = vec3(p.x, p.y * c.x - p.z * s.x, p.y * s.x + p.z * c.x);
  return vec3(p.x * c.y + p.z * s.y, p.y, -p.x * s.y + p.z * c.y);
}
#ifdef STREAM
// sA: how many, where from, which way, their axes; sB: the picture's cells across and down, frames a cell, random first
// cells; sC: frames between blocks, random frames, blocks at once, life; sD: sprites a block, rounds through the cells,
// random life, flags (1 born again, 2 mirrored at random, 4 one random size for both sides, 8 moves with the particle, 16
// sized by the particle)
uniform sampler2D fxPoints; uniform ivec4 sA, sB, sC, sD; uniform vec3 around, drag, pullDown, turn0, turnV, turnR, turnVR;
uniform vec4 sSize, sRand, sMisc, sMisc2, col0, col1, col2, col3, frames; uniform int points; uniform bool line; uniform vec4 headCol, tailCol;
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 rnd(uint s, int i, int k) { return vec3(pcg(uvec3(s, uint(i), uint(k))) >> 8u) / 16777216.0; }
vec3 steps(vec3 a) { return trunc(a * 162.97466) / 162.97466; }  // the game keeps turns in 1024ths, cut off
#endif
#ifdef DECAL
out vec3 vA1, vB1, vA2, vB2; flat out mat4 vInv;
#endif
#ifdef ONSCREEN
flat out vec3 pA[5]; flat out vec3 pB[5]; flat out vec2 vMid;
#endif
void main() {
  who = gl_InstanceID / subs; int sub = gl_InstanceID % subs;
  vec4 m0 = D(0), m1 = D(1), m2 = D(2), misc = D(4), rot = D(5), size = D(6);
  vec3 centre = vec3(m0.w, m1.w, m2.w), world, n = vec3(0.0, 0.0, 1.0); mat3 M = mat3(m0.x, m1.x, m2.x, m0.y, m1.y, m2.y, m0.z, m1.z, m2.z);
  vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]), camB = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  vC = D(3) * fxc; vMisc = vec3(misc.z, rot.w, D(11).w); vSide = D(7); vFace = D(8);
  vec2 q0 = ch(slotCh.x); bool dead = false;
  #if defined(STREAM)
    uint seed = uint(misc.y); int blk = max(sD.x, 1), b = sub / blk, j = sub % blk;
    vec3 r0 = rnd(seed, b, 0), r1 = rnd(seed, b, 1), r2 = rnd(seed, b, 2), r3 = rnd(seed, b, 3), r4 = rnd(seed, b, 4), r5 = rnd(seed, b, 5);
    float age = misc.x - float(sC.x * (b / max(sC.z, 1))) - floor(r2.y * float(sC.y + 1)), life = float(sC.w);
    if (life > 0.0 && sD.z > 0) life = max(1.0, life + floor(r2.z * float(2 * sD.z + 1)) - float(sD.z));
    if (age < 0.0) dead = true;
    if (life > 0.0) { if ((sD.w & 1) != 0) age = mod(max(age, 0.0), life); else if (age >= life) dead = true; }
    age = max(age, 0.0);
    vec3 sc = vec3(length(M[0]), length(M[1]), length(M[2]));
    #ifdef TRAILS  // the sprite's own place: where the particle was when it was born
      if (misc.w > 0.0) {
        float f = clamp(age / misc.w, 0.0, 1.0) * ${TRAIL - 1}.0; int k = min(int(f), ${TRAIL - 2}); f -= float(k);
        m0 = mix(D(${TEXELS} + k * 3), D(${TEXELS + 3} + k * 3), f); m1 = mix(D(${TEXELS + 1} + k * 3), D(${TEXELS + 4} + k * 3), f); m2 = mix(D(${TEXELS + 2} + k * 3), D(${TEXELS + 5} + k * 3), f);
        centre = vec3(m0.w, m1.w, m2.w); M = mat3(m0.x, m1.x, m2.x, m0.y, m1.y, m2.y, m0.z, m1.z, m2.z);
      }
    #endif
    vec3 p = vec3(0.0), dir, en = vec3(0.0, 1.0, 0.0);
    if (sA.y == 1 && points > 0) { int e = b % points; p = texelFetch(fxPoints, ivec2(e * 2, 0), 0).xyz; en = texelFetch(fxPoints, ivec2(e * 2 + 1, 0), 0).xyz; }
    float az = 6.2831853 * r0.x;
    if (sA.z == 0) { float c = 2.0 * r0.y - 1.0, s = sqrt(1.0 - c * c); dir = vec3(s * cos(az), c, s * sin(az)); }
    else if (sA.z == 1) { float c = mix(cos(sMisc2.x), cos(sMisc2.y), r0.y), s = sqrt(max(0.0, 1.0 - c * c)); dir = vec3(s * cos(az), c, s * sin(az)); }
    else dir = sA.z == 2 ? vec3(1.0, 0.0, 0.0) : sA.z == 3 ? vec3(0.0, 1.0, 0.0) : sA.z == 4 ? vec3(0.0, 0.0, 1.0) : en;
    p += sA.y != 1 && sA.z == 1 ? dir * r1 * around : (2.0 * r1 - 1.0) * around;
    vec3 v = dir * mix(sMisc.x, sMisc.y, r0.z), far = v * age, ten = vec3(age * 10.0);  // ten steps a frame, each slowed by the drag
    for (int i = 0; i < 3; i++) if (abs(1.0 - drag[i]) > 1e-5) far[i] = v[i] * 0.1 * drag[i] * (1.0 - pow(max(drag[i], 1e-6), ten[i])) / (1.0 - drag[i]);
    vec3 g = 0.5 * pullDown * age * age, at = (sD.w & 8) != 0 ? M * (p + far + g) + centre : M * (p + far) + centre + g;
    vec2 hs = mix(sSize.xy, sSize.zw, life > 0.0 ? pow(clamp(age / life, 0.0, 1.0), sMisc.z) : 0.0);
    float rx = mix(sRand.x, sRand.y, r3.x); hs *= vec2(rx, (sD.w & 4) != 0 ? rx : mix(sRand.z, sRand.w, r3.y));
    hs *= (sD.w & 16) != 0 ? sc.xy : vec2(D(9).w, D(10).w);
    if (line) {
      // A spark: one pixel wide, from the sprite on, as long as its way since the last frame (60 a second), within limits.
      vec3 vel = M * (v * pow(max(drag, vec3(1e-6)), ten) + pullDown * age); float vl = length(vel), own = (sD.w & 16) != 0 ? (sc.x + sc.y + sc.z) / 3.0 : 1.0, s = D(9).w * own;
      if (vl < 1e-7) dead = true;
      world = at + vel / max(vl, 1e-7) * position.y * min(sMisc2.w * s, max(sMisc2.z * s, vl * 0.5)) * own; vC *= position.y > 0.5 ? headCol : tailCol;
    } else {
      vec3 a = steps(turn0 + (2.0 * r4 - 1.0) * turnR) + steps(turnV + (2.0 * r5 - 1.0) * turnVR) * age; a.z += float(j) * 6.2831853 / float(blk);
      mat3 B = mat3(camR, camU, camB);
      if (sA.w > 0) { vec3 ez = cross(vSide.xyz, vFace.xyz) * vSide.w; B = sA.w == 1 || sA.w == 3 ? mat3(vSide.xyz, -ez, vFace.xyz) : mat3(vSide.xyz, vFace.xyz, ez); }  // its emitter's own axes
      world = at + B * turn(vec3((position.xy + sMisc2.zw) * hs, 0.0), a);
    }
    vC *= age <= frames.x ? col0 : age < frames.y ? mix(col0, col1, (age - frames.x) / max(frames.y - frames.x, 1e-3)) : age < frames.z ? mix(col1, col2, (age - frames.y) / max(frames.z - frames.y, 1e-3))
      : age < frames.w ? mix(col2, col3, (age - frames.z) / max(frames.w - frames.z, 1e-3)) : col3;
    int cells = max(sB.x * sB.y, 1), cell = int(floor(r2.x * float(max(sB.w, 0) + 1))) % cells, gone = sB.z > 0 ? int(age) / sB.z : 0;
    if (sD.y > 0 && gone >= cells * sD.y) dead = true;
    cell = sD.y < 0 ? min(cell + gone, cells - 1) : (cell + gone) % cells;
    vec2 q = position.xy * vec2(0.5, -0.5) + 0.5; if ((sD.w & 2) != 0 && r3.z > 0.5) q.x = 1.0 - q.x;
    q0 = (vec2(cell % max(sB.x, 1), cell / max(sB.x, 1)) + q) / vec2(max(sB.xy, ivec2(1))) - 0.5;
  #elif defined(DECAL)
    world = M * position + centre; vInv = inverse(mat4(vec4(M[0], 0.0), vec4(M[1], 0.0), vec4(M[2], 0.0), vec4(centre, 1.0)));
    vA1 = D(9 + slotSet.x * 2).xyz; vB1 = D(10 + slotSet.x * 2).xyz; vA2 = D(9 + slotSet.y * 2).xyz; vB2 = D(10 + slotSet.y * 2).xyz;
  #else
    if (kind == ${SPRITE}) world = centre + mat3(camR, camU, camB) * turn(vec3(position.xy * 0.5 * size.xy, 0.0), rot.xyz);  // a powder without a stream, and the windmill
    else if (kind == ${BEAM}) {
      vec3 p0 = centre, p1 = centre + (face == 0 ? M[0] : face == 1 ? M[1] : M[2]) * size.w; float wd = vSide.x * D(9).w;
      vec3 Q[4]; Q[1] = p0; Q[2] = p1; Q[0] = p0 - normalize(cross(cross(p1 - p0, p0 - cameraPosition), camB)) * wd; Q[3] = p1 + normalize(cross(cross(p1 - p0, p1 - cameraPosition), camB)) * wd;
      int i = int(position.y); vec3 a = Q[max(i - 1, 0)]; world = Q[i] + normalize(cross(Q[min(i + 1, 3)] - a, cameraPosition - a)) * position.x * wd;
    } else if (kind == ${PATH}) {  // a line of points with a width, turned to the camera
      int i = int(position.y), last = stride - ${TEXELS} - 1; vec3 p = D(${TEXELS} + i).xyz, w = D(${TEXELS} + max(i - 1, 0)).xyz - D(${TEXELS} + min(i + 1, last)).xyz; vec3 side = cross(w, p - cameraPosition); float l = length(side);
      world = p + (l > 1e-5 ? side / l : vec3(0.0)) * position.x * size.w * position.z;  // (points that lie together have no width: pulled out of the picture, they drew spikes)
    } else if (kind == ${DISC}) {  // a ring of strips: about the axis (position.z its start), from the inner edge to the outer (position.x)
      float a = position.z * 6.2831853 + position.y * disc.x, e = position.x + (pow(position.x, 4.0) - position.x) * disc.y; vec4 m = mix(vec4(vSide.xz, vFace.xz), vec4(vSide.yw, vFace.yw), position.y);
      world = centre + M * mix(vec3(cos(a) * (m.y - m.x), m.z, -sin(a) * (m.y - m.x)), vec3(cos(a) * (m.y + m.x), m.w, -sin(a) * (m.y + m.x)), e);
    } else {
      vec3 p = position; n = nrm;
      if (kind == ${QUAD}) { p = face == 0 ? vec3(0.0, p.xy) : face == 1 ? vec3(p.x, 0.0, -p.y) : p; n = face == 0 ? vec3(1.0, 0.0, 0.0) : face == 1 ? vec3(0.0, 1.0, 0.0) : n; }
      if (face >= 3 && face <= 9) {
        // Turned to the camera (RBDT): 5 square to the screen, 4 and 8 about the world's upright, 9 about its own, the others to the camera's place.
        mat3 B; vec3 to = cameraPosition - centre;
        if (face == 5) B = mat3(camR, camU, camB);
        else if (face == 9) { vec3 y = normalize(M[1]), x = normalize(cross(y, to)); B = mat3(x, y, cross(x, y)); }  // (about its own upright, which holds its turn: the Miniature Gold Saucer's beams)
        else if (face == 4 || face == 8) { if (face == 4) to = camB;  // (4 along its view, not to its place)
          vec3 z = normalize(vec3(to.x, 0.0, to.z)); B = mat3(vec3(z.z, 0.0, -z.x), vec3(0.0, 1.0, 0.0), z); }
        else { vec3 z = normalize(to), x = normalize(cross(camU, z)); B = mat3(x, cross(z, x), z); }
        vec3 a = face == 9 ? vec3(0.0) : rot.xyz;  // (its own turn first)
        world = centre + B * turn(p * size.xyz, a); n = B * turn(n, a);
      } else { world = centre + M * p; n = M * (n / vec3(dot(M[0], M[0]), dot(M[1], M[1]), dot(M[2], M[2]))); }
    }
  #endif
  vU1 = uvBy(slotSet.x, q0); vU2 = uvBy(slotSet.y, ch(slotCh.y)); vU3 = uvBy(slotSet.z, ch(slotCh.z)); vU4 = uvBy(slotSet.w, ch(slotCh.w)); vD = uvBy(warpSet.x, ch(warpSet.y));
  vec4 mv = viewMatrix * vec4(world, 1.0); vN = mat3(viewMatrix) * n; vV = -mv.xyz; gl_Position = projectionMatrix * mv;
  if (pull != 0.0) {  // drawn as if nearer (DpOf): the game adds it to the depth of a camera whose near plane is 0.1 m
    float w = gl_Position.w; w = max(0.11, w / max(1.0 + 10.0 * pull * D(9).w / w, 0.05)); gl_Position.z = (projectionMatrix[2][2] * -w + projectionMatrix[3][2]) / w * gl_Position.w; }
  #ifdef ONSCREEN
    for (int k = 0; k < 5; k++) { int s = k < 4 ? slotSet[k] : warpSet.x; pA[k] = D(9 + s * 2).xyz; pB[k] = D(10 + s * 2).xyz; }
    vec4 mid = projectionMatrix * viewMatrix * vec4(centre, 1.0); vMid = mid.xy / mid.w * vec2(0.5, -0.5) + 0.5;
  #endif
  if (dead) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

// Textures are taken as they are stored, and the picture holds the light's square root while effects draw (Gamma): the
// game's "gamma 2" picture, which its output squares after them. Straight on the screen (no composer) each squares its own.
const FS = `precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;
#include <packing>
#include <tonemapping_pars_fragment>
out vec4 result;
#ifdef PICTURES
uniform sampler2DArray map;
#else
uniform sampler2D map;
#endif
uniform sampler2D warp, mask1, mask2, mask3, sceneDepth; uniform bool useWarp, soft, useFresnel, screen, rooted, toned, deep; uniform int blendMode, masks; uniform ivec2 m1Mode, m2Mode, m3Mode;
uniform vec2 viewSize, calc; uniform float camNear, camFar, softRange; uniform vec4 toAlpha, warpTo; uniform ivec4 slotOn; uniform int warpOn; uniform mat4 invViewProj;
centroid in vec2 vU1, vU2, vU3, vU4, vD; centroid in vec4 vC; in vec4 vSide, vFace; centroid in vec3 vN, vV; in vec3 vMisc;
#if defined(BUMP) || defined(SHINE)
uniform mat4 viewMatrix; uniform sampler2D bump; uniform samplerCube shine; uniform float bumpPower, shineRate; uniform int shineMode;
#endif
#ifdef DECAL
in vec3 vA1, vB1, vA2, vB2; flat in mat4 vInv;
#endif
#ifdef ONSCREEN
flat in vec3 pA[5]; flat in vec3 pB[5]; flat in vec2 vMid;
/** A UV set laid over the screen, about the particle's middle (CUvT 1). */
vec2 onScreen(int on, vec3 a, vec3 b, vec2 uv) { vec3 q = vec3(gl_FragCoord.x / viewSize.x - vMid.x, 1.0 - gl_FragCoord.y / viewSize.y - vMid.y, 1.0); return on != 0 ? vec2(dot(q, a), dot(q, b)) + vMid - 0.5 : uv; }
#endif
/** bC2A: white, with its brightness as its alpha. */
vec4 whiteIf(vec4 c, float on) { return on > 0.5 ? vec4(1.0, 1.0, 1.0, dot(c.rgb, vec3(0.298912, 0.586611, 0.114478))) : c; }
// A further texture on what is there: its colour by mode (0 times, 1 plus, 2 minus, 3 the larger, 4 the smaller, 5 not), its
// alpha by mode (0 times, 1 the larger, 2 the smaller, 3 not).
vec4 layer(vec4 c, vec4 t, ivec2 m) {
  c.rgb = m.x == 0 ? c.rgb * t.rgb : m.x == 1 ? c.rgb + t.rgb : m.x == 2 ? c.rgb - t.rgb : m.x == 3 ? max(c.rgb, t.rgb) : m.x == 4 ? min(c.rgb, t.rgb) : c.rgb;
  c.a = m.y == 0 ? c.a * t.a : m.y == 1 ? max(c.a, t.a) : m.y == 2 ? min(c.a, t.a) : c.a;
  return c;
}
// The house's depth: the picture's own (Gamma copies it), or half its size where the picture has none to copy. The four texels about a point, with their shares, how far from the camera
// each is, and how much they differ. Between them lies a surface (it is straight in the depth), or an edge.
vec4 depths(vec2 at, out vec4 share) {
  ivec2 size = textureSize(sceneDepth, 0); vec2 p = at * vec2(size) - 0.5, f = fract(p); ivec2 a = clamp(ivec2(floor(p)), ivec2(0), size - 1), b = min(a + 1, size - 1);
  share = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
  return vec4(texelFetch(sceneDepth, a, 0).x, texelFetch(sceneDepth, ivec2(b.x, a.y), 0).x, texelFetch(sceneDepth, ivec2(a.x, b.y), 0).x, texelFetch(sceneDepth, b, 0).x);
}
vec4 away(vec4 z) { return camNear * camFar / (camFar - (camFar - camNear) * z); }
float spread(vec4 d) { return max(max(d.x, d.y), max(d.z, d.w)) - min(min(d.x, d.y), min(d.z, d.w)); }
void main() {
  vec2 u1 = vU1, u2 = vU2, u3 = vU3, u4 = vU4, ud = vD; float edge = 1.0;
  #ifdef ONSCREEN
    u1 = onScreen(slotOn.x, pA[0], pB[0], u1); u2 = onScreen(slotOn.y, pA[1], pB[1], u2); u3 = onScreen(slotOn.z, pA[2], pB[2], u3); u4 = onScreen(slotOn.w, pA[3], pB[3], u4); ud = onScreen(warpOn, pA[4], pB[4], ud);
  #endif
  #ifdef DECAL  // a box laid on the house: what stands inside it takes the texture, along the box's Y
    vec2 at = gl_FragCoord.xy / viewSize; vec4 s, z = depths(at, s), w = invViewProj * vec4(vec3(at, spread(away(z)) < 0.1 ? dot(z, s) : texture(sceneDepth, at).x) * 2.0 - 1.0, 1.0); vec3 p = (vInv * vec4(w.xyz / w.w, 1.0)).xyz;
    if (any(greaterThan(abs(p), vec3(0.5)))) discard;
    edge = min((0.5 - abs(p.y)) * 5.0, 1.0); vec3 q = vec3(-p.x, -p.z, 1.0); u1 = vec2(dot(q, vA1), dot(q, vB1)); u2 = vec2(dot(q, vA2), dot(q, vB2));
    #ifdef RING  // a ring on the floor instead: its width across the picture
      float t = (length(p.xz) - 0.5 + vMisc.y) / (2.0 * vMisc.y); if (t < 0.0 || t > 1.0) discard;
      q = vec3(0.5 - t, atan(p.x, p.z) / 6.2831853, 1.0); u1 = vec2(dot(q, vA1), dot(q, vB1)); u2 = vec2(dot(q, vA2), dot(q, vB2));
    #endif
  #endif
  if (useWarp) { vec2 d = (texture(warp, ud).rg - 0.5) * vMisc.x; u1 += d * warpTo.x; u2 += d * warpTo.y; u3 += d * warpTo.z; u4 += d * warpTo.w; }
  #ifdef PICTURES
    vec4 c = whiteIf(texture(map, vec3(u1, floor(vMisc.z + 0.5))), toAlpha.x);
  #else
    vec4 c = screen ? vec4(sqrt(max(texture(map, vec2(u1.x, 1.0 - u1.y)).rgb, 0.0)), 1.0) : whiteIf(texture(map, u1), toAlpha.x);  // (screen: the picture behind it)
  #endif
  c = vec4(calc.x > 0.5 ? c.rgb : vec3(1.0), calc.y > 0.5 ? c.a : 1.0);
  if (masks > 0) c = layer(c, whiteIf(texture(mask1, u2), toAlpha.y), m1Mode);
  if (masks > 1) c = layer(c, whiteIf(texture(mask2, u3), toAlpha.z), m2Mode);
  if (masks > 2) c = layer(c, whiteIf(texture(mask3, u4), toAlpha.w), m3Mode);
  vec3 N = normalize(vN);
  #ifdef BUMP  // a picture of bumps turns the surface (TN)
    vec2 ub = BUMP == 1 ? u2 : BUMP == 2 ? u3 : u4; vec3 px = -dFdx(vV), py = -dFdy(vV), bn = texture(bump, ub).xyz - 0.5; vec2 tx = dFdx(ub), ty = dFdy(ub);
    vec3 a1 = cross(py, N), a2 = cross(N, px), tg = a1 * tx.x + a2 * ty.x, bt = a1 * tx.y + a2 * ty.y; float big = inversesqrt(max(max(dot(tg, tg), dot(bt, bt)), 1e-20));
    N = normalize((tg * bn.x + bt * bn.y) * big * bumpPower + N * bn.z);
  #endif
  #ifdef SHINE  // and what the surface mirrors (TR)
    vec3 rl = texture(shine, transpose(mat3(viewMatrix)) * reflect(-normalize(vV), N)).rgb;
    c.rgb = shineMode == 1 ? c.rgb + rl * shineRate : shineMode == 3 ? max(c.rgb, rl * shineRate) : mix(c.rgb, c.rgb * rl, shineRate);
  #endif
  if (useFresnel) c *= mix(vSide, vFace, pow(max(abs(dot(N, normalize(vV))), 1e-5), vMisc.y));
  c = max(c * vC, 0.0); c.a *= edge;
  #ifndef DECAL
  if (soft && deep) {  // fades where it meets what is behind it
    // (At an edge each texel of the depth fades for itself, without those in front of it: by one alone, edges before and
    // behind a glow were rows of dots.)
    vec4 w, z = depths(gl_FragCoord.xy / viewSize, w); float here = -perspectiveDepthToViewZ(gl_FragCoord.z, camNear, camFar), slant = length(vV) / max(vV.z, 1e-3) / softRange;
    vec4 d = (away(z) - here) * slant, e = clamp(d, 0.0, 1.0), on = step(0.0, d) * w; float f = clamp((away(vec4(dot(z, w))).x - here) * slant, 0.0, 1.0), n = dot(on, vec4(1.0));
    float fade = mix(f * f, n > 0.0 ? dot(e * e, on) / n : 0.0, smoothstep(0.5, 1.5, spread(d)));
    if (n < 0.01) {  // (what is here is in front of it, yet it shows in part of the pixel, which an edge cuts: by the depths beside it)
      vec3 o = vec3(1.0, -1.0, 0.0); vec2 at = gl_FragCoord.xy;
      z = vec4(textureLod(sceneDepth, (at + o.xz) / viewSize, 0.0).x, textureLod(sceneDepth, (at + o.yz) / viewSize, 0.0).x, textureLod(sceneDepth, (at + o.zx) / viewSize, 0.0).x, textureLod(sceneDepth, (at + o.zy) / viewSize, 0.0).x);
      d = (away(z) - here) * slant; e = clamp(d, 0.0, 1.0); on = step(0.0, d); n = dot(on, vec4(1.0)); fade = n > 0.0 ? dot(e * e, on) / n : 0.0;
    }
    c.a *= fade;
  }
  #endif
  c.a = min(c.a, 1.0); if (c.a < 1.0 / 255.0) discard;
  if (blendMode == 1) c.rgb = mix(vec3(1.0), clamp(c.rgb, 0.0, 1.0), c.a); else if (blendMode == 4) c.rgb = clamp(c.rgb * c.a, 0.0, 1.0); else if (blendMode == 2 || blendMode == 3) c.rgb *= c.a;
  // (Add, subtract, screen: what they take of the marks in the picture's alpha, the glare's share and the skin's, is as much
  // as they change its light, not their own alpha, which is 1 over a glow's whole square.)
  if (blendMode >= 2 && blendMode <= 4) c.a = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  result = c;
  if (!rooted && blendMode != 1) {  // straight onto the screen: the light, through the page's tone curve, as sRGB
    c.rgb *= c.rgb; if (toned) c.rgb = ACESFilmicToneMapping(c.rgb);
    result.rgb = mix(c.rgb * 12.92, 1.055 * pow(max(c.rgb, 0.0), vec3(0.41666)) - 0.055, step(0.0031308, c.rgb));
  }
}`;

// Draw mode (RMT): 0 blend, 1 multiply, 2 add, 3 subtract, 4 screen; 9 to 12 as 1 to 4 (5 to 8 don't occur).
const first = c => [...(c?.RGB?.keys[0].slice(2) ?? [1, 1, 1]), c?.A?.keys[0][4] ?? 1];  // a colour that stays
const blendKind = m => m >= 9 && m <= 12 ? m - 8 : m <= 4 ? m ?? 0 : 0;

/** The effects of the page. `load`: {effect(path), texture(path)} -> Promise of an .avfx file's bytes and of {width, height,
 *  data (RGBA)}; `soft`: the uniforms of the house's depth; `layer`: the camera layer they draw on; `build(mesh)`: start its
 *  shader, gives a function telling whether that is ready. */
export class Effects {
  constructor(THREE, {load, soft, layer, build}) {
    Object.assign(this, {THREE, load, soft, layer, build}); this.defs = new Map(); this.textures = new Map(); this.read = new Map(); this.count = 0;
    this.white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); this.white.needsUpdate = true;
    this.rooted = {value: false}; this.picture = {value: null};  // whether the picture holds roots now (Gamma), and its copy from before the effects
    this.deep = {value: false}; this.toned = {value: false};  // whether the house's depth is there to read; on the screen, whether the picture is toned
    this.loading = 0;  // files still on their way
  }
  /** The effect at `path`, made ready: {def (null until it is there)}. */
  def(path) {
    let d = this.defs.get(path);
    if (!d) {
      this.defs.set(path, d = {path, def: null, nth: 0}); this.loading++;
      this.load.effect(path).then(b => { d.def = prepare(readAvfx(b)); }).catch(e => console.warn(path, e.message)).finally(() => { this.loading--; });
    }
    return d;
  }
  /** A cube of six pictures (what a surface mirrors): {t, ready}. */
  cube(path) {
    const T = this.THREE, key = `${path}|cube`; let e = this.textures.get(key);
    if (!e) {
      this.textures.set(key, e = {t: null, ready: false}); this.loading++;
      Promise.all([0, 1, 2, 3, 4, 5].map(i => this.pixels(`${path}#${i}`))).then(f => {
        e.t = Object.assign(new T.CubeTexture(f.map(({width, height, data}) => Object.assign(new T.DataTexture(data, width, height), {needsUpdate: true}))), {magFilter: T.LinearFilter, minFilter: T.LinearFilter, generateMipmaps: false, flipY: false, needsUpdate: true});
      }).catch(err => console.warn(path, err.message)).finally(() => { e.ready = true; this.loading--; });
    }
    return e;
  }
  /** A texture's entry {t, ready}, with the slot's borders (0 repeat, 1 clamp, 2 mirror). */
  texture(path, u = 0, v = 0) {
    const T = this.THREE, key = `${path}|${u}|${v}`, wrap = [T.RepeatWrapping, T.ClampToEdgeWrapping, T.MirroredRepeatWrapping];
    let e = this.textures.get(key);
    if (!e) {
      this.textures.set(key, e = {t: this.white, ready: false}); this.loading++;
      this.pixels(path).then(({width, height, data}) => {
        e.t = Object.assign(new T.DataTexture(data, width, height), {wrapS: wrap[u] ?? wrap[0], wrapT: wrap[v] ?? wrap[0], magFilter: T.LinearFilter, minFilter: T.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true});
      }).catch(err => console.warn(path, err.message)).finally(() => { e.ready = true; this.loading--; });
    }
    return e;
  }
  pixels(path) { if (!this.read.has(path)) this.read.set(path, this.load.texture(path)); return this.read.get(path); }
  /** A list of pictures as one texture of layers (a flame's 32 frames). */
  pictures(paths) {
    const T = this.THREE, e = {t: this.white, ready: false};
    this.loading++;
    Promise.all(paths.map(p => this.pixels(p))).then(all => {
      const {width, height} = all[0], data = new Uint8Array(width * height * 4 * all.length);
      all.forEach((p, i) => { if (p.width === width && p.height === height) data.set(p.data, i * width * height * 4); });
      e.t = Object.assign(new T.DataArrayTexture(data, width, height, all.length), {format: T.RGBAFormat, magFilter: T.LinearFilter, minFilter: T.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true});
    }).catch(err => console.warn(paths[0], err.message)).finally(() => { e.ready = true; this.loading--; });
    return e;
  }
  // (three.js sorts by the middle of the bounding sphere: at 0, where step() puts the mesh counts alone.)
  geometry(kind, m, d = {}, n = 2) {
    const T = this.THREE, g = Object.assign(new T.InstancedBufferGeometry(), {boundingSphere: new T.Sphere()}), set = (n, a, s, norm) => g.setAttribute(n, new T.BufferAttribute(a, s, norm));
    if (m) { set('position', m.pos, 3); set('nrm', m.nrm, 3); set('fxc', m.col, 4, true); m.uv.forEach((u, i) => set(`t${i}`, u, 2)); g.setIndex(new T.BufferAttribute(m.idx, 1)); return g; }
    const pos = [], uv = [], idx = [], col = [];  // (UVs about 0, as the game's own meshes have them)
    if (kind === 'box') { const b = new T.BoxGeometry(1, 1, 1); pos.push(...b.attributes.position.array); idx.push(...b.index.array); for (let i = 0; i < pos.length / 3; i++) uv.push(0, 0); }
    else if (kind === 'mill0' || kind === 'mill1') {  // a windmill: four squares with the whole texture each, its last corner in the middle
      for (const [sx, sy] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
        const o = pos.length / 3;
        for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) { pos.push(sx * a, sy * b, 0); const w = [0.5 - a, 0.5 - b]; uv.push(...(kind === 'mill0' && sx * sy > 0 ? w.reverse() : w)); }
        idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
    } else if (kind === 'beam') {
      [0, 0.5, 0.5, 1].forEach((v, i) => { for (const s of [-1, 1]) { pos.push(s, i, 0); uv.push(s / 2, v - 0.5); } });
      for (let i = 0; i < 6; i += 2) idx.push(i, i + 1, i + 3, i, i + 3, i + 2);
    } else if (kind === 'path') {  // (a vertex: which side, which point, its share of the width)
      const a = first(d.ColB), b = first(d.ColE), wide = [d.WdB, d.WdE].map(c => c?.keys[0][4] ?? 0);
      for (let i = 0; i < n; i++) for (const s of [-1, 1]) { const t = i / (n - 1); pos.push(s, i, wide[0] + (wide[1] - wide[0]) * t); uv.push(s / 2, t - 0.5); col.push(...a.map((x, c) => x + (b[c] - x) * t)); }
      for (let i = 0; i < n * 2 - 2; i += 2) idx.push(i, i + 1, i + 3, i, i + 3, i + 2);
    } else if (kind === 'disc') {
      const a = first(d.CEI), b = first(d.CEO), U = Math.max(2, d.PCnU ?? 2), V = Math.max(2, d.PCnV ?? 2), P = Math.max(1, d.PrtC ?? 1);
      for (let k = 0; k < P; k++) for (let j = 0; j < V; j++) for (let i = 0; i < U; i++) {
        const s = i / (U - 1), o = pos.length / 3; pos.push(s, j / (V - 1), k / P); uv.push(s - 0.5, j / (V - 1) - 0.5); col.push(...a.map((x, c) => x + (b[c] - x) * s));
        if (i && j) idx.push(o - U - 1, o - 1, o - U, o - U, o - 1, o);
      }
    } else if (kind === 'line') { pos.push(0, 0, 0, 0, 1, 0); uv.push(0, 0, 0, 0); idx.push(0, 1);
    } else { const h = kind === 'quad' ? 0.5 : 1; pos.push(-h, -h, 0, h, -h, 0, h, h, 0, -h, h, 0); uv.push(-0.5, 0.5, 0.5, 0.5, 0.5, -0.5, -0.5, -0.5); idx.push(0, 1, 2, 0, 2, 3); }
    const count = pos.length / 3;
    set('position', new Float32Array(pos), 3); set('nrm', new Float32Array(count * 3).map((_, i) => +(i % 3 === 2)), 3);
    if (col.length) set('fxc', new Float32Array(col), 4); else set('fxc', new Uint8Array(count * 4).fill(255), 4, true);
    for (let i = 0; i < 4; i++) set(`t${i}`, new Float32Array(uv), 2);
    g.setIndex(idx); return g;
  }
  /** What draws all particles of kind `p` of an effect, or null for one without a mesh. */
  batch(D, p, data) {
    const T = this.THREE, f = D.file, r = p.raw, s = r.stream, type = r.PrVT, c = r.TC1?.bEna ? r.TC1 : null, V2 = (a = 0, b = 0) => new T.Vector2(a, b), V4 = a => new T.Vector4(...a);
    const m = type === PT.LIGHT ? f.models[r.data?.MNO] : type === PT.MODEL ? f.models[r.data?.MdNo?.[0] ?? -1] : null;
    if (type === PT.LIGHT || type === PT.MODEL ? !m?.idx.length : !Object.values(PT).includes(type) || (type === PT.LINE && !s)) return null;
    const plain = type === PT.POWDER || type === PT.WINDMILL, stream = !!s && (type === PT.POWDER || type === PT.LINE), decal = type === PT.DECAL || type === PT.RING;
    const shapeOf = m ? '' : decal ? 'box' : type === PT.WINDMILL ? (r.data?.WUvT ? 'mill1' : 'mill0') : {[PT.LASER]: 'beam', [PT.QUAD]: 'quad', [PT.POLYLINE]: 'path', [PT.DISC]: 'disc', [PT.LINE]: 'line'}[type] ?? 'sprite';
    const defines = {...(stream ? {STREAM: 1} : {}), ...(p.trail && stream ? {TRAILS: 1} : {}), ...(decal ? {DECAL: 1} : {}), ...(type === PT.RING ? {RING: 1} : {})};
    const waits = [], bind = [], tex = slot => { const path = slot && f.textures[slot.TxNo ?? slot.TLst?.[0] ?? -1], u = {value: this.white}; if (path) { const e = this.texture(path, slot.TBUT, slot.TBVT); waits.push(e); bind.push([u, e]); } return u; };
    const more = plain ? [] : [r.TC2, r.TC3, r.TC4].filter(t => t?.bEna && (t.TxNo ?? -1) >= 0), warp = !plain && r.TD?.bEna && (r.TD.TxNo ?? -1) >= 0 ? r.TD : null, screen = !plain && !!c?.bUSC;
    const at = k => k?.bEna && f.textures[k.TxNo ?? -1], bump = type === PT.MODEL && at(r.TN) && more.length < 3 ? r.TN : null, shine = type === PT.MODEL && at(r.TR) ? r.TR : null;
    const sets = plain ? [0, 0, 0, 0] : [c?.UvSN ?? 0, ...more.map(t => t.UvSN ?? 0), ...(bump ? [bump.UvSN ?? 0] : []), 0, 0, 0].slice(0, 4), on = k => +(r.uv?.[k]?.CUvT === 1), flag = k => +!!warp?.[`bT${k + 1}`];
    const flip = p.flip && !screen;
    const map = screen ? this.picture : flip ? {value: this.white} : tex(c);
    if (flip) { const e = this.pictures(c.TLst.map(i => f.textures[i])); waits.push(e); bind.push([map, e]); defines.PICTURES = 1; }
    const extra = {};
    if (bump) { defines.BUMP = more.length + 1; Object.assign(extra, {bump: tex(bump), bumpPower: {value: bump.NPow?.keys[0][4] ?? 1}}); }
    if (shine) { const e = this.cube(at(shine)); defines.SHINE = 1; Object.assign(extra, {shine: {value: null}, shineRate: {value: shine.Rate?.keys[0][4] ?? 1}, shineMode: {value: shine.TCCT ?? 0}}); waits.push(e); bind.push([extra.shine, e]); }
    const U = {fxData: data, base: {value: 0}, stride: {value: texels(p)}, subs: {value: stream ? Math.max(1, s.CCnt) : 1}, kind: {value: m ? MESH : {[PT.QUAD]: QUAD, [PT.LASER]: BEAM, [PT.POLYLINE]: PATH, [PT.DISC]: DISC}[type] ?? SPRITE}, disc: {value: V2(r.data?.Ang?.keys[0][4], r.data?.PIFU)}, face: {value: r.RBDT ?? 0}, pull: {value: r.DpOf ?? 0},
      slotSet: {value: V4(sets)}, slotCh: {value: V4(sets.map(x => Math.min(x, 3)))}, warpSet: {value: V2(warp?.UvSN, Math.min(warp?.UvSN ?? 0, 3))},
      map, warp: tex(warp), useWarp: {value: !!warp}, mask1: tex(more[0]), mask2: tex(more[1]), mask3: tex(more[2]), masks: {value: more.length}, screen: {value: screen}, rooted: this.rooted, deep: this.deep, toned: this.toned,
      calc: {value: V2(c ? +(c.TCCT !== 0) : 0, c ? +(c.TCAT !== 0) : 0)}, toAlpha: {value: V4([+!!c?.bC2A, ...[0, 1, 2].map(i => +!!more[i]?.bC2A)])}, warpTo: {value: V4(sets.map(flag))}, slotOn: {value: V4(sets.map(on))}, warpOn: {value: on(warp?.UvSN ?? 0)},
      useFresnel: {value: !!p.fresnel && !plain}, soft: {value: !!r.DsSp}, softRange: {value: f.head.SPFR > 0 ? f.head.SPFR : 0.1}, blendMode: {value: blendKind(r.RMT)}, invViewProj: {value: new T.Matrix4()}, ...extra, ...this.soft};
    [0, 1, 2].forEach(i => { U[`m${i + 1}Mode`] = {value: V2(more[i]?.TCCT, more[i]?.TCAT)}; });
    if (!plain && (sets.slice(0, more.length + 1 + !!bump).some(on) || (warp && on(warp.UvSN ?? 0)))) defines.ONSCREEN = 1;
    if (stream) {
      const v3 = (...k) => ({value: new T.Vector3(...k.map(x => s[x] ?? 0))}), v4 = (...a) => ({value: V4(a.map(x => x ?? 0))}), flags = ['bCrN', 'bRUV', 'bSRL', 'bBnP', 'bSnP'].reduce((a, k, i) => a | (s[k] ? 1 << i : 0), 0), line = type === PT.LINE;
      Object.assign(U, {sA: v4(s.CCnt, s.SIPT, s.SIDT, s.SBDT), sB: v4(s.UvCU || 1, s.UvCV || 1, s.UvIv, s.UvNR), sC: v4(s.CrI, s.CrIR, s.CrIC || 1, s.CrIL), sD: v4(s.BlkN || 1, s.UvLC, s.CrLR, flags),
        around: v3('CrAX', 'CrAY', 'CrAZ'), drag: v3('CAX', 'CAY', 'CAZ'), pullDown: v3('CGX', 'CGY', 'CGZ'), turn0: v3('RIX', 'RIY', 'RIZ'), turnV: v3('RAX', 'RAY', 'RAZ'), turnR: v3('RBX', 'RBY', 'RBZ'), turnVR: v3('RVX', 'RVY', 'RVZ'),
        sSize: v4(s.SBX, s.SBY, s.SEX, s.SEY), sRand: v4(s.SRX0, s.SRX1, s.SRY0, s.SRY1), sMisc: v4(s.VMin, s.VMax, s.SC || 1e-4), sMisc2: v4(s.IRD0, s.IRD1, line ? s.LLin : s.PvtX, line ? s.LLax : s.PvtY), line: {value: line}, headCol: {value: V4(first(r.data?.ColB))}, tailCol: {value: V4(first(r.data?.ColE))}, points: {value: 0}, fxPoints: {value: this.white}});
      const frames = new DataView(Uint8Array.from(s.Frms ?? new Array(8).fill(0)).buffer); U.frames = v4(...[0, 2, 4, 6].map(i => frames.getInt16(i, true)));
      [0, 1, 2, 3].forEach(i => { U[`col${i}`] = v4(...(s.Cols ?? new Array(16).fill(255)).slice(i * 4, i * 4 + 4).map(x => x / 255)); });
      const pts = s.SIPT === 1 ? f.models[s.IJMN ?? -1]?.points ?? [] : [];
      if (pts.length) { const a = new Float32Array(pts.length * 8); pts.forEach((q, i) => a.set([q[0], q[1], q[2], 0, q[3], q[4], q[5], 0], i * 8)); U.fxPoints.value = new T.DataTexture(a, pts.length * 2, 1, T.RGBAFormat, T.FloatType); U.fxPoints.value.needsUpdate = true; U.points.value = pts.length; }
    }
    const turns = (type === PT.QUAD || m) && r.RBDT >= 3 && r.RBDT <= 9, k = blendKind(r.RMT), [src, dst] = [[T.SrcAlphaFactor, T.OneMinusSrcAlphaFactor], [T.ZeroFactor, T.SrcColorFactor], [T.OneFactor, T.OneFactor], [T.OneFactor, T.OneFactor], [T.OneFactor, T.OneMinusSrcColorFactor]][k];
    const mat = new T.RawShaderMaterial({uniforms: U, defines, glslVersion: T.GLSL3, vertexShader: VS, fragmentShader: FS, transparent: true, forceSinglePass: true, depthTest: !decal && r.DsDt !== 0, depthWrite: !decal && !!r.DsDw,
      // Culling: 1 draws the faces its normals turn to you (the Holodisplay's screens, whose text reads right only from that side), 2 the others.
      side: decal ? T.BackSide : m && !turns && r.CulT === 1 ? T.FrontSide : m && !turns && r.CulT === 2 ? T.BackSide : T.DoubleSide,
      // The picture's alpha holds marks for later passes (the glare's share, the skin blur's): an effect takes its share of them away.
      blending: T.CustomBlending, blendEquation: k === 3 ? T.ReverseSubtractEquation : T.AddEquation, blendSrc: src, blendDst: dst, blendEquationAlpha: T.AddEquation, blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneMinusSrcAlphaFactor});
    return {p, mat, line: type === PT.LINE, geometry: this.geometry(shapeOf, m, r.data, p.path?.points), subs: U.subs.value, stride: U.stride.value, screen, decal,
      // The layers (DwLy): what lies on the house first, then 4 and 10 (before glass and what copies the picture), then 2, all others' here.
      rank: (decal ? -1 : {4: -0.6, 10: -0.4}[f.head.DwLy] ?? 0), sko: f.head.SKO ?? 0, sort: k === 0,
      ready: () => { if (waits.length && waits.every(e => e.ready)) { for (const [u, e] of bind) u.value = e.t; waits.length = 0; } return !waits.length; }};
  }
  /** The effects of one scene, seen by one camera, under `light()`: {sun, room}, the roots of the sun's light and of the
   *  room's ambient light there. */
  view(scene, cam, roots, light) { return new View(this, scene, cam, roots, light); }
}

// What an effect's node plays in a state ([main, triggers, hidden so many frames after the switch]): nothing where its part is hidden.
const HIDDEN = [false, []], playing = (u, s) => u.show && !u.show[s] ? HIDDEN : u.fx.plays[s];

/** The effects of the items under `roots()`, drawn into `scene`: step() before each frame. A part that shows an effect is a
 *  node with userData.fx: {path, plays: [as placed, switched] each [main, triggers, hidden so many frames after the switch], tint, near, far: the metres from the camera
 *  over which it comes and goes, if not its file's, room: how much of the room's light it takes (what is lit, ShT), hours: {day, night}, when it shows, if not always, every: its scene starts it
 *  again every so many frames}, and userData.fxSlot which of the two it is in. userData.fxRun is the view's own: since when (ms)
 *  its own start and its triggers play, when it was switched, and what is fading out. */
class View {
  constructor(fx, scene, cam, roots, light) {
    const T = fx.THREE; Object.assign(this, {fx, scene, cam, roots, light}); this.batches = new Map(); this.nodes = []; this.foundAt = -1e9; this.seen = 0; this.draws = 0; this.particles = 0; this.sprites = 0;
    this.data = {value: null}; this.numbers = null; this.frustum = new T.Frustum(); this.pv = new T.Matrix4(); this.inv = new T.Matrix4(); this.ball = new T.Sphere(); this.eye = new T.Vector3();
  }
  /** Look for effects in the scene again with the next step (else once a second). */
  refresh() { this.foundAt = -1e9; }
  find(now, early) {
    const roots = this.roots(); let item = null, seen, last;
    this.foundAt = now; this.nodes = [];
    for (const g of roots) g?.traverse(o => { if (o.userData.fx) this.nodes.push(o); });
    for (const o of this.nodes) { o.userData.fxSeed ??= hash(this.fx.count++, 77) >>> 1; const s = now - (early ? 20000 : 0), u = o.userData; u.fxRun ??= {slot: u.fxSlot ?? 0, main: s, fire: now - 20000, at: now - 20000, old: null};  // (a trigger's, and what ends some time after the switch: as if switched long ago)
      // An item's effects are drawn in the order it has them (nth), whichever came into view or was read first.
      const d = this.fx.def(o.userData.fx.path); let top = o; while (top.parent && !roots.includes(top.parent)) top = top.parent;
      if (top !== item) { item = top; seen = new Set(); last = null; }
      if (!seen.has(d)) { seen.add(d); if (last) d.nth = Math.max(d.nth, last.nth + 1); last = d; } }
  }
  of(d) {
    let b = this.batches.get(d);
    if (!b) {
      const T = this.fx.THREE;
      this.batches.set(d, b = d.def.particles.map(p => p.no !== undefined ? this.fx.batch(d.def, p, this.data) : null));
      for (const x of b) if (x) {
        const mesh = x.mesh = new (x.line ? T.LineSegments : T.Mesh)(x.geometry, x.mat); x.list = []; x.mat.uniforms.invViewProj.value = this.inv;
        Object.assign(mesh, {frustumCulled: false, matrixAutoUpdate: false, matrixWorldAutoUpdate: false, visible: false, renderOrder: 10 + x.rank}); mesh.layers.set(this.fx.layer); mesh.userData.vfx = true; mesh.raycast = () => {};
        this.scene.add(mesh); x.built = this.fx.build(mesh);
      }
    }
    return b;
  }
  /** The frame's particles. `show`: none if false; `early`: what is found now has been there a while (a house just opened);
   *  `night`: for the effects with hours; `copy`: the picture without them can be read (Gamma). */
  step(now, {show = true, early = false, night = false, copy = false} = {}) {
    const {fx, cam, frustum, ball, eye} = this;
    if (show && now - this.foundAt > 1000) this.find(now, early);
    if (show && !(now - this.shownAt < 1000)) for (const {userData: u} of this.nodes) {  // (switched while none were drawn, the setting off or the preview open: nothing left to fade)
      const slot = u.fxSlot ?? 0, long = now - 20000; if (u.fxRun.slot !== slot) u.fxRun = {slot, main: long, fire: long, at: long, old: null};
    }
    if (show) this.shownAt = now;
    this.seen = this.draws = this.particles = this.sprites = 0;
    for (const list of this.batches.values()) for (const b of list) if (b) { b.list.length = 0; b.near = Infinity; }
    if (show) {
      cam.updateMatrixWorld(); this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); frustum.setFromProjectionMatrix(this.pv); this.inv.copy(this.pv).invert(); eye.setFromMatrixPosition(cam.matrixWorld);
      for (const o of this.nodes) {
        const u = o.userData, d = fx.def(u.fx.path), D = d.def, f = cam.matrixWorld.elements;
        if (!D || (u.fx.hours && !u.fx.hours[night ? 'night' : 'day'])) continue;
        const h = D.file.head, e = o.matrixWorld.elements, size = Math.hypot(e[0], e[1], e[2]);
        ball.center.set(h.CBPx ?? 0, h.CBPy ?? 0, h.CBPz ?? 0).applyMatrix4(o.matrixWorld); ball.radius = size * Math.max(1, Math.hypot(h.CBSx ?? 1, h.CBSy ?? 1, h.CBSz ?? 1)) * 1.5 + 0.5;
        const dist = ball.center.distanceTo(eye), deep = (eye.x - e[12]) * f[8] + (eye.y - e[13]) * f[9] + (eye.z - e[14]) * f[10];  // (how far into the view it stands)
        const range = (own, a, b, none) => own ?? (h.bOSt ? [a ?? 0, b ?? 0] : none), far = range(u.fx.far, h.FCB, h.FCE, [90, 100]), near = range(u.fx.near, h.NCB, h.NCE, [0, 0]);
        const part = (d, [a, b]) => b > a ? Math.min(1, Math.max(0, (d - a) / (b - a))) : 1, alpha = part(dist, near) * (far[1] > far[0] ? 1 - part(dist, far) : 1);  // (the game's clip ranges)
        const run = u.fxRun, slot = u.fxSlot ?? 0;
        if (run.slot !== slot) {  // switched (in view or not): what stops fades out, what starts does so now
          const [main, fire] = playing(u, slot), last = playing(u, run.slot), [was, shot] = last[2] && (now - run.at) * 0.03 > last[2] ? HIDDEN : last, same = `${shot}` === `${fire}`;
          run.old = {main: was && !main, fire: same ? [] : shot, from: [run.main, run.fire], at: now}; run.slot = slot; run.at = now;
          if (!was) run.main = now; if (!same) run.fire = now;
        }
        if (!(alpha > 0.002) || !frustum.intersectsSphere(ball)) continue;
        let up = o; while (up?.visible) up = up.parent;
        if (up) continue;  // hidden, or in something hidden
        const [main, fire, until] = playing(u, slot);
        if (until && (now - run.at) * 0.03 > until) continue;
        const sets = []; let on = false;
        const play = (m, f, since, share) => { const p = D.plays(m, f); let T = (now - since) * 0.03; if (u.fx.every && p.end < Infinity) T %= u.fx.every; if (p.length && T <= p.end) { on = true; sets.push([p, T, share]); } };
        if (main) play(true, [], run.main, 1);
        if (fire.length) play(false, fire, run.fire, 1);
        const old = run.old, left = old ? 1 - (now - old.at) * 0.03 / GONE : 0;
        if (left <= 0) run.old = null;
        else { if (old.main) play(true, [], old.from[0], left); if (old.fire.length) play(false, old.fire, old.from[1], left); }
        if (!on) continue;
        this.seen++;
        const W = mul([e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]], D.root), batches = this.of(d);
        for (const [plays, T, share] of sets) { const tint = D.tint.map((x, i) => x * (u.fx.tint?.[i] ?? 1) * (i === 3 ? share * alpha : 1)); tint.push(u.fx.room ?? 1, share); simulate(D, plays, u.fxSeed, T, W, q => { const b = batches[q.d.i]; if (b) { b.near = Math.min(b.near, deep); b.list.push([q, T, W, tint, deep]); } }); }
      }
    }
    let need = 0, at = 0;
    for (const list of this.batches.values()) for (const b of list) if (b?.list.length) need += b.list.length * b.stride;
    if (!this.numbers || need * 4 > this.numbers.length) {
      const T = fx.THREE; this.data.value?.dispose(); this.numbers = new Float32Array(WIDE * 4 * Math.max(4, Math.ceil(need * 1.5 / WIDE)));
      this.data.value = new T.DataTexture(this.numbers, WIDE, this.numbers.length / WIDE / 4, T.RGBAFormat, T.FloatType);
    }
    const light = {...this.light(), eye}, f = cam.matrixWorld.elements;
    let nth = 0;  // (effects in one place are drawn one after the other, not kind by kind: the Plasma Lamp's red core)
    for (const [, list] of [...this.batches].sort(([a], [b]) => a.nth - b.nth)) { nth++; const close = Math.min(...list.map(b => b?.list.length ? b.near : Infinity)); for (const b of list) {
      if (!b) continue;
      const n = b.list.length; b.mesh.visible = n > 0 && b.ready() && b.built() && !(b.screen && !copy) && !(b.decal && !fx.deep.value);
      if (!b.mesh.visible) continue;
      if (b.sort && n > 1) b.list.sort((p, q) => q[4] - p[4]);  // the copies far to near, each copy's own as they were made
      b.mat.uniforms.base.value = at;
      for (const [q, T, W, tint] of b.list) { write(q, T, W, tint, light, this.numbers, at * 4); at += b.stride; }
      b.geometry.instanceCount = n * b.subs; this.particles += n; this.sprites += n * b.subs; this.draws++;
      // Its place, for three.js's sorting only: as far as the effect's nearest copy (SKO: the game takes it for further away), its kinds in their order.
      const e = b.mesh.matrixWorld.elements, d = close - b.sko - nth * 1e-4 - b.p.no * 1e-6; e[12] = eye.x - f[8] * d; e[13] = eye.y - f[9] * d; e[14] = eye.z - f[10] * d;
    } }
    if (at) this.data.value.needsUpdate = true;
  }
}

/** While effects draw, the picture holds the light's square root (as the game's does): full-screen quads before and after
 *  them in the scene (they draw at 9 to 10, the friends' names after them). `effects.rooted` is on meanwhile, and `effects.picture` the picture without them. */
export class Gamma {
  constructor(THREE, renderer, scene, effects) {
    const T = THREE, quad = new T.PlaneGeometry(2, 2), keep = {blendEquationAlpha: T.AddEquation, blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneFactor};
    const make = (fs, order, o) => {
      const m = new T.Mesh(quad, new T.RawShaderMaterial({uniforms: {t: effects.picture}, glslVersion: T.GLSL3, vertexShader: 'in vec3 position; void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: fs, transparent: true, depthTest: false, depthWrite: false, ...o}));
      Object.assign(m, {frustumCulled: false, renderOrder: order, visible: false}); m.layers.set(effects.layer); m.userData.vfx = true; m.raycast = () => {}; scene.add(m); return m;
    };
    const out = 'precision highp float; precision highp sampler2D; out vec4 c;', none = out + 'void main() { c = vec4(0.0); }';
    this.quads = [make(out + 'uniform sampler2D t; void main() { c = texelFetch(t, ivec2(gl_FragCoord.xy), 0); c.rgb = sqrt(max(c.rgb, 0.0)); }', 8.9, {blending: T.NoBlending}),
      make(none, 10.1, {blending: T.CustomBlending, blendEquation: T.MaxEquation, blendSrc: T.OneFactor, blendDst: T.OneFactor, ...keep}),  // (nothing below 0: what subtracts)
      make(none, 10.2, {blending: T.CustomBlending, blendSrc: T.ZeroFactor, blendDst: T.DstColorFactor, ...keep})];
    this.effects = effects; this.copy = new T.WebGLRenderTarget(1, 1, {type: T.HalfFloatType, depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType)}); this.copy.texture.generateMipmaps = false;
    this.quads[0].onBeforeRender = () => {  // the picture so far, its samples averaged, and its depth, into the copy
      const rt = renderer.getRenderTarget(), p = renderer.properties.get(rt), from = p.__webglMultisampledFramebuffer ?? p.__webglFramebuffer, gl = renderer.getContext();
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, renderer.properties.get(this.copy).__webglFramebuffer);
      gl.blitFramebuffer(0, 0, rt.width, rt.height, 0, 0, rt.width, rt.height, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST); gl.bindFramebuffer(gl.FRAMEBUFFER, from);
    };
    this.renderer = renderer;
  }
  /** Before (the target the scene is drawn into) and after (null) the composer draws. */
  set(target) {
    if (target && (this.copy.width !== target.width || this.copy.height !== target.height || !this.renderer.properties.get(this.copy).__webglFramebuffer)) { this.copy.setSize(target.width, target.height); this.renderer.initRenderTarget(this.copy); }
    this.effects.picture.value = this.copy.texture; this.effects.rooted.value = !!target;
    for (const q of this.quads) q.visible = !!target;
  }
}
