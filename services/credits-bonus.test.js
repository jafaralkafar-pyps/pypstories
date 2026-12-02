/**
 * Run: node services/credits-bonus.test.js
 */
const assert = require('assert');
const credits = require('./credits');

const text = credits.bonusRuleText();
assert.strictEqual(
  text,
  'Minimum top-up $5. Top-ups larger than $20 (the $25 and $50 packages) include a 10% bonus. The $5, $10 and $20 packages don\'t.'
);
assert.ok(!text.includes('over $20'));
assert.strictEqual(credits.creditsGrantedForTopup(2000), 2000);
assert.strictEqual(credits.creditsGrantedForTopup(2500), 2750);
assert.strictEqual(credits.creditsGrantedForTopup(5000), 5500);
console.log('PASS credits bonus text');
