/**
 * Optional link from one story to the creator's next published story.
 * Setting or clearing it is not a content edit.
 */

function ensureNextComicColumn(db) {
  const cols = db.prepare('PRAGMA table_info(comics)').all();
  if (cols.some((col) => col.name === 'next_comic_id')) return false;
  db.exec('ALTER TABLE comics ADD COLUMN next_comic_id INTEGER');
  return true;
}

function parseNextComicId(raw) {
  if (raw === undefined) return { present: false };
  if (raw === null || raw === '') return { present: true, value: null };
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return { present: true, error: 'Next part must be one of your published stories.' };
  }
  return { present: true, value: id };
}

function validateNextComic(db, comic, nextId) {
  if (nextId == null) return { ok: true, value: null };
  if (Number(nextId) === Number(comic.id)) {
    return { ok: false, error: 'A story cannot link to itself.' };
  }
  const target = db.prepare('SELECT id, user_id, status FROM comics WHERE id = ?').get(nextId);
  if (!target || Number(target.user_id) !== Number(comic.user_id)) {
    return { ok: false, error: 'Next part must be one of your stories.' };
  }
  if (target.status !== 'published') {
    return { ok: false, error: 'Next part must be a published story.' };
  }
  return { ok: true, value: Number(target.id) };
}

function publishedNextComic(db, comic) {
  if (!comic || comic.next_comic_id == null) return null;
  const row = db.prepare('SELECT id, user_id, title, status FROM comics WHERE id = ?').get(comic.next_comic_id);
  if (!row || row.status !== 'published') return null;
  if (Number(row.user_id) !== Number(comic.user_id)) return null;
  return { id: row.id, title: row.title };
}

module.exports = {
  ensureNextComicColumn,
  parseNextComicId,
  validateNextComic,
  publishedNextComic,
};
