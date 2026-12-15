// Draws the 1024x1024 source icon and writes it as a PNG, with no external library.
//
// Why draw it by hand: the repo avoids adding dependencies, and `tauri icon` only needs ONE square
// PNG to generate the whole .icns/.ico set.
//
// The shape is a spiral ram's horn: Odysseus called himself "Outis" and clung to the underside of
// a ram to escape the Cyclops' cave. Four consecutive half circles of growing radius, matching the
// drawing in ui/index.html (the .brand-mark path); change one and change the other. Only strokes
// and solid areas, no fine detail, because the icon also gets scaled down to 16px.
//
// Run:  node desktop/make-icon.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const N = 1024;
// Background shades gently from top to bottom; the stroke shades from light matcha to the dark theme's matcha (--accent #a3c96e).
const BG_TOP = [34, 37, 45];
const BG_BOTTOM = [15, 17, 21];
const STROKE_TOP = [0xc4, 0xe3, 0x96];
const STROKE_BOTTOM = [0x8f, 0xb8, 0x5a];

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

/** Signed distance to the rounded square. */
function roundedSquare(x, y, cx, cy, half, r) {
  const dx = Math.abs(x - cx) - (half - r);
  const dy = Math.abs(y - cy) - (half - r);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
}

// The horn's half circles, using the coordinates of the .brand-mark path (viewBox "14 16.5 36 36").
// upper = the half above the centre (smaller y), matching sweep-flag 1 of the SVG path.
const ARCS = [
  { cx: 36, cy: 32, r: 2, upper: true },
  { cx: 33, cy: 32, r: 5, upper: false },
  { cx: 37, cy: 32, r: 9, upper: true },
  { cx: 32, cy: 32, r: 14, upper: false },
];
const HALF_STROKE = 4.5 / 2;
// The shape is 36 units wide (stroke included), takes 60% of the icon's side, and its centre (32, 34.5) sits in the middle of the image.
const SCALE = (N * 0.6) / 36;

/** Distance (in viewBox units) to the horn's centre line. The ends are rounded automatically because
 *  outside a half circle we take the distance to the nearest end point. */
function hornDistance(u, v) {
  let d = Infinity;
  for (const c of ARCS) {
    const dy = v - c.cy;
    const inHalf = c.upper ? dy <= 0 : dy >= 0;
    const dc = inHalf
      ? Math.abs(Math.hypot(u - c.cx, dy) - c.r)
      : Math.min(Math.hypot(u - c.cx + c.r, dy), Math.hypot(u - c.cx - c.r, dy));
    d = Math.min(d, dc);
  }
  return d;
}

// Anti-alias by taking the signed distance and softening it over 1.5 pixels.
const soften = (d) => Math.min(1, Math.max(0, 0.5 - d / 1.5));

const pixels = Buffer.alloc(N * N * 4);
for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 4;
    // Background: macOS-style rounded square.
    const a = soften(roundedSquare(x, y, N / 2, N / 2, N * 0.46, N * 0.22));
    const t = y / N;
    let [r, g, b] = mix(BG_TOP, BG_BOTTOM, t);
    const u = 32 + (x - N / 2) / SCALE;
    const v = 34.5 + (y - N / 2) / SCALE;
    const stroke = soften((hornDistance(u, v) - HALF_STROKE) * SCALE);
    if (stroke > 0) [r, g, b] = mix([r, g, b], mix(STROKE_TOP, STROKE_BOTTOM, Math.min(1, Math.max(0, (t - 0.2) / 0.6))), stroke);
    pixels[i] = r;
    pixels[i + 1] = g;
    pixels[i + 2] = b;
    pixels[i + 3] = Math.round(a * 255);
  }
}

// --- PNG packing ----------------------------------------------------------
// Each row must be preceded by a filter byte; filter 0 (None) keeps it simple, and the image is
// small so there is no need to optimise further.
const raw = Buffer.alloc(N * (N * 4 + 1));
for (let y = 0; y < N; y++) {
  raw[y * (N * 4 + 1)] = 0;
  pixels.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, c]);
};

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0);
ihdr.writeUInt32BE(N, 4);
ihdr[8] = 8; // 8 bits per channel
ihdr[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = join(dirname(fileURLToPath(import.meta.url)), 'icon-source.png');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, png);
console.log(`${out} — ${N}×${N}, ${(png.length / 1024).toFixed(1)} KB`);
