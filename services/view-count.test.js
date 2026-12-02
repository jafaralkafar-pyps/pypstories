/**
 * Run: node services/view-count.test.js
 */
const assert = require('assert');
const { shouldCountView } = require('./view-count');

const comic = { id: 7, user_id: 4, status: 'published' };

function testOncePerSession() {
  assert.strictEqual(shouldCountView(comic, null, []), true);
  assert.strictEqual(shouldCountView(comic, { id: 9, role: 'user' }, []), true);
  assert.strictEqual(shouldCountView(comic, { id: 9, role: 'user' }, [7]), false);
  assert.strictEqual(shouldCountView(comic, null, ['7']), false);
  console.log('PASS a published story counts once per session');
}

function testOwnerAndStaff() {
  assert.strictEqual(shouldCountView(comic, { id: 4, role: 'user' }, []), false);
  assert.strictEqual(shouldCountView(comic, { id: 8, role: 'admin' }, []), false);
  assert.strictEqual(shouldCountView(comic, { id: 8, role: 'editor' }, []), false);
  assert.strictEqual(shouldCountView({ id: 7, user_id: 4, status: 'draft' }, null, []), false);
  console.log('PASS owners, staff, and unpublished stories are not counted');
}

testOncePerSession();
testOwnerAndStaff();
