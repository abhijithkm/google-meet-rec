// Draws the toolbar icons (idle and recording, 16/32/48/128 px) as PNGs with no dependencies.
// Run from the project folder: node tools/make-icons.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1"), "..", "icons");
const SIZES = [16, 32, 48, 128];
const THEMES = {
  idle: { bg: [32, 33, 36], ring: [255, 255, 255], dot: [234, 67, 53] },
  rec: { bg: [217, 48, 37], ring: [255, 255, 255], dot: [255, 255, 255] }
};

function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))
  ]);
}

// Coverage of a shape over one pixel, by 4x4 supersampling.
function coverage(px, py, inside) {
  let n = 0;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (inside(px + (i + 0.5) / 4, py + (j + 0.5) / 4)) n++;
  return n / 16;
}

function draw(size, theme) {
  const s = size, c = s / 2, buf = Buffer.alloc(s * s * 4);
  const r = s * 0.22; // corner radius of the background square
  const inRoundRect = (x, y) => {
    const dx = Math.max(r - x, 0, x - (s - r)), dy = Math.max(r - y, 0, y - (s - r));
    return dx * dx + dy * dy <= r * r;
  };
  const small = s <= 16;
  const dotR = s * (small ? 0.24 : 0.17);
  const ringOut = s * 0.36, ringIn = s * 0.29;
  const dist = (x, y) => Math.hypot(x - c, y - c);
  const layers = [
    [theme.bg, inRoundRect],
    ...(small ? [] : [[theme.ring, (x, y) => { const d = dist(x, y); return d <= ringOut && d >= ringIn; }]]),
    [theme.dot, (x, y) => dist(x, y) <= dotR]
  ];
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    let R = 0, G = 0, B = 0, A = 0;
    for (const [col, inside] of layers) {
      const a = coverage(x, y, inside);
      if (!a) continue;
      const outA = a + A * (1 - a);
      R = (col[0] * a + R * A * (1 - a)) / outA;
      G = (col[1] * a + G * A * (1 - a)) / outA;
      B = (col[2] * a + B * A * (1 - a)) / outA;
      A = outA;
    }
    const o = (y * s + x) * 4;
    buf[o] = Math.round(R); buf[o + 1] = Math.round(G); buf[o + 2] = Math.round(B); buf[o + 3] = Math.round(A * 255);
  }
  return encodePng(s, s, buf);
}

fs.mkdirSync(OUT, { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) {
  for (const size of SIZES) {
    const file = path.join(OUT, `${name}-${size}.png`);
    fs.writeFileSync(file, draw(size, theme));
    console.log("wrote", path.relative(process.cwd(), file));
  }
}
