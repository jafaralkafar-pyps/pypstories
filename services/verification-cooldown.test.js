/**
 * Run: node services/verification-cooldown.test.js
 */
const assert = require('assert');
const { resendCooldown } = require('./verification-cooldown');

const now = Date.parse('2026-12-02T12:00:00.000Z');

function testFreshSend() {
  assert.deepStrictEqual(resendCooldown(null, now), { allowed: true, retry_after_seconds: 0 });
}

function testInsideWindow() {
  const sent = new Date(now - 18 * 1000).toISOString();
  assert.deepStrictEqual(resendCooldown(sent, now), { allowed: false, retry_after_seconds: 42 });
}

function testAfterWindow() {
  const sent = new Date(now - 60 * 1000).toISOString();
  assert.deepStrictEqual(resendCooldown(sent, now), { allowed: true, retry_after_seconds: 0 });
}

testFreshSend();
testInsideWindow();
testAfterWindow();
console.log('PASS verification cooldown');
