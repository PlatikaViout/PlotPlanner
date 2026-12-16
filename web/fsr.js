// AMD FidelityFX Super Resolution 1 (FSR 1), the game's "AMD FSR": the house is drawn smaller than the screen, then
// EASU enlarges the finished picture along its edges and RCAS sharpens the result. A port to WebGL2 of FsrEasuF and
// FsrRcasF, the 32-bit versions in ffx_fsr1.h (v1.20210629):
// https://github.com/GPUOpen-Effects/FidelityFX-FSR/blob/master/ffx-fsr/ffx_fsr1.h
//
// Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
// Copyright (c) 2014 Michal Drobot (for concepts used in "FLOAT APPROXIMATIONS": the APrx functions below, from
// ffx_a.h beside it)
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
import * as THREE from 'three';
import {FullScreenQuad} from 'three/addons/postprocessing/Pass.js';

// src: the small picture, anti-aliased and tone-mapped, its sRGB values as they are (the game's are square roots: nearly
// the same curve). inSize and outSize: the small and the full size in pixels.
// Not as AMD's: textureGather, which WebGL2 doesn't have, is 12 texelFetch; a tap past the edge takes the edge's pixel;
// and the values are held in 0 to 1 here (AMD asks the caller for that; light shafts can go over).
const EASU = `
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D src;
uniform vec2 inSize, outSize;
out vec4 outColor;

// ffx_a.h: 1 / a and 1 / sqrt( a ), roughly, by arithmetic on the number's bits. Unlike 1.0 / a they stay finite at 0,
// which EASU counts on: flat areas come out as 0 × (a large number) = 0.
float APrxLoRcp( float a ) { return uintBitsToFloat( 0x7ef07ebbu - floatBitsToUint( a ) ); }
float APrxLoRsq( float a ) { return uintBitsToFloat( 0x5f347d74u - ( floatBitsToUint( a ) >> 1u ) ); }

// One tap: its colour by the weight of a Lanczos-2-like kernel, turned along the edge (dir) and stretched (len).
void tap( inout vec3 aC, inout float aW, vec2 off, vec2 dir, vec2 len, float lob, float clp, vec3 c ) {
	vec2 v = vec2( off.x * dir.x + off.y * dir.y, off.x * ( - dir.y ) + off.y * dir.x ) * len;
	float d2 = min( v.x * v.x + v.y * v.y, clp );  // no farther than the window's end
	float wB = 2.0 / 5.0 * d2 - 1.0, wA = lob * d2 - 1.0;
	wB *= wB; wA *= wA;
	float w = ( 25.0 / 16.0 * wB - ( 25.0 / 16.0 - 1.0 ) ) * wA;
	aC += c * w; aW += w;
}

// Direction and strength of the edge at c, from its neighbours (a above, b left, d right, e below), by the weight w.
void edge( inout vec2 dir, inout float len, float w, float lA, float lB, float lC, float lD, float lE ) {
	float dirX = lD - lB, dirY = lE - lA;
	dir += vec2( dirX, dirY ) * w;
	float lenX = clamp( abs( dirX ) * APrxLoRcp( max( abs( lD - lC ), abs( lC - lB ) ) ), 0.0, 1.0 );
	float lenY = clamp( abs( dirY ) * APrxLoRcp( max( abs( lE - lC ), abs( lC - lA ) ) ), 0.0, 1.0 );
	len += lenX * lenX * w; len += lenY * lenY * w;
}

float luma2( vec3 c ) { return c.b * 0.5 + ( c.r * 0.5 + c.g ); }  // brightness × 2

void main() {
	// FsrEasuCon: con0.xy = inSize / outSize, con0.zw = 0.5 × that - 0.5.
	vec2 scale = inSize / outSize;
	vec2 pp = floor( gl_FragCoord.xy ) * scale + ( 0.5 * scale - 0.5 ), fp = floor( pp );
	pp -= fp;
	// The 12 taps round the output pixel, which lies between f, g, j and k:
	//    b c
	//  e f g h
	//  i j k l
	//    n o
	ivec2 last = ivec2( inSize ) - 1;
	ivec4 x = clamp( int( fp.x ) + ivec4( - 1, 0, 1, 2 ), 0, last.x ), y = clamp( int( fp.y ) + ivec4( - 1, 0, 1, 2 ), 0, last.y );
	#define TAP( i, j ) clamp( texelFetch( src, ivec2( x[ i ], y[ j ] ), 0 ).rgb, 0.0, 1.0 )
	vec3 b = TAP( 1, 0 ), c = TAP( 2, 0 );
	vec3 e = TAP( 0, 1 ), f = TAP( 1, 1 ), g = TAP( 2, 1 ), h = TAP( 3, 1 );
	vec3 i = TAP( 0, 2 ), j = TAP( 1, 2 ), k = TAP( 2, 2 ), l = TAP( 3, 2 );
	vec3 n = TAP( 1, 3 ), o = TAP( 2, 3 );
	float bL = luma2( b ), cL = luma2( c ), eL = luma2( e ), fL = luma2( f ), gL = luma2( g ), hL = luma2( h );
	float iL = luma2( i ), jL = luma2( j ), kL = luma2( k ), lL = luma2( l ), nL = luma2( n ), oL = luma2( o );

	// The edge at f, g, j and k, mixed as bilinear filtering would.
	vec2 dir = vec2( 0.0 ); float len = 0.0;
	edge( dir, len, ( 1.0 - pp.x ) * ( 1.0 - pp.y ), bL, eL, fL, gL, jL );
	edge( dir, len, pp.x * ( 1.0 - pp.y ), cL, fL, gL, hL, kL );
	edge( dir, len, ( 1.0 - pp.x ) * pp.y, fL, iL, jL, kL, nL );
	edge( dir, len, pp.x * pp.y, gL, jL, kL, lL, oL );

	vec2 dir2 = dir * dir;
	float dirR = dir2.x + dir2.y;
	bool zro = dirR < 1.0 / 32768.0;
	dirR = zro ? 1.0 : APrxLoRsq( dirR );
	dir.x = zro ? 1.0 : dir.x;
	dir *= dirR;
	len *= 0.5; len *= len;  // 0 to 2 made 0 to 1, squared
	// The kernel: 1 (upright or level) to √2 (diagonal) along x, up to 2 × longer along the edge; its negative lobe shrinks on edges.
	float stretch = ( dir.x * dir.x + dir.y * dir.y ) * APrxLoRcp( max( abs( dir.x ), abs( dir.y ) ) );
	vec2 len2 = vec2( 1.0 + ( stretch - 1.0 ) * len, 1.0 - 0.5 * len );
	float lob = 0.5 + ( ( 1.0 / 4.0 - 0.04 ) - 0.5 ) * len;
	float clp = APrxLoRcp( lob );

	vec3 aC = vec3( 0.0 ); float aW = 0.0;
	tap( aC, aW, vec2( 0.0, - 1.0 ) - pp, dir, len2, lob, clp, b );
	tap( aC, aW, vec2( 1.0, - 1.0 ) - pp, dir, len2, lob, clp, c );
	tap( aC, aW, vec2( - 1.0, 1.0 ) - pp, dir, len2, lob, clp, i );
	tap( aC, aW, vec2( 0.0, 1.0 ) - pp, dir, len2, lob, clp, j );
	tap( aC, aW, vec2( 0.0, 0.0 ) - pp, dir, len2, lob, clp, f );
	tap( aC, aW, vec2( - 1.0, 0.0 ) - pp, dir, len2, lob, clp, e );
	tap( aC, aW, vec2( 1.0, 1.0 ) - pp, dir, len2, lob, clp, k );
	tap( aC, aW, vec2( 2.0, 1.0 ) - pp, dir, len2, lob, clp, l );
	tap( aC, aW, vec2( 2.0, 0.0 ) - pp, dir, len2, lob, clp, h );
	tap( aC, aW, vec2( 1.0, 0.0 ) - pp, dir, len2, lob, clp, g );
	tap( aC, aW, vec2( 1.0, 2.0 ) - pp, dir, len2, lob, clp, o );
	tap( aC, aW, vec2( 0.0, 2.0 ) - pp, dir, len2, lob, clp, n );

	// No ringing: never outside the four nearest pixels' range.
	outColor = vec4( min( max( max( f, g ), max( j, k ) ), max( min( min( f, g ), min( j, k ) ), aC * ( 1.0 / aW ) ) ), 1.0 );
}
`;
// src: EASU's picture. sharpness: 2^-stops, 1 the sharpest.
// With STRETCH, src is the small picture itself, and each tap stretches it (bilinear filtering): one pass instead of two,
// for the plain view (see Fsr.draw).
// Not as AMD's: a neighbour past the edge is the edge's pixel (AMD reads black, which turns the sharpening off in the
// outermost row); and the two limits that would divide 0 by 0 (a channel 0, or 1, in all four neighbours: black, white,
// any pure colour) are left out on purpose, where AMD counts on HLSL's max() passing over NaN.
const RCAS = `
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D src;
uniform vec2 outSize;
uniform float sharpness;
out vec4 outColor;

float APrxMedRcp( float a ) { float b = uintBitsToFloat( 0x7ef19fffu - floatBitsToUint( a ) ); return b * ( - b * a + 2.0 ); }  // ffx_a.h
float max3( vec3 v ) { return max( v.r, max( v.g, v.b ) ); }

void main() {
	#ifdef STRETCH
		#define TAP( x, y ) textureLod( src, ( gl_FragCoord.xy + vec2( x, y ) ) / outSize, 0.0 ).rgb
	#else
		#define TAP( x, y ) texelFetch( src, clamp( ivec2( gl_FragCoord.xy ) + ivec2( x, y ), ivec2( 0 ), textureSize( src, 0 ) - 1 ), 0 ).rgb
	#endif
	//    b
	//  d e f
	//    h
	vec3 b = TAP( 0, - 1 ), d = TAP( - 1, 0 ), e = TAP( 0, 0 ), f = TAP( 1, 0 ), h = TAP( 0, 1 );

	// How much may be taken from the neighbours before a channel would leave 0 to 1 (as a negative weight, the lobe).
	vec3 mn4 = min( min( b, min( d, f ) ), h ), mx4 = max( max( b, max( d, f ) ), h );
	vec3 hitMin = mix( vec3( - 1.0 ), - min( mn4, e ) * ( 1.0 / ( 4.0 * mx4 ) ), greaterThan( mx4, vec3( 0.0 ) ) );
	vec3 hitMax = mix( vec3( - 1.0 ), ( 1.0 - max( mx4, e ) ) * ( 1.0 / ( 4.0 * mn4 - 4.0 ) ), lessThan( mn4, vec3( 1.0 ) ) );
	float lobe = max( - ( 0.25 - 1.0 / 16.0 ), min( max3( max( hitMin, hitMax ) ), 0.0 ) ) * sharpness;
	outColor = vec4( ( lobe * b + lobe * d + lobe * h + lobe * f + e ) * APrxMedRcp( 4.0 * lobe + 1.0 ), 1.0 );
}
`;
const VERT = 'in vec3 position; void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }';
const quad = (fragmentShader, uniforms, defines = {}) => new FullScreenQuad(new THREE.RawShaderMaterial({glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false, blending: THREE.NoBlending}));
const target = more => new THREE.WebGLRenderTarget(1, 1, {type: THREE.HalfFloatType, depthBuffer: false, ...more});

