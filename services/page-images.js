/**
 * Page image rows. page_images is the source of truth; pages.image_path
 * mirrors the image at position 0.
 */

const fs = require('fs');
const path = require('path');
const imageSize = require('./image-size');

const MAX_IMAGES_PER_PAGE = 40;

function ensureTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS page_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id INTEGER NOT NULL,
      image_path TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      width INTEGER,
      height INTEGER,
      alt_text TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_page_images_page ON page_images(page_id, position);
  `);
}

function migratePageImages(db) {
  ensureTable(db);
  const result = db.prepare(`
    INSERT INTO page_images (page_id, image_path, position)
    SELECT id, image_path, 0 FROM pages
    WHERE image_path IS NOT NULL AND image_path != ''
      AND NOT EXISTS (SELECT 1 FROM page_images pi WHERE pi.page_id = pages.id)
  `).run();
  return result.changes || 0;
}

function toApiImage(row) {
  return {
    id: row.id,
    url: row.image_path,
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    alt: row.alt_text || '',
    position: Number(row.position) || 0,
  };
}

function listImagesForPages(db, pageIds) {
  const map = new Map();
  const ids = (pageIds || []).map((id) => Number(id)).filter((id) => Number.isInteger(id));
  ids.forEach((id) => map.set(id, []));
  if (!ids.length) return map;
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT id, page_id, image_path, position, width, height, alt_text
    FROM page_images
    WHERE page_id IN (${placeholders})
    ORDER BY page_id ASC, position ASC, id ASC
  `).all(...ids);
  rows.forEach((row) => {
    const key = Number(row.page_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(toApiImage(row));
  });
  return map;
}

function syncFirstImage(db, pageId) {
  const first = db.prepare(`
    SELECT image_path FROM page_images
    WHERE page_id = ?
    ORDER BY position ASC, id ASC
    LIMIT 1
  `).get(pageId);
  db.prepare('UPDATE pages SET image_path = ? WHERE id = ?').run(first ? first.image_path : null, pageId);
  return first ? first.image_path : null;
}

function renumber(db, pageId) {
  const rows = db.prepare(`
    SELECT id FROM page_images WHERE page_id = ? ORDER BY position ASC, id ASC
  `).all(pageId);
  const update = db.prepare('UPDATE page_images SET position = ? WHERE id = ?');
  rows.forEach((row, index) => update.run(index, row.id));
}

function countImages(db, pageId) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM page_images WHERE page_id = ?').get(pageId);
  return row ? Number(row.n) || 0 : 0;
}

function ensurePageRows(db, pageId) {
  if (countImages(db, pageId) > 0) return;
  const page = db.prepare('SELECT image_path FROM pages WHERE id = ?').get(pageId);
  if (page && page.image_path) {
    db.prepare(`
      INSERT INTO page_images (page_id, image_path, position)
      VALUES (?, ?, 0)
    `).run(pageId, page.image_path);
  }
}

