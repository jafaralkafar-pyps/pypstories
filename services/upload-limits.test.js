/**
 * Run: node services/upload-limits.test.js
 */
const assert = require('assert');
const uploads = require('../public/js/upload-limits');

const limits = uploads.FALLBACK;
const MB = 1024 * 1024;

function file(name, type, size) {
  return { name: name, type: type, size: size };
}

function testHints() {
  assert.strictEqual(uploads.eachHint(limits), 'JPEG, PNG, WebP or GIF · up to 25 MB each');
  assert.strictEqual(uploads.batchHint(limits), 'JPEG, PNG, WebP or GIF · up to 25 images, 100 MB total per batch');
  assert.strictEqual(uploads.acceptValue(limits), 'image/jpeg,image/png,image/webp,image/gif');
}

function testRejectsTypeAndSize() {
  assert.ok(uploads.fileProblem(file('notes.txt', 'text/plain', 10), limits).includes('not a JPEG'));
  assert.ok(uploads.fileProblem(file('photo.jpg', 'image/png', 10), limits).includes('not a JPEG'));
  assert.ok(uploads.fileProblem(file('photo.bmp', 'image/bmp', 10), limits).includes('not a JPEG'));
  assert.strictEqual(uploads.fileProblem(file('photo.jpg', 'image/jpeg', 25 * MB), limits), '');
  assert.ok(uploads.fileProblem(file('photo.png', 'image/png', 25 * MB + 1), limits).includes('over 25 MB'));
  assert.strictEqual(uploads.fileProblem(file('anim.gif', '', 100), limits), '');
}

function testBatch() {
  const existing = [
    file('a.png', 'image/png', 25 * MB),
    file('b.png', 'image/png', 25 * MB),
    file('c.png', 'image/png', 25 * MB),
  ];
  const result = uploads.selectFiles(existing, [
    file('d.webp', 'image/webp', 20 * MB),
    file('e.gif', 'image/gif', 10 * MB),
    file('f.txt', 'text/plain', 10),
  ], limits);
  assert.strictEqual(result.accepted.length, 1);
  assert.strictEqual(result.accepted[0].name, 'd.webp');
  assert.ok(result.messages.some((message) => message.includes('over 100 MB')));
  assert.ok(result.messages.some((message) => message.includes('not a JPEG')));
}

function testFileCap() {
  const existing = [];
  for (let i = 0; i < 25; i++) existing.push(file('p' + i + '.png', 'image/png', 100));
  const result = uploads.selectFiles(existing, [file('extra.jpeg', 'image/jpeg', 100)], limits);
  assert.strictEqual(result.accepted.length, 0);
  assert.ok(result.messages[0].includes('25 images'));
}

function testApiOverridesFallback() {
  const rules = uploads.normalize({ max_mb: 8, formats: ['image/png'] });
  assert.strictEqual(rules.max_mb, 8);
  assert.strictEqual(uploads.eachHint(rules), 'JPEG, PNG, WebP or GIF · up to 8 MB each');
  assert.ok(uploads.fileProblem(file('a.png', 'image/png', 9 * MB), rules).includes('over 8 MB'));
}

function testOnePageMode() {
  const files = [];
  for (let i = 1; i <= 30; i++) files.push(file('p' + i + '.png', 'image/png', 5 * MB));
  const one = uploads.selectFiles([], files, limits, { mode: 'one' });
  assert.strictEqual(one.accepted.length, 30);
  assert.strictEqual(one.messages.length, 0);
  const forty = one.accepted.concat([]);
  while (forty.length < 40) forty.push(file('extra' + forty.length + '.png', 'image/png', 100));
  const tooMany = uploads.selectFiles(forty, [file('p41.png', 'image/png', 100)], limits, { mode: 'one' });
  assert.strictEqual(tooMany.accepted.length, 0);
  assert.ok(tooMany.messages[0].includes('at most 40 images'));
  const batchOf41 = [];
  for (let i = 1; i <= 41; i++) batchOf41.push(file('n' + i + '.png', 'image/png', 100));
  const blocked = uploads.selectFiles([], batchOf41, limits, { mode: 'one' });
  assert.strictEqual(blocked.accepted.length, 0);
  assert.ok(blocked.messages[0].includes('at most 40 images'));
  const small = [];
  for (let i = 1; i <= 30; i++) small.push(file('s' + i + '.png', 'image/png', 100));
  const each = uploads.selectFiles([], small, limits, { mode: 'each' });
  assert.strictEqual(each.accepted.length, 25);
  assert.ok(each.messages[0].includes('25 images'));
  const heavyFiles = [];
  for (let i = 0; i < 12; i++) heavyFiles.push(file('h' + i + '.png', 'image/png', 10 * MB));
  const heavy = uploads.selectFiles([], heavyFiles, limits, { mode: 'one' });
  assert.strictEqual(heavy.accepted.length, 12);
  const heavyEach = uploads.selectFiles([], heavyFiles, limits, { mode: 'each' });
  assert.ok(heavyEach.accepted.length < 12);
  assert.ok(heavyEach.messages.some((message) => message.includes('over 100 MB')));
}

testOnePageMode();
testHints();
testRejectsTypeAndSize();
testBatch();
testFileCap();
testApiOverridesFallback();
console.log('PASS upload-limits');
