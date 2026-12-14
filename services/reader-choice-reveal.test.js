/**
 * Run: node services/reader-choice-reveal.test.js
 * Does not load server.js or open data/cyoa.db.
 * Loads the reader choice-reveal module in vm and checks decision logic.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const modulePath = path.join(root, 'public', 'js', 'reader-choice-reveal.js');
const indexPath = path.join(root, 'public', 'index.html');
const appPath = path.join(root, 'public', 'js', 'app.js');

function loadModule(extra) {
  const src = fs.readFileSync(modulePath, 'utf8');
  const window = Object.assign({
    document: {
      getElementById() { return null; },
      addEventListener() {},
      activeElement: null,
    },
    addEventListener() {},
    setTimeout,
    clearTimeout,
    IntersectionObserver: function () {},
  }, extra || {});
  const context = {
    window,
    document: window.document,
    console,
    setTimeout,
    clearTimeout,
    IntersectionObserver: window.IntersectionObserver,
  };
  context.window = window;
  vm.createContext(context);
  vm.runInContext(src, context, { filename: modulePath });
  assert.ok(window.PypChoiceReveal, 'module should expose PypChoiceReveal');
  return window.PypChoiceReveal;
}

function main() {
  const api = loadModule();
  const decide = api.decideReveal;

  assert.strictEqual(decide({
    observerSupported: true,
    imagesSettled: true,
    shortPage: false,
    sentinelSeen: false,
  }), 'hidden', 'tall page stays hidden until the sentinel');

  assert.strictEqual(decide({
    observerSupported: true,
    imagesSettled: true,
    shortPage: false,
    sentinelSeen: true,
  }), 'reveal-animated', 'tall page reveals when the sentinel is seen');

  assert.strictEqual(decide({
    observerSupported: true,
    imagesSettled: true,
    shortPage: true,
    sentinelSeen: false,
  }), 'reveal-immediate', 'short page reveals immediately');

  assert.strictEqual(decide({
    observerSupported: true,
    imagesSettled: false,
    timedOut: false,
    shortPage: true,
    sentinelSeen: true,
  }), 'hidden', 'images not settled means no reveal yet');

  assert.strictEqual(api.imageIsSettled({ complete: true, naturalWidth: 0 }, true), true, 'errored image counts as settled');
  assert.strictEqual(api.imageIsSettled({ complete: false, naturalWidth: 0 }, true), false, 'loading image is not settled');
  assert.strictEqual(api.imageIsSettled(null, false), true, 'page without an image is settled');
  assert.strictEqual(decide({
    observerSupported: true,
    imagesSettled: api.imageIsSettled({ complete: true, naturalWidth: 0 }, true),
    shortPage: false,
    sentinelSeen: true,
  }), 'reveal-animated', 'errored image is treated as settled');

  assert.strictEqual(decide({
    observerSupported: true,
    imagesSettled: false,
    timedOut: true,
    shortPage: true,
  }), 'reveal-immediate', 'timeout allows a short page to reveal');

  assert.strictEqual(decide({
    observerSupported: true,
    imagesSettled: false,
    timedOut: true,
    shortPage: false,
    sentinelSeen: true,
  }), 'reveal-animated', 'timeout allows reveal once the end is reached');

  assert.strictEqual(decide({
    observerSupported: true,
    imagesSettled: false,
    timedOut: true,
    shortPage: false,
    sentinelSeen: false,
  }), 'hidden', 'timeout still waits for the end of a tall page');

  assert.strictEqual(decide({
    observerSupported: true,
    revisited: true,
    imagesSettled: false,
    shortPage: false,
  }), 'reveal-immediate', 'revisited page reveals immediately');

  assert.strictEqual(decide({
    observerSupported: false,
    imagesSettled: true,
    shortPage: false,
  }), 'visible', 'unsupported observer leaves choices visible');

  assert.strictEqual(decide({
    observerSupported: true,
    errorState: true,
    imagesSettled: false,
    shortPage: false,
  }), 'reveal-immediate', 'page-load error shows the footer immediately');

  assert.strictEqual(decide({
    setupError: true,
  }), 'visible', 'setup error leaves choices visible');

  assert.strictEqual(api.IMAGE_SETTLE_TIMEOUT_MS, 8000);
  assert.ok(api.isShortPage({ scrollHeight: 200, clientHeight: 200 }));
  assert.ok(api.isShortPage({ scrollHeight: 203, clientHeight: 200 }));
  assert.ok(!api.isShortPage({ scrollHeight: 240, clientHeight: 200 }));

  api.clearMemory();
  assert.strictEqual(api.wasRevealed(4, 9), false);
  api.markRevealed(4, 9);
  assert.strictEqual(api.wasRevealed(4, 9), true, 'revealed page is remembered');
  assert.strictEqual(api.wasRevealed(4, 10), false);
  assert.strictEqual(decide({
    observerSupported: true,
    revisited: api.wasRevealed(4, 9),
    imagesSettled: true,
    shortPage: false,
  }), 'reveal-immediate', 'Step Back or a loop to a revealed page is immediate');

  api.markRevealed(4, 11);
  api.onReaderClosed();
  assert.strictEqual(api.wasRevealed(4, 9), false, 'closing the reader clears revisited memory');
  assert.strictEqual(api.revealedCount(), 0);

  api.markRevealed(7, 1);
  api.onReaderOpened();
  assert.strictEqual(api.wasRevealed(7, 1), false, 'opening a story clears revisited memory');

  const html = fs.readFileSync(indexPath, 'utf8');
  assert.ok(html.includes('<script src="/js/reader-choice-reveal.js"></script>'), 'reveal script is external');
  assert.ok(html.indexOf('src="/js/reader-choice-reveal.js"') < html.indexOf('src="/js/app.js"'), 'reveal script loads before app.js');
  assert.ok(!/\son(?:click|scroll|load|error)\s*=/.test(html.slice(html.indexOf('id="reader-modal"'), html.indexOf('id="comic-info-modal"'))), 'reader markup has no inline handlers');
  assert.ok(html.includes('id="reader-end-sentinel"'), 'sentinel is in the reader markup');
  assert.ok(html.includes('id="reader-back-btn"'), 'Step Back keeps the existing id');
  assert.ok(!html.includes('Go Back'), 'footer no longer contains Go Back');
  const footerStart = html.indexOf('id="reader-choices-footer"');
  const footerEnd = html.indexOf('id="comic-info-modal"');
  assert.ok(!html.slice(footerStart, footerEnd).includes('reader-back-btn'), 'Step Back is not in the choices footer');
  const headerStart = html.indexOf('id="reader-header"');
  const headerEnd = html.indexOf('id="reader-scroll"');
  const header = html.slice(headerStart, headerEnd);
  assert.ok(header.indexOf('reader-progress') < header.indexOf('reader-back-btn'));
  assert.ok(header.indexOf('reader-back-btn') < header.indexOf('reader-close'));
  assert.ok(header.indexOf('reader-close') < header.indexOf('reader-restart'));

  const appSrc = fs.readFileSync(appPath, 'utf8');
  assert.ok(appSrc.includes("const STEP_BACK_LABEL = 'Step Back'"), 'Step Back label lives in one constant');
  assert.ok(appSrc.includes('window.PypChoiceReveal'), 'reader calls are guarded');

  console.log('PASS reader choice reveal');
}

main();
