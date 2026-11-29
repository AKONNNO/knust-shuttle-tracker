// Server-side app icon renderer.
//
// Produces the KNUST Shuttle branded icon as a real PNG at any size using only
// Node built-ins (zlib) — no native image libs needed. The geometry mirrors
// public/icons/icon.svg. The design uses unit-space coordinates (0..1) and is
// kept inside the 80% maskable safe zone so launchers can crop it freely.
import { deflateSync } from "node:zlib";

type RGB = readonly [number, number, number];

const BG: RGB = [14, 124, 65]; // #0E7C41
const GROUND: RGB = [10, 91, 48]; // #0A5B30
const BODY: RGB = [246, 239, 221]; // #F6EFDD
const STRIPE: RGB = [245, 166, 35]; // #F5A623
const WINDOW: RGB = [15, 45, 28]; // #0F2D1C

// ----- shape helpers (unit space) -----

function inRoundedRect(u: number, v: number, x0: number, y0: number, x1: number, y1: number, r: number): boolean {
  if (u < x0 || u > x1 || v < y0 || v > y1) return false;
  if (u >= x0 + r && u <= x1 - r) return true;
  if (v >= y0 + r && v <= y1 - r) return true;
  const cx = u < x0 + r ? x0 + r : x1 - r;
  const cy = v < y0 + r ? y0 + r : y1 - r;
  const dx = u - cx;
  const dy = v - cy;
  return dx * dx + dy * dy <= r * r;
}

function inCircle(u: number, v: number, cx: number, cy: number, r: number): boolean {
  const dx = u - cx;
  const dy = v - cy;
  return dx * dx + dy * dy <= r * r;
}

function inEllipse(u: number, v: number, cx: number, cy: number, rx: number, ry: number): boolean {
  const dx = (u - cx) / rx;
  const dy = (v - cy) / ry;
  return dx * dx + dy * dy <= 1;
}

// ----- icon painting -----

function sample(u: number, v: number): RGB {
  let c: RGB = BG;

  // subtle ground shadow
  if (inEllipse(u, v, 0.5, 0.87, 0.44, 0.095)) c = GROUND;

  const inBody = inRoundedRect(u, v, 0.2, 0.335, 0.8, 0.64, 0.045);

  if (inBody) c = BODY;
  if (inBody && v >= 0.51 && v <= 0.555) c = STRIPE;

  // windows (windshield + two side windows)
  if (inRoundedRect(u, v, 0.235, 0.375, 0.395, 0.47, 0.02)) c = WINDOW;
  if (inRoundedRect(u, v, 0.415, 0.375, 0.53, 0.47, 0.02)) c = WINDOW;
  if (inRoundedRect(u, v, 0.55, 0.375, 0.665, 0.47, 0.02)) c = WINDOW;

  // wheels (drawn over the body's bottom edge) + amber hubs
  if (inCircle(u, v, 0.36, 0.715, 0.075)) c = WINDOW;
  if (inCircle(u, v, 0.64, 0.715, 0.075)) c = WINDOW;
  if (inCircle(u, v, 0.36, 0.715, 0.032)) c = STRIPE;
  if (inCircle(u, v, 0.64, 0.715, 0.032)) c = STRIPE;

  return c;
}

const SS = 3; // supersampling factor for smooth edges

function colorAt(px: number, py: number, size: number): RGB {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < SS; i++) {
    for (let j = 0; j < SS; j++) {
      const u = (px + (i + 0.5) / SS) / size;
      const v = (py + (j + 0.5) / SS) / size;
      const c = sample(u, v);
      r += c[0];
      g += c[1];
      b += c[2];
    }
  }
  const n = SS * SS;
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

// ----- PNG encoding (8-bit RGB, no alpha) -----

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, Buffer.from(data)])), 0);
  return Buffer.concat([len, typeBuf, Buffer.from(data), crc]);
}

export function renderIconPng(size: number): Buffer {
  const stride = 1 + size * 3; // filter byte + RGB per row
  const raw = Buffer.alloc(size * stride);
  for (let y = 0; y < size; y++) {
    let off = y * stride;
    raw[off++] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const [r, g, b] = colorAt(x, y, size);
      raw[off++] = r;
      raw[off++] = g;
      raw[off++] = b;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); // width
  ihdr.writeUInt32BE(size, 4); // height
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([PNG_SIG, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}
