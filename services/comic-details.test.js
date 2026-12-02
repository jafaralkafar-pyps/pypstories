/**
 * Run: node services/comic-details.test.js
 */
const assert = require('assert');
const { planComicDetailUpdate } = require('./comic-details');

const published = {
  title: 'Sleeper',
  description: 'A quiet start.',
  genre: 'Fantasy',
  price_cents: 599,
  status: 'published',
};

function testUnchangedSave() {
  const plan = planComicDetailUpdate(published, {
    title: 'Sleeper',
    description: 'A quiet start.',
    price_cents: 599,
  });
  assert.deepStrictEqual(plan.fields, {});
  assert.strictEqual(plan.contentChanged, false);
}

function testDescriptionChange() {
  const plan = planComicDetailUpdate(published, {
    title: 'Sleeper',
    description: 'A louder start.',
    price_cents: 599,
  });
  assert.deepStrictEqual(plan.fields, { description: 'A louder start.' });
  assert.strictEqual(plan.contentChanged, true);
}

function testPriceChangeOnly() {
  const plan = planComicDetailUpdate(published, { price_cents: 0 });
  assert.deepStrictEqual(plan.fields, { price_cents: 0 });
  assert.strictEqual(plan.contentChanged, true);
}

function testOmittedFieldsStayPut() {
  const plan = planComicDetailUpdate(published, {});
  assert.strictEqual(plan.contentChanged, false);
}

testUnchangedSave();
testDescriptionChange();
testPriceChangeOnly();
testOmittedFieldsStayPut();
console.log('PASS comic-details');
