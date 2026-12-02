/**
 * In-site notices. This module never sends email.
 */

const { storyPath } = require('./public-pages');

const TITLE_MAX = 120;
const BODY_MAX = 1000;
const STORY_LINK = /^\/story\/([1-9]\d*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const MY_STORIES_LINK = /^\/my-stories\?comic=([1-9]\d*)$/;
const APPROVED_MARKER = '" passed review. Go to My Stories and click Publish to make it live.';
const PUBLISHED_BODY = 'Readers can now find it on Browse and at your share link.';
const CHANGES_PREFIX = 'Changes requested for "';
const PUBLISHED_SUFFIX = '" is live';
const QUARANTINE_SUFFIX = '" was sent back';

function ensureNotificationsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      link_url TEXT,
      comic_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      read_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications (user_id, read_at);
  `);
  const cols = db.prepare('PRAGMA table_info(notifications)').all();
  if (!cols.some((col) => col.name === 'comic_id')) {
    db.exec('ALTER TABLE notifications ADD COLUMN comic_id INTEGER');
  }
  backfillStoryNoticeLinks(db);
}

function canSendNotification(user) {
  return !!(user && user.role === 'admin');
}

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function parseUserId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function requireText(value, field, max) {
  if (typeof value !== 'string') throw fail(400, field + ' is required');
  const text = value.trim();
  if (!text) throw fail(400, field + ' is required');
  if (text.length > max) throw fail(400, field + ' must be at most ' + max + ' characters');
  return text;
}

function normalizeLink(linkUrl) {
  if (linkUrl == null) return null;
  if (typeof linkUrl !== 'string') throw fail(400, 'link_url must start with https://');
  const trimmed = linkUrl.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith('https://') || /\s/.test(trimmed)) {
    throw fail(400, 'link_url must start with https://');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw fail(400, 'link_url must start with https://');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw fail(400, 'link_url must start with https://');
  }
  if (!parsed.href.startsWith('https://')) throw fail(400, 'link_url must start with https://');
  return parsed.href;
}

function isSystemStoryLink(value) {
  if (typeof value !== 'string') return false;
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  if (/[\s\\]/.test(value)) return false;
  if (value.includes('..')) return false;
  if (/%2e|%2f/i.test(value)) return false;
  if (value.includes('@') || value.includes(':') || value.includes('#')) return false;
  const story = value.match(STORY_LINK);
  if (story) return story[2].length <= 80;
  return MY_STORIES_LINK.test(value);
}

function systemLinkComicId(value) {
  if (!isSystemStoryLink(value)) return null;
  const story = value.match(STORY_LINK);
  if (story) return Number(story[1]);
  const mine = value.match(MY_STORIES_LINK);
  return mine ? Number(mine[1]) : null;
}

function storyNoticeTarget(kind, comic) {
  const id = Number(comic && comic.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  let linkUrl = null;
  if (kind === 'published') linkUrl = storyPath(id, comic.title);
  else if (kind === 'approved' || kind === 'changes_requested' || kind === 'quarantined') {
    linkUrl = '/my-stories?comic=' + id;
  } else {
    return null;
  }
  if (!isSystemStoryLink(linkUrl) || systemLinkComicId(linkUrl) !== id) return null;
  return { comicId: id, linkUrl };
}

function storyTitleFromNotice(row) {
  const title = String((row && row.title) || '');
  const body = String((row && row.body) || '');
  if (title === 'Your story was approved') {
    if (!body.startsWith('"')) return null;
    const idx = body.indexOf(APPROVED_MARKER);
    if (idx <= 1) return null;
    const storyTitle = body.slice(1, idx);
    if (!storyTitle) return null;
    return { kind: 'approved', storyTitle };
  }
  if (title.startsWith(CHANGES_PREFIX) && title.endsWith('"') && title.length > CHANGES_PREFIX.length + 1) {
    const storyTitle = title.slice(CHANGES_PREFIX.length, -1);
    if (!storyTitle) return null;
    return { kind: 'changes_requested', storyTitle };
  }
  if (title.startsWith('"') && title.endsWith(PUBLISHED_SUFFIX) && title.length > PUBLISHED_SUFFIX.length + 1) {
    if (body !== PUBLISHED_BODY) return null;
    const storyTitle = title.slice(1, title.length - PUBLISHED_SUFFIX.length);
    if (!storyTitle) return null;
    return { kind: 'published', storyTitle };
  }
  if (title.startsWith('"') && title.endsWith(QUARANTINE_SUFFIX) && title.length > QUARANTINE_SUFFIX.length + 1) {
    const storyTitle = title.slice(1, title.length - QUARANTINE_SUFFIX.length);
    if (!storyTitle) return null;
    return { kind: 'quarantined', storyTitle };
  }
  return null;
}

function backfillStoryNoticeLinks(db) {
  const comics = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'comics'").get();
  if (!comics) return 0;
  const rows = db.prepare(`
    SELECT id, user_id, title, body
    FROM notifications
    WHERE link_url IS NULL
  `).all();
  const findComics = db.prepare('SELECT id, title FROM comics WHERE user_id = ? AND title = ?');
  const write = db.prepare(`
    UPDATE notifications
    SET comic_id = ?, link_url = ?
    WHERE id = ? AND link_url IS NULL
  `);
  let updated = 0;
  rows.forEach((row) => {
    const parsed = storyTitleFromNotice(row);
    if (!parsed) return;
    const matches = findComics.all(row.user_id, parsed.storyTitle);
    if (matches.length !== 1) return;
    const target = storyNoticeTarget(parsed.kind, matches[0]);
    if (!target) return;
    updated += write.run(target.comicId, target.linkUrl, row.id).changes;
  });
  return updated;
}

function validateNotificationInput(db, input) {
  const payload = input || {};
  const userId = parseUserId(payload.user_id);
  if (!userId) throw fail(400, 'user_id must be an existing user');
  const title = requireText(payload.title, 'title', TITLE_MAX);
  const body = requireText(payload.body, 'body', BODY_MAX);
  const linkUrl = normalizeLink(payload.link_url);
  const user = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
  if (!user) throw fail(400, 'user_id must be an existing user');
  return { userId, title, body, linkUrl };
}

function publicNotice(row) {
  return {
    id: row.id,
    user_id: row.user_id,
    title: row.title,
    body: row.body,
    link_url: row.link_url || null,
    comic_id: row.comic_id == null || row.comic_id === '' ? null : Number(row.comic_id),
    created_at: row.created_at,
    read_at: row.read_at || null,
    unread: !row.read_at,
  };
}

const NOTICE_COLUMNS = 'id, user_id, title, body, link_url, comic_id, created_at, read_at';

function insertNotice(db, notice) {
  const result = db.prepare(`
    INSERT INTO notifications (user_id, title, body, link_url, comic_id)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    notice.userId,
    notice.title,
    notice.body,
    notice.linkUrl,
    notice.comicId == null ? null : notice.comicId
  );
  const row = db.prepare(`
    SELECT ${NOTICE_COLUMNS}
    FROM notifications WHERE id = ?
  `).get(result.lastInsertRowid);
  return publicNotice(row);
}

