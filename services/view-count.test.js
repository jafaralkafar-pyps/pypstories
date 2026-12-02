/**
 * Run: node services/view-count.test.js
 */
const assert = require('assert');
const viewCount = require('./view-count');
const { shouldCountView } = viewCount;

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

function testSessionStaysUntouchedWhenNotCounted() {
  const session = {};
  const owner = viewCount.viewSessionPlan(comic, { id: 4, role: 'user' }, session);
  const staff = viewCount.viewSessionPlan(comic, { id: 8, role: 'admin' }, session);
  const draft = viewCount.viewSessionPlan({ id: 7, user_id: 4, status: 'draft' }, null, session);
  assert.strictEqual(owner.count, false);
  assert.strictEqual(staff.count, false);
  assert.strictEqual(draft.count, false);
  assert.ok(!Object.prototype.hasOwnProperty.call(session, 'viewedComicIds'));
  const anon = viewCount.viewSessionPlan(comic, null, session);
  assert.strictEqual(anon.count, true);
  assert.ok(!Object.prototype.hasOwnProperty.call(session, 'viewedComicIds'));
  console.log('PASS a view that is not counted does not need a session write');
}

testOncePerSession();
testOwnerAndStaff();
testSessionStaysUntouchedWhenNotCounted();
