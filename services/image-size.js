/**
 * Read image type and dimensions from file headers.
 * Never throws on bad input.
 */

const fs = require('fs');

const MIME = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const EXT = {
  png: '.png',
  jpeg: '.jpg',
  webp: '.webp',
  gif: '.gif',
};

function okSize(width, height) {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
}

function result(type, width, height) {
  if (!okSize(width, height)) return null;
  return { type: type, mime: MIME[type], width: width, height: height };
}

function readPng(buf) {
  if (buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  if (buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return result('png', buf.readUInt32BE(16), buf.readUInt32BE(20));
}

function readGif(buf) {
  if (buf.length < 10) return null;
  const sig = buf.toString('ascii', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
  return result('gif', buf.readUInt16LE(6), buf.readUInt16LE(8));
}

function readWebp(buf) {
  if (buf.length < 16) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  if (buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const data = offset + 8;
    if (fourcc === 'VP8X') {
      if (data + 10 > buf.length) return null;
      const width = 1 + buf[data + 4] + (buf[data + 5] << 8) + (buf[data + 6] << 16);
      const height = 1 + buf[data + 7] + (buf[data + 8] << 8) + (buf[data + 9] << 16);
      return result('webp', width, height);
    }
    if (fourcc === 'VP8L') {
      if (data + 5 > buf.length) return null;
      if (buf[data] !== 0x2f) return null;
      const bits = buf[data + 1] | (buf[data + 2] << 8) | (buf[data + 3] << 16) | (buf[data + 4] << 24);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return result('webp', width, height);
    }
    if (fourcc === 'VP8 ') {
      if (data + 10 > buf.length) return null;
      if (buf[data + 3] !== 0x9d || buf[data + 4] !== 0x01 || buf[data + 5] !== 0x2a) return null;
      const width = buf.readUInt16LE(data + 6) & 0x3fff;
      const height = buf.readUInt16LE(data + 8) & 0x3fff;
      return result('webp', width, height);
    }
    const step = 8 + size + (size & 1);
    if (step <= 8) return null;
    offset += step;
  }
  return null;
}

function readExifOrientation(buf, start, end) {
  if (start + 14 > end) return 1;
  if (buf.toString('ascii', start, start + 4) !== 'Exif') return 1;
  if (buf[start + 4] !== 0 || buf[start + 5] !== 0) return 1;
  const tiff = start + 6;
  if (tiff + 8 > end) return 1;
  const order = buf.toString('ascii', tiff, tiff + 2);
  const le = order === 'II';
  const be = order === 'MM';
  if (!le && !be) return 1;
  const u16 = (at) => (le ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
  const u32 = (at) => (le ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
  if (tiff + 4 > end) return 1;
  if (u16(tiff + 2) !== 42) return 1;
  const ifdRel = u32(tiff + 4);
  const ifd = tiff + ifdRel;
  if (ifd + 2 > end) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return 1;
    const tag = u16(entry);
    if (tag !== 0x0112) continue;
    const type = u16(entry + 2);
    let value = 1;
    if (type === 3) value = u16(entry + 8);
    else if (type === 4) value = u32(entry + 8);
    else value = buf[entry + 8];
    return value;
  }
  return 1;
}

function isSofMarker(marker) {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function readJpeg(buf) {
  if (buf.length < 4) return null;
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  let orientation = 1;
  let width = 0;
  let height = 0;
  let found = false;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return found ? finishJpeg(width, height, orientation) : null;
    while (i < buf.length && buf[i] === 0xff) i += 1;
    if (i >= buf.length) return null;
    const marker = buf[i];
    i += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 1 >= buf.length) return null;
    const len = buf.readUInt16BE(i);
    if (len < 2) return null;
    const dataStart = i + 2;
    const dataEnd = i + len;
    if (dataEnd > buf.length) return null;
    if (marker === 0xe1) {
      orientation = readExifOrientation(buf, dataStart, Math.min(dataEnd, buf.length)) || orientation;
    }
    if (isSofMarker(marker)) {
      if (dataStart + 5 > buf.length) return null;
      height = buf.readUInt16BE(dataStart + 1);
      width = buf.readUInt16BE(dataStart + 3);
      found = true;
      break;
    }
    i = dataEnd;
  }
  if (!found) return null;
  return finishJpeg(width, height, orientation);
}

function finishJpeg(width, height, orientation) {
  if (orientation >= 5 && orientation <= 8) {
    const swap = width;
    width = height;
    height = swap;
  }
  return result('jpeg', width, height);
}

function readImageInfo(buffer) {
  try {
    if (!buffer || !buffer.length) return null;
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50) return readPng(buf);
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8) return readJpeg(buf);
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF') return readWebp(buf);
    if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF') return readGif(buf);
    return null;
  } catch (err) {
    return null;
  }
}

function jpegSofMissing(buf) {
  if (!buf || buf.length < 3 || buf[0] !== 0xff || buf[1] !== 0xd8) return false;
  return readJpeg(buf) == null;
}

function readImageInfoFromFile(fullPath) {
  let fd = null;
  try {
    if (!fullPath) return null;
    fd = fs.openSync(fullPath, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0) return null;
    const first = Math.min(stat.size, 512 * 1024);
    let buf = Buffer.alloc(first);
    fs.readSync(fd, buf, 0, first, 0);
    let info = readImageInfo(buf);
    if (!info && jpegSofMissing(buf) && first < stat.size) {
      const more = Math.min(stat.size, 4 * 1024 * 1024);
      buf = Buffer.alloc(more);
      fs.readSync(fd, buf, 0, more, 0);
      info = readImageInfo(buf);
    }
    return info;
  } catch (err) {
    return null;
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch (err) {}
    }
  }
}

function extensionForType(type) {
  return EXT[type] || null;
}

module.exports = {
  readImageInfo,
  readImageInfoFromFile,
  extensionForType,
};
