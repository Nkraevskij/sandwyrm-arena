/**
 * Clean CrazyGames runtime bundler:
 * Copies ONLY the minimal runtime files (~6-7 MB total, excluding ~260 MB of raw .fbx/.glb/.png sources)
 * into ./dist/ and packages ./sandwyrm-arena-crazygames.zip ready for CrazyGames Developer Portal upload!
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const ZIP_OUT = path.join(ROOT, 'sandwyrm-arena-crazygames.zip');

// Exact runtime manifest (zero dead assets, zero raw source models/textures!)
const RUNTIME_FILES = [
  'index.html',
  'manifest.webmanifest',
  'assets/music.mp3',
  'assets/models/rider.glb',
  'assets/models/rider_animated.glb',
];

const RUNTIME_DIRS = [
  'src',
  'vendor',
];

function collectFilesInDir(dirAbs, relPrefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const abs = path.join(dirAbs, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectFilesInDir(abs, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

// Pure Node ZIP writer (always emits POSIX forward-slash paths so CrazyGames Linux extraction never fails!)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name.replace(/\\/g, '/'), 'utf8');
    const crc = crc32(data);
    // Store already-compressed media (.mp3, .glb with meshopt/webp) or deflate text/JS cleanly
    const isCompressedMedia = /\.(mp3|png|jpg|webp|ogg|woff2)$/i.test(name);
    const compData = isCompressedMedia ? data : zlib.deflateRawSync(data, { level: 9 });
    const method = isCompressedMedia ? 0 : 8;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compData.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    localChunks.push(local, nameBuf, compData);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compData.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralChunks.push(central, nameBuf);
    offset += local.length + nameBuf.length + compData.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

// 1. Clean ./dist
if (fs.existsSync(DIST)) fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 2. Collect runtime file list
const allRel = [...RUNTIME_FILES];
for (const dir of RUNTIME_DIRS) {
  const dirAbs = path.join(ROOT, dir);
  if (!fs.existsSync(dirAbs)) throw new Error(`Missing required runtime directory: ${dir}`);
  allRel.push(...collectFilesInDir(dirAbs, dir));
}

// 3. Copy to ./dist and gather ZIP entries
let totalRawBytes = 0;
const zipEntries = [];
for (const rel of allRel) {
  const srcAbs = path.join(ROOT, rel);
  if (!fs.existsSync(srcAbs)) throw new Error(`Missing required runtime file: ${rel}`);
  const dstAbs = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
  const data = fs.readFileSync(srcAbs);
  fs.writeFileSync(dstAbs, data);
  totalRawBytes += data.length;
  zipEntries.push({ name: rel, data });
}

// 4. Write ./sandwyrm-arena-crazygames.zip
const zipBuf = buildZip(zipEntries);
fs.writeFileSync(ZIP_OUT, zipBuf);

console.log(`Built CrazyGames bundle in dist/: ${zipEntries.length} files`);
console.log(`  Uncompressed dist/ size : ${(totalRawBytes / (1024 * 1024)).toFixed(2)} MB`);
console.log(`  Final ZIP size          : ${(zipBuf.length / (1024 * 1024)).toFixed(2)} MB -> ${ZIP_OUT}`);
