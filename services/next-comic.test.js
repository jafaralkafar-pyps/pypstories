/**
 * Run: node services/next-comic.test.js
 * Does not load server.js or open data/cyoa.db.
 */
const assert = require('assert');
const Database = require('better-sqlite3');
const nextComic = require('./next-comic');

function buildDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE comics (
      id INTEGER PRIMARY KEY,
      user_id INTEGER,
      title TEXT,
      status TEXT
    );
  `);
  db.prepare('INSERT INTO comics (id, user_id, title, status) VALUES (?, ?, ?, ?)').run(1, 7, 'Part 1', 'published');
  db.prepare('INSERT INTO comics (id, user_id, title, status) VALUES (?, ?, ?, ?)').run(2, 7, 'Part 2', 'published');
  db.prepare('INSERT INTO comics (id, user_id, title, status) VALUES (?, ?, ?, ?)').run(3, 7, 'Draft part', 'draft');
  db.prepare('INSERT INTO comics (id, user_id, title, status) VALUES (?, ?, ?, ?)').run(4, 8, 'Other author', 'published');
  return db;
}

function testMigrationIsIdempotent() {
  const db = buildDb();
  assert.strictEqual(nextComic.ensureNextComicColumn(db), true);
  assert.strictEqual(nextComic.ensureNextComicColumn(db), false);
  const cols = db.prepare('PRAGMA table_info(comics)').all().map((col) => col.name);
  assert.ok(cols.includes('next_comic_id'));
}

function testValidation() {
  const db = buildDb();
  nextComic.ensureNextComicColumn(db);
  const story = db.prepare('SELECT * FROM comics WHERE id = 1').get();
  assert.deepStrictEqual(nextComic.validateNextComic(db, story, 2), { ok: true, value: 2 });
  assert.strictEqual(nextComic.validateNextComic(db, story, 1).ok, false);
  assert.strictEqual(nextComic.validateNextComic(db, story, 3).ok, false);
  assert.strictEqual(nextComic.validateNextComic(db, story, 4).ok, false);
  assert.strictEqual(nextComic.validateNextComic(db, story, 99).ok, false);
  assert.deepStrictEqual(nextComic.validateNextComic(db, story, null), { ok: true, value: null });
  assert.strictEqual(nextComic.parseNextComicId('').value, null);
  assert.ok(nextComic.parseNextComicId('nope').error);
}

function testPublishedLookupHidesDrafts() {
  const db = buildDb();
  nextComic.ensureNextComicColumn(db);
  db.prepare('UPDATE comics SET next_comic_id = 2 WHERE id = 1').run();
  const linked = db.prepare('SELECT * FROM comics WHERE id = 1').get();
  assert.deepStrictEqual(nextComic.publishedNextComic(db, linked), { id: 2, title: 'Part 2' });
  db.prepare("UPDATE comics SET status = 'draft' WHERE id = 2").run();
  assert.strictEqual(nextComic.publishedNextComic(db, db.prepare('SELECT * FROM comics WHERE id = 1').get()), null);
}

testMigrationIsIdempotent();
testValidation();
testPublishedLookupHidesDrafts();
console.log('PASS next-comic');
