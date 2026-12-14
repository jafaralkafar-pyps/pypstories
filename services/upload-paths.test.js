/**
 * Run: node services/upload-paths.test.js
 * Temp folders only. Does not open data/cyoa.db or load server.js.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const uploadPaths = require('./upload-paths');

function testUrlShape() {
  assert.deepStrictEqual(uploadPaths.normalizeChoiceImageUrl(null, 4), { ok: true, url: null });
  assert.deepStrictEqual(uploadPaths.normalizeChoiceImageUrl('', 4), { ok: true, url: null });
  assert.strictEqual(uploadPaths.normalizeChoiceImageUrl('/uploads/comics/4/page.png', 4).ok, true);
  const bad = [
    '/uploads/../uploads-evil/c.txt',
    '/uploads/comics/4/../5/page.png',
    '/uploads/%2e%2e/%2e%2e/uploads-evil/c.txt',
    '/uploads/comics/4/%2e%2e%2fsecret.png',
    'https://example.com/uploads/comics/4/page.png',
    '/uploads/comics/4/page.png?x=1',
    '/uploads/comics/4/page.png#x',
    '/uploads/comics/4/page\\name.png',
    '/uploads/comics/9/page.png',
    '/uploads/comics/4/nested/page.png',
    'C:\\uploads\\comics\\4\\page.png',
  ];
  bad.forEach((value) => {
    const result = uploadPaths.normalizeChoiceImageUrl(value, 4);
    assert.strictEqual(result.ok, false, value);
    assert.strictEqual(result.error, uploadPaths.CHOICE_IMAGE_ERROR);
  });
  console.log('PASS choice image URLs stay inside this comic');
}

function testContainment() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pyp-upload-paths-'));
  const comics = path.join(root, 'uploads', 'comics');
  const comic = path.join(comics, '4');
  const other = path.join(comics, '9');
  const sibling = path.join(root, 'uploads-evil');
  fs.mkdirSync(comic, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  fs.writeFileSync(path.join(comic, 'page.png'), 'ok');
  fs.writeFileSync(path.join(other, 'orphan.png'), 'other');
  fs.writeFileSync(path.join(sibling, 'c.txt'), 'canary');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pyp-upload-outside-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  const link = path.join(comic, 'link.png');
  let linked = false;
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), link, 'file');
    linked = true;
  } catch (err) {
    fs.symlinkSync(outside, path.join(comic, 'escape'), 'junction');
  }
  try {
    const good = uploadPaths.resolveComicUpload(comics, 4, '/uploads/comics/4/page.png');
    assert.ok(good);
    assert.strictEqual(path.basename(good), 'page.png');
    assert.strictEqual(uploadPaths.resolveComicUpload(comics, 4, '/uploads/comics/9/orphan.png'), null);
    assert.strictEqual(uploadPaths.resolveComicUpload(comics, 4, '/uploads/../uploads-evil/c.txt'), null);
    assert.strictEqual(uploadPaths.resolveContainedFile(comic, path.join(sibling, 'c.txt')), null);
    assert.strictEqual(uploadPaths.resolveContainedFile(path.join(root, 'uploads'), path.join(sibling, 'c.txt')), null);
    if (linked) {
      assert.strictEqual(uploadPaths.resolveContainedFile(comic, link), null);
    } else {
      assert.strictEqual(uploadPaths.resolveContainedFile(comic, path.join(comic, 'escape', 'secret.txt')), null);
    }
    assert.strictEqual(uploadPaths.resolveContainedFile(comic, path.resolve(comic, '..', '..', '..', 'canary-root.txt')), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
  console.log('PASS containment rejects siblings, other comics, and outside links');
}

testUrlShape();
testContainment();
