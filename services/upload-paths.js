/**
 * Safe local paths for comic uploads.
 * A public /uploads/comics/<id>/<file> URL may only point at a real file
 * inside that comic's folder.
 */

const fs = require('fs');
const path = require('path');

const CHOICE_IMAGE_ERROR = 'That choice image is not part of this story.';

function staysInside(rootReal, fileReal) {
  if (!rootReal || !fileReal) return false;
  const rel = path.relative(rootReal, fileReal);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  if (process.platform === 'win32') {
    const root = String(rootReal).toLowerCase();
    const file = String(fileReal).toLowerCase();
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (file !== root && !file.startsWith(prefix)) return false;
  }
  return true;
}

function decodeUrlPath(value) {
  const raw = String(value);
  if (raw.includes('\0') || raw.includes('\\') || raw.includes('?') || raw.includes('#')) return null;
  if (/^https?:\/\//i.test(raw)) return null;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch (err) {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes('?') || decoded.includes('#') || decoded.includes('..')) {
    return null;
  }
  return decoded;
}

function normalizeChoiceImageUrl(value, comicId) {
  if (value == null || value === '') return { ok: true, url: null };
  const id = Number(comicId);
  if (!Number.isInteger(id) || id < 0) return { ok: false, error: CHOICE_IMAGE_ERROR };
  const decoded = decodeUrlPath(value);
  if (!decoded) return { ok: false, error: CHOICE_IMAGE_ERROR };
  const pattern = new RegExp('^/uploads/comics/' + id + '/[A-Za-z0-9._-]+$');
  if (!pattern.test(decoded)) return { ok: false, error: CHOICE_IMAGE_ERROR };
  return { ok: true, url: decoded };
}

function resolveContainedFile(rootDir, candidatePath) {
  if (!rootDir || !candidatePath) return null;
  const root = path.resolve(rootDir);
  const full = path.resolve(candidatePath);
  const lexical = path.relative(root, full);
  if (!lexical || lexical.startsWith('..') || path.isAbsolute(lexical)) return null;
  let rootReal;
  try {
    rootReal = fs.realpathSync(root);
  } catch (err) {
    return null;
  }
  let fileReal = null;
  try {
    fileReal = fs.realpathSync(full);
  } catch (err) {
    try {
      const parentReal = fs.realpathSync(path.dirname(full));
      if (!staysInside(rootReal, parentReal) && parentReal !== rootReal) return null;
      fileReal = path.join(parentReal, path.basename(full));
    } catch (parentErr) {
      return null;
    }
  }
  if (!staysInside(rootReal, fileReal)) return null;
  return fileReal;
}

function comicFolder(uploadsComicsRoot, comicId) {
  const id = Number(comicId);
  if (!uploadsComicsRoot || !Number.isInteger(id) || id < 0) return null;
  return path.resolve(uploadsComicsRoot, String(id));
}

function resolveComicUpload(uploadsComicsRoot, comicId, url) {
  const parsed = normalizeChoiceImageUrl(url, comicId);
  if (!parsed.ok || !parsed.url) return null;
  const folder = comicFolder(uploadsComicsRoot, comicId);
  if (!folder) return null;
  const name = parsed.url.slice(parsed.url.lastIndexOf('/') + 1);
  return resolveContainedFile(folder, path.join(folder, name));
}

module.exports = {
  CHOICE_IMAGE_ERROR,
  staysInside,
  decodeUrlPath,
  normalizeChoiceImageUrl,
  resolveContainedFile,
  resolveComicUpload,
};
