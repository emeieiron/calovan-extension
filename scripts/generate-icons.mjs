import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const OUT_DIR = path.resolve(process.cwd(), "public/icons");
fs.mkdirSync(OUT_DIR, { recursive: true });

// Minimal pure-Node PNG encoder so icon generation requires zero native binaries.
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// Signed distance from point (px, py) to rounded-cap line segment (ax, ay) -> (bx, by)
function distToSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom)) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

// Official Calovan mark geometry in 48×48 viewBox (matches flare-site/public/favicon.svg)
const CALOVAN_BARS_48 = [
  [10, 35, 18, 20],
  [19, 35, 27, 16],
  [28, 35, 36, 12],
];

/**
 * Renders the official Calovan logo (three ascending diagonal rounded-cap #C4F564 bars
 * on a rounded #000000 tile) using 4×4 supersampled SDF anti-aliasing for crispness at 16–128px.
 */
function renderCalovanIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // 4×4 supersampling per pixel
  const scale = size / 48;
  // Slightly slim stroke at 16px so clean black separation remains between all 3 ascending bars
  const strokeHalfWidth = (size <= 20 ? 1.75 : 2.15) * scale;
  const pad = size <= 20 ? 0.25 : size * 0.025;
  const halfBox = size / 2 - pad;
  const cornerR = halfBox * 0.5; // rx=12 on 48×48
  const borderWidth = size <= 20 ? 0 : Math.max(0.75, size * 0.022);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;

          // Rounded-square tile SDF
          const qx = Math.abs(px - size / 2) - (halfBox - cornerR);
          const qy = Math.abs(py - size / 2) - (halfBox - cornerR);
          const tileDist =
            Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerR;

          if (tileDist > 0) continue;

          // Base black tile with subtle graphite hairline border for visibility on dark toolbars
          let r = 0;
          let g = 0;
          let b = 0;
          if (tileDist > -borderWidth) {
            r = 42;
            g = 48;
            b = 38;
          }

          // Three official ascending diagonal Calovan bars (#C4F564)
          for (let i = 0; i < CALOVAN_BARS_48.length; i++) {
            const [ax, ay, bx, by] = CALOVAN_BARS_48[i];
            const d = distToSegment(px, py, ax * scale, ay * scale, bx * scale, by * scale);
            if (d <= strokeHalfWidth) {
              r = 196;
              g = 245;
              b = 100;
              break;
            }
          }

          accR += r;
          accG += g;
          accB += b;
          accA += 255;
        }
      }

      const samples = ss * ss;
      const idx = (y * size + x) * 4;
      const outA = Math.round(accA / samples);
      if (outA > 0) {
        const covered = accA / 255;
        rgba[idx] = Math.round(accR / covered);
        rgba[idx + 1] = Math.round(accG / covered);
        rgba[idx + 2] = Math.round(accB / covered);
        rgba[idx + 3] = outA;
      }
    }
  }

  return encodePng(size, size, rgba);
}

for (const size of [16, 32, 48, 128]) {
  const png = renderCalovanIcon(size);
  const outPath = path.join(OUT_DIR, `icon-${size}.png`);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${path.relative(process.cwd(), outPath)} (${size}x${size})`);
}
