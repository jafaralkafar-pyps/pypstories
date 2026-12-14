/**
 * Optional offline copy of a purchased story.
 * The generated file is self-contained and must not include site secrets,
 * other buyers, or admin notes.
 */

const fs = require('fs');
const path = require('path');
const credits = require('./credits');

const OFFLINE_DOWNLOAD_ACK = 'Buyers keep this copy permanently, even after refunds or if you remove the story. Turning this off later does not remove copies already downloaded.';

const IMAGE_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const OFFLINE_IMAGE_BYTE_LIMIT = 150 * 1024 * 1024;

function offlineImageTooLargeMessage(limitBytes) {
  const bytes = Number.isFinite(Number(limitBytes)) && Number(limitBytes) >= 0
    ? Number(limitBytes)
    : OFFLINE_IMAGE_BYTE_LIMIT;
  const mb = bytes / (1024 * 1024);
  const label = mb >= 1 && mb === Math.round(mb)
    ? Math.round(mb) + ' MB'
    : bytes + ' bytes';
  return "This story's images are too large for an offline copy. The limit is " + label + '.';
}

function imageTooLargeError(limitBytes) {
  const err = new Error(offlineImageTooLargeMessage(limitBytes));
  err.status = 413;
  return err;
}

function ensureAllowDownloadColumn(db) {
  const cols = db.prepare('PRAGMA table_info(comics)').all();
  if (cols.some((col) => col.name === 'allow_download')) return false;
  db.exec('ALTER TABLE comics ADD COLUMN allow_download INTEGER NOT NULL DEFAULT 0');
  return true;
}

function parseAllowDownloadFlag(value) {
  if (value === true || value === 1 || value === '1') return 1;
  if (value === false || value === 0 || value === '0') return 0;
  return null;
}

function applyAllowDownloadChange(currentValue, requested, acknowledged) {
  const next = parseAllowDownloadFlag(requested);
  if (next === null) return { changed: false };
  const current = currentValue ? 1 : 0;
  if (next === 1 && current === 0 && acknowledged !== true) {
    const err = new Error('Acknowledge that buyers keep offline copies permanently before enabling downloads.');
    err.status = 400;
    throw err;
  }
  return { changed: true, value: next };
}

function offlineCopyIncluded(comic) {
  if (!comic || !comic.allow_download) return false;
  const cents = Number(comic.price_cents);
  return Number.isFinite(cents) && cents >= credits.FULL_STORY_MIN_CENTS;
}

