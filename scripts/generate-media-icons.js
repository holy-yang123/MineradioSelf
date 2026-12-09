'use strict';

// 生成任务栏缩略图工具栏用的 16x16 媒体控制图标（白色，透明底）。
// 纯 Node 实现 PNG 编码，避免引入图形依赖。产物提交到 desktop/assets/media/。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 16;

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  for (let y = 0; y < SIZE; y++) {
    raw[y * (SIZE * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// 点在三角形内（半平面判定），矩形直接比较；2x2 超采样得到 1bit 抗锯齿
function pointInTriangle(px, py, a, b, c) {
  const sign = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
  const d1 = sign([px, py], a, b);
  const d2 = sign([px, py], b, c);
  const d3 = sign([px, py], c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function inRect(px, py, x1, y1, x2, y2) {
  return px >= x1 && px <= x2 && py >= y1 && py <= y2;
}

// 每个图形由三角形（x1,y1,x2,y2,x3,y3）与矩形（x1,y1,x2,y2）组成
const SHAPES = {
  play: [[5, 2.5, 13.5, 8, 5, 13.5]],
  pause: [[4.5, 3, 6.5, 12.5], [9.5, 3, 11.5, 12.5]],
  prev: [[3, 3, 5, 12.5], [13, 3, 13, 13, 5, 8]],
  next: [[3, 3, 3, 13, 11.5, 8], [11.5, 3, 13.5, 12.5]],
};

function rasterize(parts) {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let hit = 0;
      for (const sy of [0.25, 0.75]) {
        for (const sx of [0.25, 0.75]) {
          const px = x + sx;
          const py = y + sy;
          for (const part of parts) {
            if (part.length === 6) {
              if (pointInTriangle(px, py, [part[0], part[1]], [part[2], part[3]], [part[4], part[5]])) { hit++; break; }
            } else if (part.length === 4) {
              if (inRect(px, py, part[0], part[1], part[2], part[3])) { hit++; break; }
            }
          }
        }
      }
      const alpha = Math.round((hit / 4) * 255);
      const offset = (y * SIZE + x) * 4;
      rgba[offset] = 255;
      rgba[offset + 1] = 255;
      rgba[offset + 2] = 255;
      rgba[offset + 3] = alpha;
    }
  }
  return rgba;
}

const outDir = path.join(__dirname, '..', 'desktop', 'assets', 'media');
fs.mkdirSync(outDir, { recursive: true });
for (const [name, parts] of Object.entries(SHAPES)) {
  const file = path.join(outDir, name + '.png');
  fs.writeFileSync(file, encodePng(rasterize(parts)));
  console.log('[media-icons] ' + file);
}