export class Fsr {
  constructor() {
    const outSize = this.outSize = {value: new THREE.Vector2()}, inSize = {value: new THREE.Vector2()};
    this.low = target(); this.up = target();  // the composer's picture, small; EASU's, full size
    // The plain view's picture, small: drawn without the composer. three.js tone maps and encodes into this target as onto
    // the screen (isXRRenderTarget), with the same shaders.
    this.flat = target({type: THREE.UnsignedByteType, depthBuffer: true, samples: 4, colorSpace: THREE.SRGBColorSpace, internalFormat: 'RGBA8', resolveDepthBuffer: false}); this.flat.isXRRenderTarget = true;
    this.easu = quad(EASU, {src: {value: this.low.texture}, inSize, outSize});
    this.rcas = quad(RCAS, {src: {value: this.up.texture}, outSize, sharpness: {value: 1}});
    this.one = quad(RCAS, {src: {value: this.flat.texture}, outSize, sharpness: {value: 1}}, {STRETCH: ''});
  }
  /** The size the house is drawn at, in pixels, and its share of the full size (per side).
   *  The sharpness goes with the share, so that the fine contrast stays that of the full-size picture and a step up or
   *  down hardly shows (measured at 1440p, on average: within 4 % down to 65 %, within 13 % down to 50 %; single views
   *  differ more). The game has 0.25 stops at every size. Here that came out 40 % too hard at 85 %: our full-size picture
   *  is softer than the game's, which reads its textures a mip level sharper at any size. */
  setSize(w, h, scale) {
    this.low.setSize(w, h); this.flat.setSize(w, h); this.easu.material.uniforms.inSize.value.set(w, h);
    this.rcas.material.uniforms.sharpness.value = 2 ** -(0.25 + 3.25 * (scale - 0.5));
    this.one.material.uniforms.sharpness.value = 2 ** -(2 * (scale - 0.5));
    if (scale === 1) this.up.dispose();  // not needed now, and large (66 MB at 4K); three.js makes it again when it's drawn into
  }
  /** from (low or flat), enlarged and sharpened onto the screen. The plain view (flat) does both in one pass: that is
   *  what a weak graphics chip draws, with SSAO and lighting off, and there the two full-size passes made a frame at 70 %
   *  18 % longer, the one pass 6 % (a Radeon with 2 units, 1080p). */
  draw(renderer, from) {
    const {x, y} = renderer.getDrawingBufferSize(this.outSize.value);
    if (from === this.flat) { renderer.setRenderTarget(null); this.one.render(renderer); return; }
    if (this.up.width !== x || this.up.height !== y) this.up.setSize(x, y);
    renderer.setRenderTarget(this.up); this.easu.render(renderer);
    renderer.setRenderTarget(null); this.rcas.render(renderer);
  }
}
