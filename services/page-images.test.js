/**
 * Run: node services/page-images.test.js
 * In-memory database only. Does not open data/cyoa.db or load server.js.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const pageImages = require('./page-images');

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

function buildDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE comics (
      id INTEGER PRIMARY KEY,
      cover_image TEXT
    );
    CREATE TABLE pages (
      id INTEGER PRIMARY KEY,
      comic_id INTEGER,
      image_path TEXT
    );
    CREATE TABLE choices (
      id INTEGER PRIMARY KEY,
      from_page_id INTEGER,
      choice_image TEXT
    );
  `);
  db.prepare('INSERT INTO comics (id, cover_image) VALUES (1, NULL)').run();
  return db;
}

async function testMigrationAndMirror() {
  const db = buildDb();
  db.prepare('INSERT INTO pages (id, comic_id, image_path) VALUES (1, 1, ?)').run('/uploads/comics/1/a.png');
  db.prepare('INSERT INTO pages (id, comic_id, image_path) VALUES (2, 1, NULL)').run();
  db.prepare('INSERT INTO pages (id, comic_id, image_path) VALUES (3, 1, ?)').run('');
  pageImages.ensureTable(db);
  assert.strictEqual(pageImages.migratePageImages(db), 1);
  assert.strictEqual(pageImages.migratePageImages(db), 0);
  const rows = db.prepare('SELECT page_id, image_path, position FROM page_images').all();
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].page_id, 1);
  assert.strictEqual(rows[0].position, 0);

  db.prepare('INSERT INTO pages (id, comic_id, image_path) VALUES (11, 1, ?)').run('/uploads/comics/1/created.png');
  pageImages.appendImages(db, 11, [
    { image_path: '/uploads/comics/1/created.png', width: 800, height: 200 },
  ], { skipEnsure: true });
  assert.strictEqual(pageImages.listImagesForPages(db, [11]).get(11).length, 1);

  pageImages.appendImages(db, 1, [
    { image_path: '/uploads/comics/1/b.png', width: 800, height: 100 },
    { image_path: '/uploads/comics/1/c.png', width: 800, height: 120 },
  ]);
  let listed = pageImages.listImagesForPages(db, [1]).get(1);
  assert.deepStrictEqual(listed.map((item) => item.url), [
    '/uploads/comics/1/a.png',
    '/uploads/comics/1/b.png',
    '/uploads/comics/1/c.png',
  ]);
  assert.deepStrictEqual(listed.map((item) => item.position), [0, 1, 2]);
  assert.strictEqual(db.prepare('SELECT image_path FROM pages WHERE id = 1').get().image_path, '/uploads/comics/1/a.png');

  const ids = listed.map((item) => item.id);
  assert.deepStrictEqual(pageImages.reorderImages(db, 1, [ids[2], ids[0], ids[1]]), { ok: true, changed: true });
  assert.deepStrictEqual(pageImages.reorderImages(db, 1, [ids[2], ids[0], ids[1]]), { ok: true, changed: false });
  listed = pageImages.listImagesForPages(db, [1]).get(1);
  assert.deepStrictEqual(listed.map((item) => item.url), [
    '/uploads/comics/1/c.png',
    '/uploads/comics/1/a.png',
    '/uploads/comics/1/b.png',
  ]);
  assert.strictEqual(db.prepare('SELECT image_path FROM pages WHERE id = 1').get().image_path, '/uploads/comics/1/c.png');
  assert.deepStrictEqual(pageImages.reorderImages(db, 1, [ids[0]]), { ok: false, changed: false });
  assert.deepStrictEqual(pageImages.reorderImages(db, 1, [ids[0], ids[0], ids[1]]), { ok: false, changed: false });

  assert.deepStrictEqual(pageImages.setAltText(db, 1, listed[1].id, 'A doorway'), { found: true, changed: true });
  assert.deepStrictEqual(pageImages.setAltText(db, 1, listed[1].id, 'A doorway'), { found: true, changed: false });
  assert.deepStrictEqual(pageImages.setAltText(db, 1, 99999, 'Nope'), { found: false, changed: false });
  listed = pageImages.listImagesForPages(db, [1]).get(1);
  assert.strictEqual(listed[1].alt, 'A doorway');

  const removed = pageImages.removeImage(db, 1, listed[0].id);
  assert.strictEqual(removed, '/uploads/comics/1/c.png');
  listed = pageImages.listImagesForPages(db, [1]).get(1);
  assert.deepStrictEqual(listed.map((item) => item.position), [0, 1]);
  assert.strictEqual(db.prepare('SELECT image_path FROM pages WHERE id = 1').get().image_path, '/uploads/comics/1/a.png');

  pageImages.removeImage(db, 1, listed[0].id);
  pageImages.removeImage(db, 1, listed[1].id);
  assert.strictEqual(db.prepare('SELECT image_path FROM pages WHERE id = 1').get().image_path, null);
  assert.strictEqual(pageImages.listImagesForPages(db, [1]).get(1).length, 0);
  console.log('PASS migration is idempotent and positions stay contiguous');
}

function testReferences() {
  const db = buildDb();
  pageImages.ensureTable(db);
  db.prepare('INSERT INTO pages (id, comic_id, image_path) VALUES (4, 1, ?)').run('/uploads/comics/1/shared.png');
  pageImages.migratePageImages(db);
  db.prepare('INSERT INTO choices (id, from_page_id, choice_image) VALUES (1, 4, ?)').run('/uploads/comics/1/shared.png');
  db.prepare('UPDATE comics SET cover_image = ? WHERE id = 1').run('/uploads/comics/1/cover.png');
  const kept = pageImages.pathsStillReferenced(db, [
    '/uploads/comics/1/shared.png',
    '/uploads/comics/1/cover.png',
    '/uploads/comics/1/gone.png',
  ]);
  assert.deepStrictEqual(kept.sort(), ['/uploads/comics/1/cover.png', '/uploads/comics/1/shared.png']);
  console.log('PASS referenced files stay protected');
}

async function testBackfill() {
  const db = buildDb();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pyp-page-images-'));
  fs.mkdirSync(path.join(root, '1'), { recursive: true });
  fs.writeFileSync(path.join(root, '1', 'sized.png'), png(800, 640));
  db.prepare('INSERT INTO pages (id, comic_id, image_path) VALUES (8, 1, ?)').run('/uploads/comics/1/sized.png');
  db.prepare('INSERT INTO pages (id, comic_id, image_path) VALUES (9, 1, ?)').run('/uploads/comics/1/missing.png');
  pageImages.migratePageImages(db);
  try {
    const summary = await pageImages.backfillDimensions(db, root, { batchSize: 1 });
    assert.strictEqual(summary.filled, 1);
    assert.strictEqual(summary.skipped, 1);
    const sized = db.prepare('SELECT width, height FROM page_images WHERE page_id = 8').get();
    assert.strictEqual(sized.width, 800);
    assert.strictEqual(sized.height, 640);
    const missing = db.prepare('SELECT width, height FROM page_images WHERE page_id = 9').get();
    assert.strictEqual(missing.width, null);
    assert.strictEqual(missing.height, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log('PASS dimension backfill fills readable files and leaves missing files empty');
}

function testAttach() {
  const db = buildDb();
  pageImages.ensureTable(db);
  db.prepare('INSERT INTO pages (id, comic_id, image_path) VALUES (5, 1, ?)').run('/uploads/comics/1/one.png');
  pageImages.migratePageImages(db);
  const attached = pageImages.attachImagesToPages(db, [
    { id: 5, image_path: '/uploads/comics/1/one.png' },
    { id: 6, image_path: null },
  ]);
  assert.strictEqual(attached[0].images.length, 1);
  assert.strictEqual(attached[0].images[0].url, '/uploads/comics/1/one.png');
  assert.deepStrictEqual(attached[1].images, []);
  console.log('PASS attached images follow page order');
}

(async function main() {
  await testMigrationAndMirror();
  testReferences();
  await testBackfill();
  testAttach();
  assert.strictEqual(pageImages.MAX_IMAGES_PER_PAGE, 40);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