function appendImages(db, pageId, rows, options) {
  const list = Array.isArray(rows) ? rows : [];
  const run = db.transaction(() => {
    if (!(options && options.skipEnsure)) ensurePageRows(db, pageId);
    let position = countImages(db, pageId);
    const insert = db.prepare(`
      INSERT INTO page_images (page_id, image_path, position, width, height, alt_text)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    list.forEach((row) => {
      insert.run(
        pageId,
        row.image_path || row.url,
        position,
        row.width == null ? null : row.width,
        row.height == null ? null : row.height,
        row.alt_text || row.alt || ''
      );
      position += 1;
    });
    syncFirstImage(db, pageId);
  });
  run();
  return listImagesForPages(db, [pageId]).get(Number(pageId)) || [];
}

function replaceFirstImage(db, pageId, row) {
  let previous = null;
  const run = db.transaction(() => {
    ensurePageRows(db, pageId);
    const first = db.prepare(`
      SELECT id, image_path FROM page_images
      WHERE page_id = ?
      ORDER BY position ASC, id ASC
      LIMIT 1
    `).get(pageId);
    if (!first) {
      db.prepare(`
        INSERT INTO page_images (page_id, image_path, position, width, height, alt_text)
        VALUES (?, ?, 0, ?, ?, '')
      `).run(pageId, row.image_path, row.width == null ? null : row.width, row.height == null ? null : row.height);
    } else {
      previous = first.image_path;
      db.prepare(`
        UPDATE page_images
        SET image_path = ?, width = ?, height = ?
        WHERE id = ?
      `).run(row.image_path, row.width == null ? null : row.width, row.height == null ? null : row.height, first.id);
    }
    syncFirstImage(db, pageId);
  });
  run();
  return previous;
}

function reorderImages(db, pageId, orderedIds) {
  const ids = (orderedIds || []).map((id) => Number(id));
  const existing = db.prepare(`
    SELECT id FROM page_images WHERE page_id = ? ORDER BY position ASC, id ASC
  `).all(pageId).map((row) => Number(row.id));
  if (ids.length !== existing.length) return { ok: false, changed: false };
  const allowed = new Set(existing);
  const seen = new Set();
  for (let i = 0; i < ids.length; i++) {
    if (!allowed.has(ids[i]) || seen.has(ids[i])) return { ok: false, changed: false };
    seen.add(ids[i]);
  }
  const changed = ids.some((id, index) => id !== existing[index]);
  if (!changed) return { ok: true, changed: false };
  const run = db.transaction(() => {
    const update = db.prepare('UPDATE page_images SET position = ? WHERE id = ? AND page_id = ?');
    ids.forEach((id, index) => update.run(index, id, pageId));
    renumber(db, pageId);
    syncFirstImage(db, pageId);
  });
  run();
  return { ok: true, changed: true };
}

function removeImage(db, pageId, imageId) {
  const row = db.prepare('SELECT id, image_path FROM page_images WHERE id = ? AND page_id = ?').get(imageId, pageId);
  if (!row) return null;
  const run = db.transaction(() => {
    db.prepare('DELETE FROM page_images WHERE id = ? AND page_id = ?').run(imageId, pageId);
    renumber(db, pageId);
    syncFirstImage(db, pageId);
  });
  run();
  return row.image_path;
}

function setAltText(db, pageId, imageId, text) {
  const next = text == null ? '' : String(text);
  const row = db.prepare('SELECT alt_text FROM page_images WHERE id = ? AND page_id = ?').get(imageId, pageId);
  if (!row) return { found: false, changed: false };
  if ((row.alt_text || '') === next) return { found: true, changed: false };
  db.prepare('UPDATE page_images SET alt_text = ? WHERE id = ? AND page_id = ?').run(next, imageId, pageId);
  return { found: true, changed: true };
}

function pathsStillReferenced(db, paths) {
  const unique = [];
  const seen = new Set();
  (paths || []).forEach((item) => {
    if (!item || seen.has(item)) return;
    seen.add(item);
    unique.push(item);
  });
  const kept = [];
  unique.forEach((item) => {
    const inImages = db.prepare('SELECT 1 FROM page_images WHERE image_path = ? LIMIT 1').get(item);
    const inPages = db.prepare('SELECT 1 FROM pages WHERE image_path = ? LIMIT 1').get(item);
    const inChoices = db.prepare('SELECT 1 FROM choices WHERE choice_image = ? LIMIT 1').get(item);
    const inCovers = db.prepare('SELECT 1 FROM comics WHERE cover_image = ? LIMIT 1').get(item);
    if (inImages || inPages || inChoices || inCovers) kept.push(item);
  });
  return kept;
}

function localComicImagePath(imagePath, uploadsRoot) {
  if (!imagePath || typeof imagePath !== 'string' || !uploadsRoot) return null;
  let pathname = imagePath;
  if (/^https?:\/\//i.test(imagePath)) {
    try { pathname = new URL(imagePath).pathname; } catch (err) { return null; }
  }
  pathname = pathname.split('?')[0].split('#')[0];
  const marker = '/uploads/comics/';
  const idx = pathname.indexOf(marker);
  if (idx === -1) return null;
  const rel = pathname.slice(idx + marker.length);
  if (!rel || rel.includes('\0')) return null;
  const root = path.resolve(uploadsRoot);
  const full = path.resolve(root, rel);
  const fromRoot = path.relative(root, full);
  if (!fromRoot || fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) return null;
  return full;
}

function staysInside(rootReal, fileReal) {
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

function locateLocalImage(imagePath, uploadsRoot) {
  const full = localComicImagePath(imagePath, uploadsRoot);
  if (!full) return null;
  try {
    const rootReal = fs.realpathSync(path.resolve(uploadsRoot));
    const fileReal = fs.realpathSync(full);
    if (!staysInside(rootReal, fileReal)) return null;
    return fileReal;
  } catch (err) {
    return null;
  }
}

function backfillDimensions(db, uploadsRoot, options) {
  const batchSize = (options && options.batchSize) || 20;
  const pending = db.prepare(`
    SELECT id, image_path FROM page_images
    WHERE width IS NULL OR height IS NULL
    ORDER BY id ASC
  `).all();
  return new Promise((resolve) => {
    let filled = 0;
    let skipped = 0;
    let index = 0;
    const update = db.prepare('UPDATE page_images SET width = ?, height = ? WHERE id = ?');
    function step() {
      const slice = pending.slice(index, index + batchSize);
      slice.forEach((row) => {
        const file = locateLocalImage(row.image_path, uploadsRoot);
        const info = file ? imageSize.readImageInfoFromFile(file) : null;
        if (info && info.width > 0 && info.height > 0) {
          update.run(info.width, info.height, row.id);
          filled += 1;
        } else {
          skipped += 1;
        }
      });
      index += slice.length;
      if (index < pending.length) {
        setImmediate(step);
        return;
      }
      console.log('Page image dimensions: filled ' + filled + ', skipped ' + skipped);
      resolve({ filled, skipped });
    }
    setImmediate(step);
  });
}

function attachImagesToPages(db, pages) {
  const list = Array.isArray(pages) ? pages : [];
  let map = null;
  try {
    map = listImagesForPages(db, list.map((page) => page.id));
  } catch (err) {
    map = null;
  }
  return list.map((page) => {
    let images = map ? (map.get(Number(page.id)) || []) : [];
    if (!images.length && page.image_path) {
      images = [{
        id: null,
        url: page.image_path,
        width: null,
        height: null,
        alt: '',
        position: 0,
      }];
    }
    const copy = Object.assign({}, page, { images: images });
    if (images.length) copy.image_path = images[0].url;
    else if (!page.image_path) copy.image_path = null;
    return copy;
  });
}

module.exports = {
  MAX_IMAGES_PER_PAGE,
  ensureTable,
  migratePageImages,
  backfillDimensions,
  listImagesForPages,
  appendImages,
  replaceFirstImage,
  reorderImages,
  removeImage,
  setAltText,
  syncFirstImage,
  pathsStillReferenced,
  countImages,
  attachImagesToPages,
  localComicImagePath,
};
