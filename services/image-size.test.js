/**
 * Run: node services/image-size.test.js
 * Synthetic headers only. Does not open data/cyoa.db.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const imageSize = require('./image-size');

function png(width, height) {
  const buf = Buffer.alloc(24);
  buf[0] = 0x89; buf[1] = 0x50; buf[2] = 0x4e; buf[3] = 0x47;
  buf[4] = 0x0d; buf[5] = 0x0a; buf[6] = 0x1a; buf[7] = 0x0a;
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12);
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function sof(width, height) {
  const buf = Buffer.alloc(11);
  buf[0] = 0xff;
  buf[1] = 0xc0;
  buf.writeUInt16BE(9, 2);
  buf[4] = 8;
  buf.writeUInt16BE(height, 5);
  buf.writeUInt16BE(width, 7);
  buf[9] = 1;
  buf[10] = 0x11;
  return buf;
}

function jpegPlain(width, height) {
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof(width, height), Buffer.from([0xff, 0xd9])]);
}

function exifApp1(orientation, order) {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  if (order === 'MM') {
    tiff.write('MM', 0);
    tiff.writeUInt16BE(42, 2);
    tiff.writeUInt32BE(8, 4);
    tiff.writeUInt16BE(1, 8);
    tiff.writeUInt16BE(0x0112, 10);
    tiff.writeUInt16BE(3, 12);
    tiff.writeUInt32BE(1, 14);
    tiff.writeUInt16BE(orientation, 18);
    tiff.writeUInt32BE(0, 22);
  } else {
    tiff.write('II', 0);
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8);
    tiff.writeUInt16LE(0x0112, 10);
    tiff.writeUInt16LE(3, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt16LE(orientation, 18);
    tiff.writeUInt32LE(0, 22);
  }
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  const app = Buffer.alloc(4 + payload.length);
  app[0] = 0xff;
  app[1] = 0xe1;
  app.writeUInt16BE(payload.length + 2, 2);
  payload.copy(app, 4);
  return app;
}

function jpegExif(width, height, orientation, order) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    exifApp1(orientation, order),
    sof(width, height),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function jpegApp(payloadLen) {
  const app = Buffer.alloc(4 + payloadLen);
  app[0] = 0xff;
  app[1] = 0xe2;
  app.writeUInt16BE(payloadLen + 2, 2);
  return app;
}

function jpegAfterLargeApp(width, height, appBytes) {
  const parts = [Buffer.from([0xff, 0xd8])];
  let left = appBytes;
  while (left > 0) {
    const chunk = Math.min(left, 60000);
    parts.push(jpegApp(chunk));
    left -= chunk;
  }
  parts.push(sof(width, height), Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

function webpChunk(fourcc, data) {
  const pad = data.length & 1;
  const buf = Buffer.alloc(8 + data.length + pad);
  buf.write(fourcc, 0);
  buf.writeUInt32LE(data.length, 4);
  data.copy(buf, 8);
  return buf;
}

function riff(chunk) {
  const body = Buffer.concat([Buffer.from('WEBP'), chunk]);
  const buf = Buffer.alloc(8 + body.length);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(body.length, 4);
  body.copy(buf, 8);
  return buf;
}

function webpVp8(width, height) {
  const data = Buffer.alloc(10);
  data[3] = 0x9d;
  data[4] = 0x01;
  data[5] = 0x2a;
  data.writeUInt16LE(width & 0x3fff, 6);
  data.writeUInt16LE(height & 0x3fff, 8);
  return riff(webpChunk('VP8 ', data));
}

function webpVp8l(width, height) {
  const data = Buffer.alloc(5);
  data[0] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  data.writeUInt32LE(bits >>> 0, 1);
  return riff(webpChunk('VP8L', data));
}

function webpVp8x(width, height) {
  const data = Buffer.alloc(10);
  const w = width - 1;
  const h = height - 1;
  data[4] = w & 0xff;
  data[5] = (w >> 8) & 0xff;
  data[6] = (w >> 16) & 0xff;
  data[7] = h & 0xff;
  data[8] = (h >> 8) & 0xff;
  data[9] = (h >> 16) & 0xff;
  return riff(webpChunk('VP8X', data));
}

function gif(sig, width, height) {
  const buf = Buffer.alloc(10);
  buf.write(sig, 0);
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

function testFormats() {
  assert.deepStrictEqual(imageSize.readImageInfo(png(800, 20051)), {
    type: 'png', mime: 'image/png', width: 800, height: 20051,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(jpegPlain(640, 480)), {
    type: 'jpeg', mime: 'image/jpeg', width: 640, height: 480,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(jpegExif(640, 480, 6, 'II')), {
    type: 'jpeg', mime: 'image/jpeg', width: 480, height: 640,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(jpegExif(640, 480, 6, 'MM')), {
    type: 'jpeg', mime: 'image/jpeg', width: 480, height: 640,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(jpegExif(640, 480, 1, 'II')), {
    type: 'jpeg', mime: 'image/jpeg', width: 640, height: 480,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(jpegExif(100, 50, 8, 'MM')), {
    type: 'jpeg', mime: 'image/jpeg', width: 50, height: 100,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(jpegAfterLargeApp(320, 240, 1200)), {
    type: 'jpeg', mime: 'image/jpeg', width: 320, height: 240,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(webpVp8(800, 600)), {
    type: 'webp', mime: 'image/webp', width: 800, height: 600,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(webpVp8l(120, 90)), {
    type: 'webp', mime: 'image/webp', width: 120, height: 90,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(webpVp8x(1600, 900)), {
    type: 'webp', mime: 'image/webp', width: 1600, height: 900,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(gif('GIF87a', 32, 16)), {
    type: 'gif', mime: 'image/gif', width: 32, height: 16,
  });
  assert.deepStrictEqual(imageSize.readImageInfo(gif('GIF89a', 48, 24)), {
    type: 'gif', mime: 'image/gif', width: 48, height: 24,
  });
  console.log('PASS image headers for PNG, JPEG, WebP, and GIF');
}

function testRejects() {
  assert.strictEqual(imageSize.readImageInfo(null), null);
  assert.strictEqual(imageSize.readImageInfo(Buffer.from('<html>nope</html>')), null);
  assert.strictEqual(imageSize.readImageInfo(Buffer.from([0x00, 0x01, 0x02])), null);
  assert.strictEqual(imageSize.readImageInfo(png(800, 200).subarray(0, 10)), null);
  assert.strictEqual(imageSize.readImageInfo(jpegPlain(10, 10).subarray(0, 4)), null);
  assert.strictEqual(imageSize.readImageInfo(png(0, 10)), null);
  assert.strictEqual(imageSize.readImageInfo(gif('GIF89a', 0, 12)), null);
  const truncatedJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20]), Buffer.alloc(4)]);
  assert.strictEqual(imageSize.readImageInfo(truncatedJpeg), null);
  assert.strictEqual(imageSize.readImageInfoFromFile(path.join(os.tmpdir(), 'pyp-missing-image-file')), null);
  console.log('PASS truncated, empty, and garbage inputs return null');
}

function testFileReadGrowsForLateSof() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pyp-image-size-'));
  const file = path.join(dir, 'late.jpg');
  try {
    const appBytes = 600 * 1024;
    fs.writeFileSync(file, jpegAfterLargeApp(111, 222, appBytes));
    const info = imageSize.readImageInfoFromFile(file);
    assert.deepStrictEqual(info, { type: 'jpeg', mime: 'image/jpeg', width: 111, height: 222 });
    const pngFile = path.join(dir, 'plain.png');
    fs.writeFileSync(pngFile, png(12, 34));
    assert.deepStrictEqual(imageSize.readImageInfoFromFile(pngFile), {
      type: 'png', mime: 'image/png', width: 12, height: 34,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('PASS file reader grows past 512 KB when JPEG SOF is later');
}

testFormats();
testRejects();
testFileReadGrowsForLateSof();
