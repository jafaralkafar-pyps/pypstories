/**
 * Run: node services/mail-escape.test.js
 * Does not send mail and does not load server.js.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { escapeHtml, subjectText } = require('./mail');

function testEscape() {
  assert.strictEqual(escapeHtml(`A & B <tag> "q" 'z'`), 'A &amp; B &lt;tag&gt; &quot;q&quot; &#39;z&#39;');
  assert.strictEqual(escapeHtml(null), '');
  assert.strictEqual(subjectText('Line\r\nTwo\tThree'), 'Line Two Three');
  assert.strictEqual(subjectText('  Tom & Jerry  '), 'Tom & Jerry');
  console.log('PASS mail text is escaped for HTML and flattened for subjects');
}

function testApprovalCopy() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(src.includes('To make it live, go to <strong>My Stories</strong>, find this story\'s card, and click <strong>Publish</strong>.'));
  assert.ok(!src.includes('publish it from your editor'));
  assert.ok(src.includes('escapeHtml(comicTitle)'));
  assert.ok(src.includes('subjectText(comicTitle)'));
  console.log('PASS approval email points at My Stories Publish');
}

testEscape();
testApprovalCopy();
