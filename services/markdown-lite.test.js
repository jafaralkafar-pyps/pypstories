/**
 * Run: node services/markdown-lite.test.js
 */
const assert = require('assert');
const markdown = require('../public/js/markdown-lite');

function testBoldAndItalic() {
  const html = markdown.render('**This is a text based story** and *slanted* and _underscored_');
  assert.ok(html.includes('<strong>This is a text based story</strong>'), html);
  assert.ok(html.includes('<em>slanted</em>'), html);
  assert.ok(html.includes('<em>underscored</em>'), html);
  assert.ok(!html.includes('**'), html);
}

function testLineBreaks() {
  const html = markdown.render('First line\nSecond line\n\nNext paragraph');
  assert.strictEqual(html, 'First line<br>Second line<br><br>Next paragraph');
}

function testEscapesHtml() {
  const html = markdown.render('Hello <script>alert(1)</script> and <img src=x onerror=alert(1)>');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), html);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), html);
  assert.ok(!html.includes('<script>'), html);
  assert.ok(!html.includes('<img'), html);
}

function testNoLinksOrHeadings() {
  const html = markdown.render('# Title\n[click](https://example.com)\n![pic](https://example.com/a.png)');
  assert.ok(html.includes('# Title'), html);
  assert.ok(html.includes('[click](https://example.com)'), html);
  assert.ok(html.includes('![pic](https://example.com/a.png)'), html);
  assert.ok(!/<a\b/i.test(html), html);
  assert.ok(!/<h[1-6]\b/i.test(html), html);
  assert.ok(!/<img\b/i.test(html), html);
}

function testStripMarkdown() {
  const plain = markdown.stripMarkdown('**Bold** and *slanted*\n_more_');
  assert.strictEqual(plain, 'Bold and slanted\nmore');
  assert.ok(!plain.includes('**'));
  assert.ok(!plain.includes('*slanted*'));
}

testBoldAndItalic();
testLineBreaks();
testEscapesHtml();
testNoLinksOrHeadings();
testStripMarkdown();
console.log('PASS markdown-lite');
