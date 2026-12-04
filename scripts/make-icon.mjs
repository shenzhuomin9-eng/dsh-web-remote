import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makeIcon(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const cx = size / 2, cy = size / 2, r = size * 0.5;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - cx, dy = y - cy;
      const inside = Math.sqrt(dx * dx + dy * dy) <= r * 0.98;
      // 蓝色底 + 白色 "D" 形状（右半圆 + 左竖条）
      let R = 59, G = 130, B = 246;
      if (inside) {
        const inBar = x > size * 0.28 && x < size * 0.38 && y > size * 0.28 && y < size * 0.72;
        const dRight = Math.sqrt((x - size * 0.55) ** 2 + (y - cy) ** 2);
        const inD = dRight < size * 0.22 && x > size * 0.36;
        if (inBar || inD) { R = 255; G = 255; B = 255; }
      } else { R = 21; G = 21; B = 23; }
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = R; raw[o + 1] = G; raw[o + 2] = B;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const dir = "D:/dsh-home/dsh-web-remote";
fs.writeFileSync(path.join(dir, "icon-192.png"), makeIcon(192));
fs.writeFileSync(path.join(dir, "icon-512.png"), makeIcon(512));
console.log("ICONS_WRITTEN", fs.statSync(path.join(dir, "icon-192.png")).size, fs.statSync(path.join(dir, "icon-512.png")).size);