function decideOfflineAccess({ comic, user, hasFullPurchase }) {
  if (!user) return { ok: false, status: 401, error: 'Sign in required' };
  if (!comic) return { ok: false, status: 404, error: 'Story not found' };
  if (!comic.allow_download) {
    return { ok: false, status: 403, error: 'Offline download is not enabled for this story' };
  }
  const isCreator = Number(user.id) === Number(comic.user_id);
  const isAdmin = user.role === 'admin';
  if (!isCreator && !isAdmin && !hasFullPurchase) {
    return { ok: false, status: 403, error: 'Purchase this story to download an offline copy' };
  }
  return { ok: true };
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function safeFilename(title, id) {
  const slug = String(title || 'story')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const numericId = Number(id);
  return (slug || 'story') + '-' + (Number.isFinite(numericId) ? numericId : 'story') + '.html';
}

function localComicImagePath(imagePath, uploadsRoot) {
  if (!imagePath || typeof imagePath !== 'string' || !uploadsRoot) return null;
  let pathname = imagePath;
  if (/^https?:\/\//i.test(imagePath)) {
    try {
      pathname = new URL(imagePath).pathname;
    } catch (err) {
      return null;
    }
  }
  pathname = pathname.split('?')[0].split('#')[0];
  const marker = '/uploads/comics/';
  const idx = pathname.indexOf(marker);
  if (idx === -1) return null;
  const rel = pathname.slice(idx + marker.length);
  if (!rel || rel.includes('\0')) return null;
  const root = path.resolve(uploadsRoot);
  const full = path.resolve(root, rel);
  const fromRoot = path.relative(root, full);
  if (!fromRoot || fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) return null;
  return full;
}

function realPathStaysInside(rootReal, fileReal) {
  if (!rootReal || !fileReal) return false;
  const rel = path.relative(rootReal, fileReal);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  if (process.platform === 'win32') {
    const root = String(rootReal).toLowerCase();
    const file = String(fileReal).toLowerCase();
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (file !== root && !file.startsWith(prefix)) return false;
  }
  return true;
}

async function locateComicImage(imagePath, uploadsRoot) {
  const full = localComicImagePath(imagePath, uploadsRoot);
  if (!full) return null;
  const mime = IMAGE_MIME[path.extname(full).toLowerCase()];
  if (!mime) return null;
  let rootReal;
  let fileReal;
  try {
    rootReal = await fs.promises.realpath(path.resolve(uploadsRoot));
    fileReal = await fs.promises.realpath(full);
  } catch (err) {
    return null;
  }
  if (!realPathStaysInside(rootReal, fileReal)) return null;
  return { full: fileReal, mime, key: fileReal };
}

function createImageEmbedder(uploadsRoot, maxBytes) {
  const limit = Number.isFinite(Number(maxBytes)) && Number(maxBytes) >= 0
    ? Number(maxBytes)
    : OFFLINE_IMAGE_BYTE_LIMIT;
  const byKey = new Map();
  const images = {};
  let total = 0;
  let nextId = 0;

  async function embed(imagePath) {
    const located = await locateComicImage(imagePath, uploadsRoot);
    if (!located) return null;
    if (byKey.has(located.key)) return byKey.get(located.key);
    let buf;
    try {
      const stat = await fs.promises.stat(located.full);
      if (!stat.isFile() || stat.size <= 0) return null;
      if (total + stat.size > limit) throw imageTooLargeError(limit);
      buf = await fs.promises.readFile(located.full);
    } catch (err) {
      if (err && err.status === 413) throw err;
      return null;
    }
    if (!buf || !buf.length) return null;
    if (total + buf.length > limit) throw imageTooLargeError(limit);
    total += buf.length;
    const id = String(nextId);
    nextId += 1;
    images[id] = 'data:' + located.mime + ';base64,' + buf.toString('base64');
    byKey.set(located.key, id);
    return id;
  }

  return { embed, images };
}

// Path depth, not the panel's upload order. Opening panel is 1; back and restart follow history.
function readerPathLabel(visitedCount) {
  var n = Number(visitedCount);
  if (!(n >= 1)) n = 1;
  return 'Step ' + Math.floor(n);
}

function buyerLabel(user) {
  const name = String((user && user.username) || '').trim();
  return (name || 'reader').slice(0, 80);
}

function loadPageImageRows(db, comicId) {
  try {
    return db.prepare(`
      SELECT pi.page_id, pi.image_path, pi.position, pi.width, pi.height, pi.alt_text
      FROM page_images pi
      JOIN pages p ON p.id = pi.page_id
      WHERE p.comic_id = ?
      ORDER BY pi.page_id ASC, pi.position ASC, pi.id ASC
    `).all(comicId);
  } catch (err) {
    return [];
  }
}

async function planOfflineStory(db, comic, uploadsRoot, maxImageBytes) {
  const limit = Number.isFinite(Number(maxImageBytes)) && Number(maxImageBytes) >= 0
    ? Number(maxImageBytes)
    : OFFLINE_IMAGE_BYTE_LIMIT;
  const authorRow = db.prepare('SELECT username FROM users WHERE id = ?').get(comic.user_id);
  const pages = db.prepare(`
    SELECT id, title, text_content, image_path, is_start
    FROM pages WHERE comic_id = ? ORDER BY id ASC
  `).all(comic.id);
  const imageRows = loadPageImageRows(db, comic.id);
  const imagesByPage = new Map();
  imageRows.forEach((row) => {
    const key = Number(row.page_id);
    if (!imagesByPage.has(key)) imagesByPage.set(key, []);
    imagesByPage.get(key).push(row);
  });
  const choices = db.prepare(`
    SELECT ch.from_page_id, ch.choice_text, ch.to_page_id, ch.choice_image
    FROM choices ch
    JOIN pages p ON p.id = ch.from_page_id
    WHERE p.comic_id = ?
    ORDER BY ch.id ASC
  `).all(comic.id);
  const byKey = new Map();
  const files = [];
  let total = 0;

  async function assign(imagePath) {
    const located = await locateComicImage(imagePath, uploadsRoot);
    if (!located) return null;
    if (byKey.has(located.key)) return byKey.get(located.key);
    let stat;
    try {
      stat = await fs.promises.stat(located.full);
    } catch (err) {
      return null;
    }
    if (!stat.isFile() || stat.size <= 0) return null;
    if (total + stat.size > limit) throw imageTooLargeError(limit);
    total += stat.size;
    const ref = String(files.length);
    files.push({ ref: ref, full: located.full, mime: located.mime, size: stat.size });
    byKey.set(located.key, ref);
    return ref;
  }

  const byPage = new Map();
  pages.forEach((page) => byPage.set(page.id, []));
  for (const choice of choices) {
    const list = byPage.get(choice.from_page_id);
    if (!list) continue;
    list.push({
      text: choice.choice_text || '',
      to: choice.to_page_id,
      image: await assign(choice.choice_image),
    });
  }
  const outPages = [];
  for (const page of pages) {
    const rows = imagesByPage.get(Number(page.id)) || [];
    const sources = rows.length
      ? rows
      : (page.image_path ? [{ image_path: page.image_path, width: null, height: null, alt_text: '' }] : []);
    const images = [];
    for (const row of sources) {
      const ref = await assign(row.image_path);
      if (ref == null) continue;
      images.push({
        ref: ref,
        width: row.width == null ? null : Number(row.width),
        height: row.height == null ? null : Number(row.height),
        alt: row.alt_text || '',
      });
    }
    outPages.push({
      id: page.id,
      title: page.title || '',
      text: page.text_content || '',
      image: images.length ? images[0].ref : null,
      images: images,
      is_start: page.is_start ? 1 : 0,
      choices: byPage.get(page.id) || [],
    });
  }
  return {
    id: comic.id,
    title: comic.title || 'Untitled',
    author: (authorRow && authorRow.username) || '',
    pages: outPages,
    files: files,
    totalBytes: total,
  };
}

const READER_JS = [
  '(function () {',
  readerPathLabel.toString(),
  '  var raw = document.getElementById("pyp-story").textContent;',
  '  var data = JSON.parse(raw);',
  '  var pages = data.pages || [];',
  '  var byId = {};',
  '  for (var i = 0; i < pages.length; i++) byId[String(pages[i].id)] = pages[i];',
  '  var key = "pyp-offline-" + String(data.id);',
  '  var history = [];',
  '  var current = null;',
  '  function startPage() {',
  '    for (var i = 0; i < pages.length; i++) if (pages[i].is_start) return pages[i];',
  '    return pages[0] || null;',
  '  }',
  '  function loadSaved() {',
  '    try {',
  '      var saved = JSON.parse(localStorage.getItem(key) || "null");',
  '      if (!saved || saved.pageId == null) return null;',
  '      var page = byId[String(saved.pageId)];',
  '      if (!page) return null;',
  '      var hist = [];',
  '      var list = saved.history || [];',
  '      for (var i = 0; i < list.length; i++) if (byId[String(list[i])]) hist.push(String(list[i]));',
  '      history = hist;',
  '      return page;',
  '    } catch (e) { return null; }',
  '  }',
  '  function persist() {',
  '    try {',
  '      localStorage.setItem(key, JSON.stringify({ pageId: current ? current.id : null, history: history }));',
  '    } catch (e) {}',
  '  }',
  '  function lookupImage(ref) {',
  '    if (ref == null || ref === "") return "";',
  '    var src = String(ref);',
  '    if (data.images && Object.prototype.hasOwnProperty.call(data.images, src)) {',
  '      src = String(data.images[src] || "");',
  '    }',
  '    return src.indexOf("data:image/") === 0 ? src : "";',
  '  }',
  '  function showImage(ref) {',
  '    showImages(ref ? [ref] : []);',
  '  }',
  '  function showImages(list) {',
  '    var box = document.getElementById("pic-stack");',
  '    var legacy = document.getElementById("pic");',
  '    if (legacy) { legacy.hidden = true; legacy.removeAttribute("src"); }',
  '    if (!box) return;',
  '    while (box.firstChild) box.removeChild(box.firstChild);',
  '    var items = list || [];',
  '    var maxW = 0;',
  '    var allKnown = items.length > 0;',
  '    for (var n = 0; n < items.length; n++) {',
  '      var item = items[n];',
  '      var ref = item && item.ref != null ? item.ref : item;',
  '      var src = lookupImage(ref);',
  '      if (!src) continue;',
  '      var img = document.createElement("img");',
  '      img.className = "reader-strip-img";',
  '      img.alt = item && item.alt ? String(item.alt) : "";',
  '      img.decoding = "async";',
  '      if (n < 2) img.loading = "eager";',
  '      else img.loading = "lazy";',
  '      if (n === 0) img.setAttribute("fetchpriority", "high");',
  '      var w = item && Number(item.width);',
  '      var h = item && Number(item.height);',
  '      if (w > 0 && h > 0) {',
  '        img.setAttribute("width", String(w));',
  '        img.setAttribute("height", String(h));',
  '        img.style.aspectRatio = w + " / " + h;',
  '        if (w > maxW) maxW = w;',
  '      } else {',
  '        allKnown = false;',
  '      }',
  '      img.src = src;',
  '      box.appendChild(img);',
  '    }',
  '    if (allKnown && maxW > 0) {',
  '      box.style.maxWidth = maxW + "px";',
  '      box.style.marginLeft = "auto";',
  '      box.style.marginRight = "auto";',
  '    } else {',
  '      box.style.maxWidth = "";',
  '      box.style.marginLeft = "";',
  '      box.style.marginRight = "";',
  '    }',
  '  }',
  '  function render(page) {',
  '    current = page;',
  '    document.getElementById("title").textContent = data.title || "Story";',
  '    document.getElementById("by").textContent = data.author ? ("by " + data.author) : "";',
  '    document.getElementById("progress").textContent = page ? readerPathLabel(history.length + 1) : "";',
  '    document.getElementById("page-title").textContent = page && page.title ? page.title : "";',
  '    document.getElementById("text").textContent = page ? (page.text || "") : "This story has no pages.";',
  '    showImages(page && page.images && page.images.length ? page.images : (page && page.image ? [page.image] : []));',
  '    var box = document.getElementById("choices");',
  '    while (box.firstChild) box.removeChild(box.firstChild);',
  '    var nav = document.createElement("div");',
  '    if (history.length) {',
  '      var back = document.createElement("button");',
  '      back.type = "button"; back.className = "minor"; back.textContent = "Back";',
  '      back.onclick = function () {',
  '        var prev = byId[String(history.pop())];',
  '        if (prev) render(prev);',
  '      };',
  '      nav.appendChild(back);',
  '    }',
  '    var restart = document.createElement("button");',
  '    restart.type = "button"; restart.className = "minor"; restart.textContent = "Start over";',
  '    restart.onclick = function () { history = []; var s = startPage(); if (s) render(s); };',
  '    nav.appendChild(restart);',
  '    box.appendChild(nav);',
  '    var choices = (page && page.choices) || [];',
  '    if (page && !choices.length) {',
  '      var end = document.createElement("p"); end.textContent = "— The End —"; box.appendChild(end);',
  '    }',
  '    for (var c = 0; c < choices.length; c++) {',
  '      (function (choice) {',
  '        var btn = document.createElement("button"); btn.type = "button";',
  '        var choiceSrc = lookupImage(choice.image);',
  '        if (choiceSrc) {',
  '          var im = document.createElement("img"); im.alt = ""; im.src = choiceSrc; im.className = "choice-img"; btn.appendChild(im);',
  '        }',
  '        var span = document.createElement("span"); span.textContent = choice.text || "\\u2192"; btn.appendChild(span);',
  '        btn.onclick = function () {',
  '          var next = byId[String(choice.to)];',
  '          if (!next || !current) return;',
  '          history.push(String(current.id));',
  '          render(next);',
  '        };',
  '        box.appendChild(btn);',
  '      })(choices[c]);',
  '    }',
  '    persist();',
  '  }',
  '  var initial = loadSaved() || startPage();',
  '  render(initial);',
  '})();',
].join('\n');

const CSS = [
  'body{margin:0;background:#020617;color:#e2e8f0;font-family:system-ui,sans-serif}',
  'main{max-width:40rem;margin:0 auto;padding:1.25rem}',
  'h1{font-size:1.4rem;margin:0}',
  '#by,#progress,#page-title{color:#94a3b8;font-size:.9rem}',
  '#pic{max-width:100%;height:auto;margin:1rem 0;border-radius:12px}',
  '#pic-stack{display:block;margin:1rem 0;padding:0;border:0;line-height:0;font-size:0;background:transparent}',
  '#pic-stack img{display:block;width:100%;height:auto;margin:0;padding:0;border:0;max-width:none}',
  '#text{white-space:pre-wrap;line-height:1.55}',
  'button{display:block;width:100%;text-align:left;margin:.5rem 0;padding:.7rem .9rem;border-radius:12px;border:1px solid #334155;background:#1e293b;color:#e2e8f0;font:inherit;cursor:pointer}',
  'button.minor{width:auto;display:inline-block;margin-right:.5rem}',
  '.choice-img{height:3rem;width:4.5rem;object-fit:cover;border-radius:8px;margin-right:.6rem;vertical-align:middle}',
  'footer.stamp{margin-top:2.5rem;text-align:center;font-size:11px;color:#94a3b8;opacity:.4}',
].join('');

function offlineHtmlHead(story, buyerName) {
  const title = escapeHtml(story.title || 'Story');
  const buyer = escapeHtml(buyerName || 'reader');
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>' + title + '</title><style>' + CSS + '</style></head><body><main>'
    + '<h1 id="title"></h1><p id="by"></p><p id="page-title"></p><p id="progress"></p>'
    + '<div id="pic-stack"></div><img id="pic" alt="" hidden>'
    + '<p id="text"></p><div id="choices"></div>'
    + '<footer class="stamp">Copy for ' + buyer + '</footer>'
    + '</main><script type="application/json" id="pyp-story">';
}

function buildOfflineHtml(payload, buyerName) {
  const images = (payload && payload.images) || {};
  let json = '{"id":' + JSON.stringify(payload && payload.id)
    + ',"title":' + safeJson((payload && payload.title) || '')
    + ',"author":' + safeJson((payload && payload.author) || '')
    + ',"images":{';
  Object.keys(images).forEach((ref, index) => {
    if (index) json += ',';
    json += JSON.stringify(ref) + ':' + safeJson(images[ref]);
  });
  json += '},"pages":' + safeJson((payload && payload.pages) || []) + '}';
  return offlineHtmlHead(payload || {}, buyerName) + json
    + '</script><script>' + READER_JS + '</script></body></html>';
}

function createResponseWriter(res) {
  const handles = new Set();
  let closed = false;
  function markClosed() {
    if (res.writableFinished) return;
    closed = true;
    handles.forEach((handle) => {
      try { handle.close && handle.close(); } catch (err) {}
      try { handle.destroy && handle.destroy(); } catch (err) {}
    });
  }
  if (res.on) res.on('close', markClosed);
  return {
    closed() { return closed; },
    track(handle) { handles.add(handle); return handle; },
    async write(chunk) {
      if (closed) {
        const err = new Error('client closed');
        err.code = 'CLIENT_CLOSED';
        throw err;
      }
      const ok = res.write(chunk);
      if (ok !== false) return;
      await new Promise((resolve, reject) => {
        const finish = (failed) => {
          if (res.off) {
            res.off('drain', onDrain);
            res.off('close', onClose);
          }
          if (failed) {
            closed = true;
            const err = new Error('client closed');
            err.code = 'CLIENT_CLOSED';
            reject(err);
            return;
          }
          resolve();
        };
        const onDrain = () => finish(false);
        const onClose = () => finish(true);
        res.on('drain', onDrain);
        res.on('close', onClose);
      });
    },
  };
}

async function streamFileBase64(filePath, writer) {
  const handle = writer.track(await fs.promises.open(filePath, 'r'));
  const size = 48 * 1024;
  const buf = Buffer.alloc(size);
  let pos = 0;
  let carry = Buffer.alloc(0);
  try {
    while (!writer.closed()) {
      const read = await handle.read(buf, 0, size, pos);
      if (!read.bytesRead) break;
      pos += read.bytesRead;
      const piece = carry.length
        ? Buffer.concat([carry, buf.subarray(0, read.bytesRead)])
        : Buffer.from(buf.subarray(0, read.bytesRead));
      const whole = piece.length - (piece.length % 3);
      if (whole) await writer.write(piece.subarray(0, whole).toString('base64'));
      carry = Buffer.from(piece.subarray(whole));
    }
    if (carry.length) await writer.write(carry.toString('base64'));
  } finally {
    try { await handle.close(); } catch (err) {}
  }
}

async function streamOfflineHtml(res, story, buyerName) {
  const writer = createResponseWriter(res);
  await writer.write(offlineHtmlHead(story, buyerName));
  await writer.write('{"id":' + JSON.stringify(story.id)
    + ',"title":' + safeJson(story.title || '')
    + ',"author":' + safeJson(story.author || '')
    + ',"images":{');
  const files = story.files || [];
  for (let i = 0; i < files.length; i++) {
    if (writer.closed()) {
      const err = new Error('client closed');
      err.code = 'CLIENT_CLOSED';
      throw err;
    }
    if (i) await writer.write(',');
    const file = files[i];
    await writer.write(JSON.stringify(file.ref) + ':"');
    if (file.inline) {
      await writer.write(file.inline);
    } else {
      await writer.write('data:' + file.mime + ';base64,');
      await streamFileBase64(file.full, writer);
    }
    await writer.write('"');
  }
  await writer.write('},"pages":' + safeJson(story.pages || []) + '}');
  await writer.write('</script><script>' + READER_JS + '</script></body></html>');
  if (!writer.closed() && typeof res.end === 'function') res.end();
}

function collectResponse() {
  const chunks = [];
  const listeners = {};
  return {
    chunks: chunks,
    writableFinished: false,
    write(chunk) {
      chunks.push(String(chunk));
      return this.flowing !== false;
    },
    end() { this.writableFinished = true; },
    on(event, fn) {
      listeners[event] = listeners[event] || [];
      listeners[event].push(fn);
    },
    off(event, fn) {
      listeners[event] = (listeners[event] || []).filter((item) => item !== fn);
    },
    emit(event) {
      (listeners[event] || []).forEach((fn) => fn());
    },
    text() { return chunks.join(''); },
  };
}

function offlineHeaders(comic) {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + safeFilename(comic.title, comic.id) + '"',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}

async function prepareOfflineDownload(db, options) {
  const user = options && options.user;
  const comicId = options && options.comicId;
  const uploadsRoot = options && options.uploadsRoot;
  const maxImageBytes = options && options.maxImageBytes;
  const id = Number(comicId);
  const comic = Number.isInteger(id)
    ? db.prepare(`
        SELECT id, user_id, title, description, allow_download
        FROM comics WHERE id = ?
      `).get(id)
    : null;
  const hasFullPurchase = !!(user && comic && db.prepare(`
    SELECT 1 FROM purchases WHERE user_id = ? AND comic_id = ?
  `).get(user.id, comic.id));
  const decision = decideOfflineAccess({ comic, user, hasFullPurchase });
  if (!decision.ok) return decision;
  let story;
  try {
    story = await planOfflineStory(db, comic, uploadsRoot, maxImageBytes);
  } catch (err) {
    if (err && err.status === 413) return { ok: false, status: 413, error: err.message };
    throw err;
  }
  return {
    ok: true,
    status: 200,
    headers: offlineHeaders(comic),
    story: story,
    buyerName: buyerLabel(user),
  };
}

async function renderOfflineDownload(db, options) {
  const prepared = await prepareOfflineDownload(db, options);
  if (!prepared.ok) return prepared;
  const collector = collectResponse();
  await streamOfflineHtml(collector, prepared.story, prepared.buyerName);
  return {
    ok: true,
    status: 200,
    headers: prepared.headers,
    body: collector.text(),
    story: prepared.story,
    payload: {
      id: prepared.story.id,
      title: prepared.story.title,
      author: prepared.story.author,
      pages: prepared.story.pages,
      images: {},
    },
    buyerName: prepared.buyerName,
  };
}

module.exports = {
  OFFLINE_DOWNLOAD_ACK,
  OFFLINE_IMAGE_BYTE_LIMIT,
  offlineImageTooLargeMessage,
  ensureAllowDownloadColumn,
  parseAllowDownloadFlag,
  applyAllowDownloadChange,
  decideOfflineAccess,
  offlineCopyIncluded,
  escapeHtml,
  safeJson,
  buildOfflineHtml,
  prepareOfflineDownload,
  streamOfflineHtml,
  collectResponse,
  readerPathLabel,
  renderOfflineDownload,
  localComicImagePath,
};
