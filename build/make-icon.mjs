// SoloStudio 应用图标自绘脚本（可重复执行，零第三方依赖）
// 纯代码生成：多尺寸 PNG（16/32/48/64/128/256）→ 封装为 build/icon.ico（标准 ICO 容器）
// 画布设计：深色圆角方底（#1e1e20）+ 单一品牌绿几何 "S" 字样（#2fbf6f，矩形拼接，16px 下仍可辨认）
// ICO 条目采用未压缩 DIB（经典 BITMAPINFOHEADER + BGRA + AND 掩码），
// 保证 makensis / rcedit / Windows 外壳全兼容（PNG-in-ICO 在部分工具链上不被解析）；
// 同一像素缓冲另存 build/icons/*.png 留档，可直接复用于网页/PNG 场景
import { deflateSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const iconSizes = [16, 32, 48, 64, 128, 256];

// —— 调色板（与 theme.css 暗色令牌一致）——
const backgroundColor = [30, 30, 32, 255]; // #1e1e20 近黑底
const accentColor = [47, 191, 111, 255]; // #2fbf6f 品牌绿
const transparent = [0, 0, 0, 0];

// 几何 "S" 的五段矩形（单位坐标 0..1，y 向下）：上横 / 左竖 / 中横 / 右竖 / 下横
const sBars = [
  { x0: 0.2, x1: 0.8, y0: 0.16, y1: 0.35 }, // 上横
  { x0: 0.2, x1: 0.39, y0: 0.16, y1: 0.5 }, // 左竖
  { x0: 0.2, x1: 0.8, y0: 0.4, y1: 0.59 }, // 中横
  { x0: 0.61, x1: 0.8, y0: 0.41, y1: 0.84 }, // 右竖
  { x0: 0.2, x1: 0.8, y0: 0.65, y1: 0.84 }, // 下横
];

// 判断像素是否落在圆角方内（半径 = 边长 18%，四角外为透明）
function insideRoundedSquare(x, y, size) {
  const radius = size * 0.18;
  const dx = Math.max(radius - x, x - (size - 1 - radius), 0);
  const dy = Math.max(radius - y, y - (size - 1 - radius), 0);
  return dx * dx + dy * dy <= radius * radius;
}

// 判断像素是否落在几何 S 的某段矩形内
function insideLetter(x, y, size) {
  return sBars.some(
    (bar) => x >= bar.x0 * size && x < bar.x1 * size && y >= bar.y0 * size && y < bar.y1 * size,
  );
}

// 绘制一个尺寸的 RGBA 像素缓冲
function drawIcon(size) {
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = (y * size + x) * 4;
      let color = transparent;
      if (insideRoundedSquare(x, y, size)) {
        color = insideLetter(x, y, size) ? accentColor : backgroundColor;
      }
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = color[3];
    }
  }
  return pixels;
}

// —— PNG 编码（signature + IHDR + IDAT + IEND，CRC32 自实现）——
const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function encodePng(size, pixels) {
  // 每行前缀过滤字节 0（无滤波），再整体 zlib 压缩
  const rowLength = size * 4;
  const raw = Buffer.alloc((rowLength + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (rowLength + 1)] = 0;
    Buffer.from(pixels.buffer, y * rowLength, rowLength).copy(raw, y * (rowLength + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); // 宽
  header.writeUInt32BE(size, 4); // 高
  header[8] = 8; // 位深
  header[9] = 6; // 颜色类型 RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// —— ICO 容器（DIB 条目：BITMAPINFOHEADER + BGRA 自下而上 + 1bpp AND 掩码）——
function buildDib(size, pixels) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // 头长度
  header.writeInt32LE(size, 4); // 宽
  header.writeInt32LE(size * 2, 8); // 高（XOR + AND 双倍高）
  header.writeUInt16LE(1, 12); // 平面数
  header.writeUInt16LE(32, 14); // 每像素位数
  header.writeUInt32LE(0, 16); // BI_RGB 压缩
  header.writeUInt32LE(size * size * 4, 20); // 图像数据大小
  // XOR 像素：RGBA → BGRA，自下而上逐行
  const xor = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const src = (y * size + x) * 4;
      const dst = ((size - 1 - y) * size + x) * 4;
      xor[dst] = pixels[src + 2];
      xor[dst + 1] = pixels[src + 1];
      xor[dst + 2] = pixels[src];
      xor[dst + 3] = pixels[src + 3];
    }
  }
  // AND 掩码：alpha<128 的像素置 1（透明），行按 4 字节对齐
  const maskRowBytes = ((size + 31) >> 5) * 4;
  const andMask = Buffer.alloc(maskRowBytes * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (pixels[(y * size + x) * 4 + 3] < 128) {
        const maskIndex = y * maskRowBytes + (x >> 3);
        andMask[maskIndex] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, xor, andMask]);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // 保留
  header.writeUInt16LE(1, 2); // 类型：图标
  header.writeUInt16LE(entries.length, 4);
  const dirEntries = [];
  const imageBuffers = [];
  let offset = 6 + entries.length * 16;
  for (const entry of entries) {
    const dib = buildDib(entry.size, entry.pixels);
    const dir = Buffer.alloc(16);
    dir[0] = entry.size >= 256 ? 0 : entry.size; // 宽（0 表示 256）
    dir[1] = entry.size >= 256 ? 0 : entry.size; // 高
    dir[2] = 0; // 调色板颜色数
    dir[3] = 0; // 保留
    dir.writeUInt16LE(1, 4); // 色彩平面
    dir.writeUInt16LE(32, 6); // 每像素位数
    dir.writeUInt32LE(dib.length, 8); // 条目字节数
    dir.writeUInt32LE(offset, 12); // 图像数据偏移
    dirEntries.push(dir);
    imageBuffers.push(dib);
    offset += dib.length;
  }
  return Buffer.concat([header, ...dirEntries, ...imageBuffers]);
}

// —— 主流程：绘制 → 存 PNG → 打包 ICO ——
const pngDir = path.join(here, 'icons');
fs.mkdirSync(pngDir, { recursive: true });

const entries = iconSizes.map((size) => {
  const pixels = drawIcon(size);
  fs.writeFileSync(path.join(pngDir, `icon-${size}.png`), encodePng(size, pixels));
  return { size, pixels };
});
console.log(`[makeIcon] 已生成 PNG：${pngDir}（${iconSizes.join('/')}）`);

const icoPath = path.join(here, 'icon.ico');
fs.writeFileSync(icoPath, buildIco(entries));
console.log(`[makeIcon] 已生成 ICO：${icoPath}（${entries.length} 尺寸，${fs.statSync(icoPath).size} 字节）`);
