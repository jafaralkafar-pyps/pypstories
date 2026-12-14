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

function testLegacyChoiceImage() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pyp-legacy-choice-'));
  const comics = path.join(root, 'uploads', 'comics');
  const comic = path.join(comics, '4');
  const other = path.join(comics, '9');
  fs.mkdirSync(comic, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  const legacy = '/uploads/comics/4/my file (1).png';
  fs.writeFileSync(path.join(comic, 'my file (1).png'), 'legacy');
  fs.writeFileSync(path.join(other, 'other file.png'), 'other');
  const stored = [legacy];
  const accepted = uploadPaths.acceptLegacyChoiceImage(legacy, 4, stored, comics);
  assert.strictEqual(accepted.ok, true);
  assert.strictEqual(accepted.url, legacy);
  assert.strictEqual(uploadPaths.normalizeChoiceImageUrl(legacy, 4).ok, false);

  const rejected = [
    '/uploads/comics/4/my file (1).png',
    '/uploads/../uploads-evil/c.txt',
    '/uploads/comics/4/../9/other file.png',
    '/uploads/comics/4/%2e%2e%2fsecret.png',
    '/uploads/comics/4/page\\name.png',
    '/uploads/comics/4/page.png\0',
    '/uploads/comics/9/other file.png',
    'https://example.com/uploads/comics/4/my file (1).png',
    'javascript:alert(1)',
    '/uploads/comics/4/quote".png',
    '/uploads/comics/4/not stored (2).png',
  ];
  fs.writeFileSync(path.join(comic, 'not stored (2).png'), 'other');
  rejected.forEach((value) => {
    const storedForCase = value === legacy ? [] : stored;
    const result = uploadPaths.acceptLegacyChoiceImage(value, 4, storedForCase, comics);
    assert.strictEqual(result.ok, false, value);
  });
  [
    '/uploads/../uploads-evil/c.txt',
    '/uploads/comics/4/%2e%2e%2fsecret.png',
    '/uploads/comics/9/other file.png',
    'javascript:alert(1)',
    '/uploads/comics/4/quote".png',
  ].forEach((value) => {
    const result = uploadPaths.acceptLegacyChoiceImage(value, 4, [value], comics);
    assert.strictEqual(result.ok, false, 'stored ' + value);
  });
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pyp-legacy-outside-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  const linkName = 'link file.png';
  const linkPath = path.join(comic, linkName);
  let linked = false;
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), linkPath, 'file');
    linked = true;
  } catch (err) {
    linked = false;
  }
  if (linked) {
    const linkUrl = '/uploads/comics/4/' + linkName;
    assert.strictEqual(uploadPaths.acceptLegacyChoiceImage(linkUrl, 4, [linkUrl], comics).ok, false);
  }
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
  console.log('PASS legacy choice images stay exact and contained');
}

testUrlShape();
testContainment();
testLegacyChoiceImage();
