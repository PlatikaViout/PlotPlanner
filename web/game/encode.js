// Image encoding for the builder in the browser (the `encodeImage` of build.js): PNG for images with alpha, JPEG
// (quality 85) for the rest.
//
// PNGs are written here rather than by a canvas: a canvas keeps colours premultiplied by alpha, which turns the
// colour under transparent pixels black, and texture filtering then shows dark fringes around cut-out leaves.

import {through} from './sqpack.js';

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
const zlib = bytes => through(new CompressionStream('deflate'), bytes);

/** RGBA -> PNG bytes, each row with the "Sub" filter (left-neighbour differences: smaller files). */
export async function png({width, height, data}) {
  const row = width * 4, raw = new Uint8Array((row + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (row + 1), s = y * row;
    raw[o] = 1;
    for (let i = 0; i < row; i++) raw[o + 1 + i] = data[s + i] - (i >= 4 ? data[s + i - 4] : 0);
  }
  const ihdr = new Uint8Array(13), v = new DataView(ihdr.buffer);
  v.setUint32(0, width); v.setUint32(4, height); ihdr[8] = 8; ihdr[9] = 6;  // 8 bits, RGBA
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', await zlib(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** RGBA -> JPEG bytes (alpha dropped, as PIL's convert("RGB")). The canvas stays in memory: one on the graphics card has
 *  to be read back first. */
export async function jpeg({width, height, data}) {
  const px = new Uint8ClampedArray(data);
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  const c = new OffscreenCanvas(width, height);
  c.getContext('2d', {willReadFrequently: true}).putImageData(new ImageData(px, width, height), 0, 0);
  return new Uint8Array(await (await c.convertToBlob({type: 'image/jpeg', quality: 0.85})).arrayBuffer());
}

export async function encodeImage(img, kind) {
  return kind === 'png' ? {bytes: await png(img), mime: 'image/png'} : {bytes: await jpeg(img), mime: 'image/jpeg'};
}
