/**
 * In-site notices. Run: node services/notifications.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const notices = require('./notifications');

function baseDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT,
      email TEXT,
      role TEXT DEFAULT 'user'
    );
  `);
  db.prepare(`INSERT INTO users (id, username, email, role) VALUES (1, 'Admin', 'admin@example.com', 'admin')`).run();
  db.prepare(`INSERT INTO users (id, username, email, role) VALUES (2, 'Reader', 'reader@example.com', 'user')`).run();
  db.prepare(`INSERT INTO users (id, username, email, role) VALUES (3, 'Editor', 'editor@example.com', 'editor')`).run();
  notices.ensureNotificationsTable(db);
  return db;
}

function send(db, actor, extra) {
  return notices.createNotification(db, actor, Object.assign({
    user_id: 2,
    title: 'Hello',
    body: 'A notice',
  }, extra || {}));
}

function testSchema() {
  const db = baseDb();
  const cols = db.prepare('PRAGMA table_info(notifications)').all().map((col) => col.name);
  ['id', 'user_id', 'title', 'body', 'link_url', 'comic_id', 'created_at', 'read_at'].forEach((name) => {
    assert.ok(cols.includes(name), name);
  });
  const index = db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_notifications_user_read'
  `).get();
  assert.ok(index);
  send(db, { id: 1, role: 'admin' });
  notices.ensureNotificationsTable(db);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, 1);
  console.log('PASS notifications table is created with a user/read index');
}

function testAdminOnlyAndValidation() {
  const db = baseDb();
  const admin = { id: 1, role: 'admin' };
  assert.strictEqual(notices.canSendNotification(admin), true);
  assert.strictEqual(notices.canSendNotification({ id: 2, role: 'user' }), false);
  assert.strictEqual(notices.canSendNotification({ id: 3, role: 'editor' }), false);
  assert.strictEqual(notices.canSendNotification(null), false);

  assert.throws(() => send(db, { id: 2, role: 'user' }), (err) => err.status === 403);
  assert.throws(() => send(db, { id: 3, role: 'editor' }), (err) => err.status === 403);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, 0);

  assert.throws(() => send(db, admin, { user_id: 99 }), (err) => err.status === 400);
  assert.throws(() => send(db, admin, { title: '' }), (err) => err.status === 400);
  assert.throws(() => send(db, admin, { title: 'x'.repeat(notices.TITLE_MAX + 1) }), (err) => err.status === 400 && /120/.test(err.message));
  assert.throws(() => send(db, admin, { body: 'y'.repeat(notices.BODY_MAX + 1) }), (err) => err.status === 400 && /1000/.test(err.message));
  assert.throws(() => send(db, admin, { link_url: 'http://example.com/a' }), (err) => err.status === 400);
  assert.throws(() => send(db, admin, { link_url: 'javascript:alert(1)' }), (err) => err.status === 400);
  assert.throws(() => send(db, admin, { link_url: 'https://user:pass@example.com/a' }), (err) => err.status === 400);

  const exact = send(db, admin, {
    title: 't'.repeat(notices.TITLE_MAX),
    body: 'b'.repeat(notices.BODY_MAX),
    link_url: ' https://example.com/path ',
  });
  assert.strictEqual(exact.title.length, 120);
  assert.strictEqual(exact.body.length, 1000);
  assert.strictEqual(exact.link_url, 'https://example.com/path');
  assert.strictEqual(exact.unread, true);

  const noLink = send(db, admin, { link_url: '   ' });
  assert.strictEqual(noLink.link_url, null);

  const found = notices.searchUsers(db, 'read');
  assert.deepStrictEqual(found.map((user) => user.id), [2]);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(found[0], 'password_hash'), false);
  console.log('PASS only an admin can send, and title, body, and https links are checked');
}

function testOwnRowsOnly() {
  const db = baseDb();
  const admin = { id: 1, role: 'admin' };
  const mine = send(db, admin, { user_id: 2, title: 'For reader' });
  const other = send(db, admin, { user_id: 3, title: 'For editor' });

  const readerList = notices.listForUser(db, 2);
  assert.strictEqual(readerList.unread_count, 1);
  assert.deepStrictEqual(readerList.notifications.map((row) => row.id), [mine.id]);
  assert.strictEqual(readerList.notifications[0].unread, true);

  assert.throws(() => notices.markRead(db, 2, other.id), (err) => err.status === 404);
  assert.strictEqual(db.prepare('SELECT read_at FROM notifications WHERE id = ?').get(other.id).read_at, null);

  const marked = notices.markRead(db, 2, mine.id);
  assert.strictEqual(marked.unread, false);
  assert.ok(marked.read_at);
  assert.strictEqual(notices.listForUser(db, 2).unread_count, 0);

  send(db, admin, { user_id: 2, title: 'Second' });
  send(db, admin, { user_id: 3, title: 'Stay unread' });
  const updated = notices.markAllRead(db, 2);
  assert.strictEqual(updated.updated, 1);
  assert.strictEqual(notices.listForUser(db, 2).unread_count, 0);
  assert.strictEqual(notices.listForUser(db, 3).unread_count, 2);
  assert.throws(() => notices.markRead(db, 2, 'nope'), (err) => err.status === 404);
  console.log('PASS a user can only list and mark their own notices');
}

function testPlainTextRendering() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'notices.js'), 'utf8');
  assert.ok(!src.includes('innerHTML'));
  assert.ok(!src.includes('insertAdjacentHTML'));
  assert.ok(src.includes('textContent'));
  assert.ok(src.includes('noopener noreferrer'));
  assert.ok(src.includes('_blank'));

  function make(tag) {
    return {
      tag,
      className: '',
      textContent: '',
      href: '',
      rel: '',
      target: '',
      type: '',
      children: [],
      listeners: {},
      appendChild(child) { this.children.push(child); return child; },
      addEventListener(name, fn) { this.listeners[name] = fn; },
      closest(sel) { return this.tag === sel ? this : null; },
    };
  }
  global.document = { createElement: make };
  const ui = require('../public/js/notices.js');
  const hostile = '<script>alert(1)</script><img src=x onerror=alert(1)>';
  let read = 0;
  let dismissed = 0;
  const card = ui.renderNotice({
    id: 1,
    title: hostile,
    body: hostile,
    link_url: 'https://example.com/a?x=1',
    created_at: '2026-10-01 12:00:00',
    unread: true,
  }, {
    onRead: () => { read += 1; },
    onDismiss: () => { dismissed += 1; },
  });
  assert.strictEqual(card.children[0].textContent, hostile);
  assert.strictEqual(card.children[1].textContent, hostile);
  const link = card.children.find((child) => child.tag === 'a');
  assert.ok(link);
  assert.strictEqual(link.href, 'https://example.com/a?x=1');
  assert.strictEqual(link.rel, 'noopener noreferrer');
  assert.strictEqual(link.target, '_blank');
  assert.strictEqual(link.textContent, 'https://example.com/a?x=1');
  assert.ok(!card.children.some((child) => child.tag === 'script' || child.tag === 'img'));
  const button = card.children.find((child) => child.tag === 'button');
  assert.strictEqual(button.textContent, 'Mark read');
  button.listeners.click();
  assert.strictEqual(read, 1);
  assert.strictEqual(dismissed, 0);

  const plain = ui.renderNotice({
    title: 'T',
    body: 'B',
    link_url: 'http://example.com',
    unread: false,
  }, { onDismiss: () => { dismissed += 1; } });
  assert.ok(!plain.children.some((child) => child.tag === 'a'));
  const dismiss = plain.children.find((child) => child.tag === 'button');
  assert.strictEqual(dismiss.textContent, 'Dismiss');
  dismiss.listeners.click();
  assert.strictEqual(dismissed, 1);
  assert.strictEqual(ui.isHttpsLink('javascript:alert(1)'), false);
  assert.strictEqual(ui.isHttpsLink('https://user:pass@example.com/a'), false);

  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const start = app.indexOf('function placeAccountNotice');
  const end = app.indexOf('function closeNavUserMenu');
  assert.ok(start > 0 && end > start);
  const accountUi = app.slice(start, end);
  assert.ok(!accountUi.includes('innerHTML'));
  assert.ok(accountUi.includes('textContent'));
  assert.ok(!src.includes('onclick='));

  const rejected = [
    'javascript:alert(1)',
    '//evil',
    '/\\evil',
    '/story/../admin',
    '/story/1/%2e%2e/admin',
    '/my-stories?comic=0',
  ];
  rejected.forEach((href) => {
    assert.strictEqual(ui.isSystemPath(href), false, href);
    const card = ui.renderNotice({ title: 'T', body: 'B', link_url: href, unread: true }, {});
    assert.ok(!card.children.some((child) => child.tag === 'a'), href);
  });
  assert.strictEqual(ui.isSystemPath('https://evil.example'), false);
  const externalEvil = ui.renderNotice({
    title: 'T',
    body: 'B',
    link_url: 'https://evil.example',
    unread: true,
  }, {});
  const evilLink = externalEvil.children.find((child) => child.tag === 'a');
  assert.ok(evilLink);
  assert.strictEqual(evilLink.textContent, 'https://evil.example');
  assert.strictEqual(evilLink.target, '_blank');
  assert.notStrictEqual(evilLink.textContent, 'View story');
  assert.notStrictEqual(evilLink.textContent, 'Open in My Stories');

  let opened = '';
  let reads = 0;
  const mine = ui.renderNotice({
    title: 'Your story was approved',
    body: 'Open it',
    link_url: '/my-stories?comic=13',
    unread: true,
  }, {
    onRead: () => { reads += 1; },
    onOpen: (href) => { opened = href; },
  });
  const myLink = mine.children.find((child) => child.tag === 'a');
  assert.strictEqual(myLink.href, '/my-stories?comic=13');
  assert.strictEqual(myLink.textContent, 'Open in My Stories');
  assert.strictEqual(myLink.target, '');
  myLink.listeners.click({ preventDefault() {}, stopPropagation() {} });
  assert.strictEqual(reads, 1);
  assert.strictEqual(opened, '/my-stories?comic=13');

  opened = '';
  const story = ui.renderNotice({
    title: '"Demo" is live',
    body: 'Live',
    link_url: '/story/4/demo',
    unread: false,
  }, { onOpen: (href) => { opened = href; } });
  const storyLink = story.children.find((child) => child.tag === 'a');
  assert.strictEqual(storyLink.textContent, 'View story');
  storyLink.listeners.click({ preventDefault() {}, stopPropagation() {} });
  assert.strictEqual(opened, '/story/4/demo');

  opened = '';
  const mark = ui.renderNotice({
    title: 'T',
    body: 'B',
    link_url: '/my-stories?comic=8',
    unread: true,
  }, {
    onRead: () => { reads += 1; },
    onOpen: (href) => { opened = href; },
  });
  mark.children.find((child) => child.tag === 'button').listeners.click({ stopPropagation() {} });
  assert.strictEqual(opened, '');
  console.log('PASS notices render as plain text with https links only');
}

function testSystemNotification() {
  const db = baseDb();
  assert.throws(
    () => notices.createSystemNotification(db, 2, { title: '', body: 'Hello' }),
    (err) => err.status === 400
  );
  assert.throws(
    () => notices.createSystemNotification(db, 99, { title: 'Hi', body: 'There' }),
    (err) => err.status === 400
  );
  assert.throws(
    () => notices.createSystemNotification(db, 2, { title: 'x'.repeat(notices.TITLE_MAX + 1), body: 'There' }),
    (err) => err.status === 400
  );
  const row = notices.createSystemNotification(db, 2, {
    title: 'Your story was approved',
    body: '"Demo" passed review. Go to My Stories and click Publish to make it live.',
    link_url: 'https://example.com/should-not-stick',
    comic_id: 4,
  });
  assert.strictEqual(row.user_id, 2);
  assert.strictEqual(row.link_url, null);
  assert.strictEqual(row.comic_id, null);
  assert.strictEqual(row.unread, true);
  assert.strictEqual(row.title, 'Your story was approved');
  const listed = notices.listForUser(db, 2);
  assert.strictEqual(listed.unread_count, 1);
  assert.strictEqual(listed.notifications[0].id, row.id);

  const plain = notices.createSystemNotification(db, 2, {
    title: 'No story',
    body: 'Still a notice',
  });
  assert.strictEqual(plain.link_url, null);
  assert.strictEqual(plain.comic_id, null);

  const rejected = [
    'javascript:alert(1)',
    'https://evil.example/story',
    '//evil',
    '/\\evil',
    '/story/../admin',
  ];
  rejected.forEach((href) => {
    assert.strictEqual(notices.isSystemStoryLink(href), false, href);
    const saved = notices.createSystemNotification(db, 2, {
      title: 'Rejected',
      body: 'No link',
      link_url: href,
      comic_id: 4,
    });
    assert.strictEqual(saved.link_url, null, href);
    assert.strictEqual(saved.comic_id, null, href);
  });

  const approved = notices.storyNoticeTarget('approved', { id: 4, title: 'Demo' });
  assert.deepStrictEqual(approved, { comicId: 4, linkUrl: '/my-stories?comic=4' });
  const published = notices.storyNoticeTarget('published', { id: 4, title: 'Demo Path' });
  assert.strictEqual(published.linkUrl, '/story/4/demo-path');
  const saved = notices.createSystemNotification(db, 2, {
    title: '"Demo Path" is live',
    body: 'Readers can now find it on Browse and at your share link.',
    comic_id: published.comicId,
    link_url: published.linkUrl,
  });
  assert.strictEqual(saved.link_url, '/story/4/demo-path');
  assert.strictEqual(saved.comic_id, 4);

  const mismatched = notices.createSystemNotification(db, 2, {
    title: 'Mismatch',
    body: 'Wrong story',
    comic_id: 9,
    link_url: '/my-stories?comic=4',
  });
  assert.strictEqual(mismatched.link_url, null);
  assert.strictEqual(mismatched.comic_id, null);
  console.log('PASS system notices set a validated relative link only');
}

function testBackfill() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT,
      email TEXT
    );
    CREATE TABLE comics (
      id INTEGER PRIMARY KEY,
      user_id INTEGER,
      title TEXT
    );
    CREATE TABLE notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      link_url TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      read_at TEXT
    );
  `);
  db.prepare('INSERT INTO users (id, username, email) VALUES (2, ?, ?)').run('Reader', 'reader@example.com');
  db.prepare('INSERT INTO comics (id, user_id, title) VALUES (4, 2, ?)').run('Demo');
  db.prepare('INSERT INTO comics (id, user_id, title) VALUES (5, 2, ?)').run('Twin');
  db.prepare('INSERT INTO comics (id, user_id, title) VALUES (6, 2, ?)').run('Twin');
  db.prepare('INSERT INTO comics (id, user_id, title) VALUES (7, 2, ?)').run('Live One');
  const insert = db.prepare('INSERT INTO notifications (user_id, title, body, link_url) VALUES (2, ?, ?, ?)');
  insert.run(
    'Your story was approved',
    '"Demo" passed review. Go to My Stories and click Publish to make it live.',
    null
  );
  insert.run('Changes requested for "Twin"', 'Update the story and submit it for review again.', null);
  insert.run('"Live One" is live', 'Readers can now find it on Browse and at your share link.', null);
  insert.run('"Live One" was sent back', 'Update the story and submit it for review again.', null);
  insert.run('Admin note', 'Leave this https link alone.', 'https://example.com/admin');
  insert.run('Hello', 'Not a story template', null);

  db.exec('ALTER TABLE notifications ADD COLUMN comic_id INTEGER');
  assert.strictEqual(notices.backfillStoryNoticeLinks(db), 3);
  assert.strictEqual(notices.backfillStoryNoticeLinks(db), 0);
  notices.ensureNotificationsTable(db);
  const rows = db.prepare('SELECT title, link_url, comic_id FROM notifications ORDER BY id').all();
  assert.strictEqual(rows[0].link_url, '/my-stories?comic=4');
  assert.strictEqual(rows[0].comic_id, 4);
  assert.strictEqual(rows[1].link_url, null);
  assert.strictEqual(rows[1].comic_id, null);
  assert.strictEqual(rows[2].link_url, '/story/7/live-one');
  assert.strictEqual(rows[2].comic_id, 7);
  assert.strictEqual(rows[3].link_url, '/my-stories?comic=7');
  assert.strictEqual(rows[3].comic_id, 7);
  assert.strictEqual(rows[4].link_url, 'https://example.com/admin');
  assert.strictEqual(rows[4].comic_id, null);
  assert.strictEqual(rows[5].link_url, null);
  console.log('PASS story notices backfill once and skip ambiguous titles');
}

function testNoEmail() {
  const src = fs.readFileSync(path.join(__dirname, 'notifications.js'), 'utf8');
  assert.ok(!/nodemailer|sendMail|mailto:/i.test(src));
  console.log('PASS notice service does not send email');
}

function main() {
  testSchema();
  testAdminOnlyAndValidation();
  testOwnRowsOnly();
  testPlainTextRendering();
  testSystemNotification();
  testBackfill();
  testNoEmail();
  console.log('ALL PASS');
}

main();
