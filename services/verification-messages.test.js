/**
 * Run: node services/verification-messages.test.js
 */
const assert = require('assert');
const messages = require('./verification-messages');

const NOW = Date.parse('2026-12-02T12:00:00.000Z');

function testRegisterResult() {
  const sent = messages.registerResult('Reader@Example.com', true);
  assert.strictEqual(sent.success, true);
  assert.strictEqual(sent.email_sent, true);
  assert.strictEqual(sent.email, 'reader@example.com');
  assert.strictEqual(sent.requiresVerification, true);
  assert.ok(/check your email/i.test(sent.message));
  assert.ok(!/could not send/i.test(sent.message));

  const failed = messages.registerResult('Reader@Example.com', false);
  assert.strictEqual(failed.success, true);
  assert.strictEqual(failed.email_sent, false);
  assert.strictEqual(failed.email, 'reader@example.com');
  assert.ok(/could not send the verification email/i.test(failed.message));
  assert.ok(/resend/i.test(failed.message));
  assert.ok(!/^sent\./i.test(failed.message));
  console.log('PASS register tells the client whether the verification email was sent');
}

function sameBody(a, b) {
  assert.deepStrictEqual(a.body, b.body);
  assert.strictEqual(a.status, 200);
  assert.strictEqual(a.body.success, true);
  assert.ok(!Object.prototype.hasOwnProperty.call(a.body, 'retry_after_seconds'));
  assert.strictEqual(a.body.message, messages.RESEND_MESSAGE);
}

function testResendUniform() {
  const unknown = messages.planResend(null, NOW);
  const verified = messages.planResend({ email_verified: 1, verification_sent_at: null }, NOW);
  const cooling = messages.planResend({
    email_verified: 0,
    verification_sent_at: new Date(NOW - 18 * 1000).toISOString(),
  }, NOW);
  const ready = messages.planResend({ email_verified: 0, verification_sent_at: null }, NOW);
  const expired = messages.planResend({
    email_verified: 0,
    verification_sent_at: new Date(NOW - 60 * 1000).toISOString(),
  }, NOW);

  sameBody(unknown, verified);
  sameBody(verified, cooling);
  sameBody(cooling, ready);
  assert.strictEqual(unknown.send, false);
  assert.strictEqual(verified.send, false);
  assert.strictEqual(cooling.send, false);
  assert.strictEqual(ready.send, true);
  assert.strictEqual(expired.send, true);
  assert.strictEqual(expired.body.message, unknown.body.message);
  console.log('PASS resend responses stay uniform for unknown, verified, and cooldown');
}

testRegisterResult();
testResendUniform();
