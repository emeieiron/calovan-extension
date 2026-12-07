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

function renderCalovanIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const cornerR = size * 0.26;
  const pad = Math.max(0.5, size * 0.04);

  const setPx = (x, y, r, g, b, a) => {
    const idx = (y * size + x) * 4;
    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = a;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Signed distance to rounded square background
      const qx = Math.abs(x - cx) - (size / 2 - pad - cornerR);
      const qy = Math.abs(y - cy) - (size / 2 - pad - cornerR);
      const dist =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerR;

      if (dist > 0.75) {
        setPx(x, y, 0, 0, 0, 0);
        continue;
      }

      const edgeAlpha = dist > -0.75 ? Math.round(((0.75 - dist) / 1.5) * 255) : 255;

      // Subtle border ring
      const isBorder = dist > -(Math.max(1, size * 0.055));
      let r = isBorder ? 38 : 10;
      let g = isBorder ? 42 : 11;
      let b = isBorder ? 36 : 10;

      // Normalized coordinates [-1, 1]
      const nx = (x - cx) / (size * 0.36);
      const ny = (y - cy) / (size * 0.36);

      // Stylized Calovan "C" ring + live lime signal dot (#C4F564)
      const rad = Math.hypot(nx, ny);
      const angle = Math.atan2(ny, nx);
      const inRing = rad >= 0.48 && rad <= 0.88 && Math.abs(angle) > 0.56;
      const dotDist = Math.hypot(nx - 0.52, ny);
      const inDot = dotDist <= 0.24;

      if (inRing) {
        r = 196;
        g = 245;
        b = 100;
      } else if (inDot) {
        r = 100;
        g = 217;
        b = 231;
      }

      setPx(x, y, r, g, b, edgeAlpha);
    }
  }

  return encodePng(size, size, rgba);
}

for (const size of [16, 48, 128]) {
  const png = renderCalovanIcon(size);
  const outPath = path.join(OUT_DIR, `icon-${size}.png`);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${path.relative(process.cwd(), outPath)} (${size}x${size})`);
}
