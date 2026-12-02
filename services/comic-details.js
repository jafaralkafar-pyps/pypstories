/**
 * Decide which story-detail fields actually changed.
 * Unchanged fields must not invalidate review.
 */

function storedText(value) {
  return String(value == null ? '' : value);
}

function planComicDetailUpdate(comic, input) {
  const current = comic || {};
  const fields = {};
  let contentChanged = false;
  const incoming = input || {};

  if (incoming.title !== undefined && storedText(current.title) !== storedText(incoming.title)) {
    fields.title = storedText(incoming.title);
    contentChanged = true;
  }
  if (incoming.description !== undefined && storedText(current.description) !== storedText(incoming.description)) {
    fields.description = storedText(incoming.description);
    contentChanged = true;
  }
  if (incoming.genre !== undefined && storedText(current.genre) !== storedText(incoming.genre)) {
    fields.genre = storedText(incoming.genre);
    contentChanged = true;
  }
  if (incoming.price_cents !== undefined && Number(current.price_cents || 0) !== Number(incoming.price_cents || 0)) {
    fields.price_cents = Number(incoming.price_cents || 0);
    contentChanged = true;
  }

  return { fields, contentChanged };
}

module.exports = { planComicDetailUpdate };