function createNotification(db, actor, input) {
  if (!canSendNotification(actor)) throw fail(403, 'Admin access required');
  return insertNotice(db, validateNotificationInput(db, input));
}

function createSystemNotification(db, userId, input) {
  const payload = input || {};
  const validated = validateNotificationInput(db, {
    user_id: userId,
    title: payload.title,
    body: payload.body,
    link_url: null,
  });
  const comicId = parseUserId(payload.comic_id);
  const link = isSystemStoryLink(payload.link_url) ? payload.link_url : null;
  const linkComicId = link ? systemLinkComicId(link) : null;
  const storeLink = !!(comicId && link && linkComicId === comicId);
  return insertNotice(db, {
    userId: validated.userId,
    title: validated.title,
    body: validated.body,
    linkUrl: storeLink ? link : null,
    comicId: storeLink ? comicId : null,
  });
}

function listForUser(db, userId) {
  const id = parseUserId(userId);
  if (!id) return { unread_count: 0, notifications: [] };
  const rows = db.prepare(`
    SELECT ${NOTICE_COLUMNS}
    FROM notifications
    WHERE user_id = ?
    ORDER BY datetime(created_at) DESC, id DESC
  `).all(id);
  return {
    unread_count: rows.filter((row) => !row.read_at).length,
    notifications: rows.map(publicNotice),
  };
}

function markRead(db, userId, notificationId) {
  const ownerId = parseUserId(userId);
  const id = parseUserId(notificationId);
  if (!ownerId || !id) throw fail(404, 'Notification not found');
  const row = db.prepare('SELECT id, user_id, read_at FROM notifications WHERE id = ?').get(id);
  if (!row || Number(row.user_id) !== ownerId) throw fail(404, 'Notification not found');
  if (!row.read_at) {
    db.prepare(`
      UPDATE notifications SET read_at = CURRENT_TIMESTAMP
      WHERE id = ? AND user_id = ? AND read_at IS NULL
    `).run(id, ownerId);
  }
  const updated = db.prepare(`
    SELECT ${NOTICE_COLUMNS}
    FROM notifications WHERE id = ?
  `).get(id);
  return publicNotice(updated);
}

function markAllRead(db, userId) {
  const ownerId = parseUserId(userId);
  if (!ownerId) return { updated: 0 };
  const result = db.prepare(`
    UPDATE notifications SET read_at = CURRENT_TIMESTAMP
    WHERE user_id = ? AND read_at IS NULL
  `).run(ownerId);
  return { updated: result.changes };
}

function searchUsers(db, query) {
  const q = String(query || '').trim();
  if (!q) return [];
  if (q.length > 80) throw fail(400, 'Search is too long');
  const like = '%' + q.replace(/[%_]/g, '') + '%';
  return db.prepare(`
    SELECT id, username, email
    FROM users
    WHERE username LIKE ? COLLATE NOCASE OR email LIKE ? COLLATE NOCASE
    ORDER BY username COLLATE NOCASE, id ASC
    LIMIT 20
  `).all(like, like);
}

module.exports = {
  TITLE_MAX,
  BODY_MAX,
  ensureNotificationsTable,
  canSendNotification,
  validateNotificationInput,
  createNotification,
  createSystemNotification,
  listForUser,
  markRead,
  markAllRead,
  searchUsers,
  isSystemStoryLink,
  storyNoticeTarget,
  backfillStoryNoticeLinks,
};
