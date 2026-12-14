/**
 * Reveal reader choices after the current page has been read.
 * Default markup stays visible; this module hides the footer only after JS runs.
 */
(function (root) {
  'use strict';

  var IMAGE_SETTLE_TIMEOUT_MS = 8000;
  var SHORT_PAGE_TOLERANCE_PX = 3;
  var SLIDE_MS = 360;
  var FADE_MS = 160;
  var RESIZE_SETTLE_MS = 80;
  var LIVE_REGION_TEXT = 'Choices available';

  var revealedPages = new Set();
  var renderToken = 0;
  var observer = null;
  var contentObserver = null;
  var settleTimer = null;
  var resizeTimer = null;
  var imageCleanup = null;
  var revealed = false;
  var imagesSettled = false;
  var timedOut = false;
  var currentImmediate = false;
  var currentRevisited = false;
  var currentComicId = null;
  var currentPageId = null;
  var currentHasImage = false;
  var listenersBound = false;
  var revealMode = '';

  function pageKey(comicId, pageId) {
    return String(comicId) + ':' + String(pageId);
  }

  function markRevealed(comicId, pageId) {
    if (comicId == null || pageId == null) return;
    revealedPages.add(pageKey(comicId, pageId));
  }

  function wasRevealed(comicId, pageId) {
    if (comicId == null || pageId == null) return false;
    return revealedPages.has(pageKey(comicId, pageId));
  }

  function clearMemory() {
    revealedPages.clear();
  }

  function imageIsSettled(img, hasImage) {
    if (!hasImage) return true;
    if (!img) return true;
    return !!img.complete;
  }

  function shouldAdjustScrollForReveal(mode) {
    return mode === 'animated';
  }

  function isShortPage(scrollEl, tolerance) {
    if (!scrollEl) return true;
    var tol = tolerance == null ? SHORT_PAGE_TOLERANCE_PX : tolerance;
    return scrollEl.scrollHeight <= scrollEl.clientHeight + tol;
  }

  /**
   * Pure decision used by the reader and by the Node tests.
   * Returns: visible | hidden | reveal-immediate | reveal-animated
   */
  function decideReveal(state) {
    state = state || {};
    if (state.observerSupported === false || state.setupError) return 'visible';
    if (state.errorState) return 'reveal-immediate';
    if (state.revisited) return 'reveal-immediate';
    if (state.alreadyRevealed) return 'reveal-immediate';
    if (state.imagesSettled === false && !state.timedOut) return 'hidden';
    if (state.shortPage) return 'reveal-immediate';
    if (state.sentinelSeen) return 'reveal-animated';
    return 'hidden';
  }

  function doc() {
    return root.document || null;
  }

  function byId(id) {
    var d = doc();
    return d && d.getElementById ? d.getElementById(id) : null;
  }

  function readerOpen() {
    var modal = byId('reader-modal');
    return !!(modal && modal.classList && !modal.classList.contains('hidden'));
  }

  function setInert(footer, on) {
    if (!footer) return;
    if (on) {
      footer.setAttribute('inert', '');
      try { footer.inert = true; } catch (e) {}
    } else {
      footer.removeAttribute('inert');
      try { footer.inert = false; } catch (e) {}
    }
  }

  function clearFooterPad() {
    var scroll = byId('reader-scroll');
    if (scroll && scroll.style) scroll.style.paddingBottom = '';
  }

  function padScrollForFooter() {
    var scroll = byId('reader-scroll');
    var footer = byId('reader-choices-footer');
    var sentinel = byId('reader-end-sentinel');
    if (!scroll || !footer) return;
    var height = footer.offsetHeight || 0;
    if (scroll.style) scroll.style.paddingBottom = height + 'px';
    if (!shouldAdjustScrollForReveal(revealMode)) return;
    if (!sentinel || !sentinel.getBoundingClientRect) return;
    var panel = byId('reader-modal-panel');
    if (!panel || !panel.getBoundingClientRect) return;
    var end = sentinel.getBoundingClientRect();
    var panelBox = panel.getBoundingClientRect();
    var visibleBottom = panelBox.bottom - height;
    var endVisible = end.bottom > panelBox.top && end.top < panelBox.bottom;
    if (endVisible && end.bottom > visibleBottom - 4) {
      scroll.scrollTop += (end.bottom - visibleBottom + 8);
    }
  }

  function announce() {
    var live = byId('reader-choices-live');
    if (!live) return;
    live.textContent = '';
    var later = root.setTimeout || setTimeout;
    later(function () {
      live.textContent = LIVE_REGION_TEXT;
    }, 30);
  }

  function showFooter(mode) {
    var modal = byId('reader-modal');
    var footer = byId('reader-choices-footer');
    if (!modal || !footer) return;
    revealed = true;
    revealMode = mode || 'immediate';
    modal.classList.remove('reader-choices-awaiting');
    modal.classList.remove('reader-choices-animate');
    modal.classList.remove('reader-choices-fade');
    modal.classList.remove('reader-choices-instant');
    modal.classList.add('reader-choices-shown');
    if (revealMode === 'animated') modal.classList.add('reader-choices-animate');
    else if (revealMode === 'fade') modal.classList.add('reader-choices-fade');
    else modal.classList.add('reader-choices-instant');
    setInert(footer, false);
    if (currentComicId != null && currentPageId != null) {
      markRevealed(currentComicId, currentPageId);
    }
    var raf = root.requestAnimationFrame || function (fn) { fn(); };
    raf(function () {
      padScrollForFooter();
    });
    var later = root.setTimeout || setTimeout;
    later(function () {
      if (revealed) padScrollForFooter();
    }, SLIDE_MS + 40);
    announce();
  }

  function hideFooter() {
    var modal = byId('reader-modal');
    var footer = byId('reader-choices-footer');
    if (!modal || !footer) return;
    revealed = false;
    revealMode = '';
    modal.classList.remove('reader-choices-shown');
    modal.classList.remove('reader-choices-animate');
    modal.classList.remove('reader-choices-fade');
    modal.classList.remove('reader-choices-instant');
    modal.classList.add('reader-choices-awaiting');
    setInert(footer, true);
    clearFooterPad();
    var live = byId('reader-choices-live');
    if (live) live.textContent = '';
  }

  function resetSurface() {
    var modal = byId('reader-modal');
    var footer = byId('reader-choices-footer');
    if (modal && modal.classList) {
      modal.classList.remove('reader-choices-awaiting');
      modal.classList.remove('reader-choices-shown');
      modal.classList.remove('reader-choices-animate');
      modal.classList.remove('reader-choices-fade');
      modal.classList.remove('reader-choices-instant');
    }
    setInert(footer, false);
    clearFooterPad();
    var live = byId('reader-choices-live');
    if (live) live.textContent = '';
    revealed = false;
  }

  function disconnectWatchers() {
    if (observer) {
      try { observer.disconnect(); } catch (e) {}
      observer = null;
    }
    if (contentObserver) {
      try { contentObserver.disconnect(); } catch (e) {}
      contentObserver = null;
    }
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    if (imageCleanup) {
      try { imageCleanup(); } catch (e) {}
      imageCleanup = null;
    }
  }

  function revealNow() {
    try {
      disconnectWatchers();
      currentImmediate = true;
      revealed = true;
      resetSurface();
      revealed = true;
    } catch (e) {
      resetSurface();
    }
  }

  function revealVisibleFallback() {
    resetSurface();
  }

  function sentinelIsVisible() {
    var scroll = byId('reader-scroll');
    var sentinel = byId('reader-end-sentinel');
    if (!scroll || !sentinel || !scroll.getBoundingClientRect || !sentinel.getBoundingClientRect) {
      return false;
    }
    var rootBox = scroll.getBoundingClientRect();
    var box = sentinel.getBoundingClientRect();
    return box.top < rootBox.bottom && box.bottom > rootBox.top;
  }

  function observeSentinel(token) {
    var scroll = byId('reader-scroll');
    var sentinel = byId('reader-end-sentinel');
    if (!scroll || !sentinel || typeof root.IntersectionObserver !== 'function') {
      revealVisibleFallback();
      return;
    }
    if (observer) {
      try { observer.disconnect(); } catch (e) {}
      observer = null;
    }
    observer = new root.IntersectionObserver(function (entries) {
      if (token !== renderToken || revealed) return;
      if (!imagesSettled && !timedOut) return;
      var entry = entries && entries[0];
      if (!entry || !entry.isIntersecting) return;
      var decision = decideReveal({
        observerSupported: true,
        imagesSettled: imagesSettled,
        timedOut: timedOut,
        shortPage: false,
        sentinelSeen: true,
        revisited: currentRevisited,
        errorState: currentImmediate
      });
      if (decision === 'reveal-animated') showFooter('animated');
      else if (decision === 'reveal-immediate') showFooter('fade');
    }, { root: scroll, threshold: 0 });
    observer.observe(sentinel);
    if (sentinelIsVisible() && (imagesSettled || timedOut)) {
      showFooter('animated');
    }
  }

  function evaluate(token) {
    if (token !== renderToken || revealed) return;
    var scroll = byId('reader-scroll');
    var short = isShortPage(scroll);
    var decision = decideReveal({
      observerSupported: typeof root.IntersectionObserver === 'function',
      errorState: currentImmediate,
      revisited: currentRevisited,
      imagesSettled: imagesSettled,
      timedOut: timedOut,
      shortPage: short,
      sentinelSeen: false
    });
    if (decision === 'visible') {
      revealVisibleFallback();
      return;
    }
    if (decision === 'reveal-immediate') {
      showFooter('fade');
      return;
    }
    if (decision === 'hidden' && (imagesSettled || timedOut) && !short) {
      observeSentinel(token);
    }
  }

  function afterLayout(token, fn) {
    var raf = root.requestAnimationFrame || function (cb) { cb(); };
    raf(function () {
      raf(function () {
        if (token !== renderToken) return;
        fn();
      });
    });
  }

  function watchContent(token) {
    var content = byId('reader-content');
    if (!content || typeof root.ResizeObserver !== 'function') return;
    if (contentObserver) {
      try { contentObserver.disconnect(); } catch (e) {}
    }
    contentObserver = new root.ResizeObserver(function () {
      if (token !== renderToken) return;
      if (revealed) {
        padScrollForFooter();
        return;
      }
      if (!imagesSettled && !timedOut) return;
      afterLayout(token, function () { evaluate(token); });
    });
    contentObserver.observe(content);
    var ad = byId('reader-ad');
    if (ad) contentObserver.observe(ad);
  }

  function waitForImage(token, done) {
    var img = byId('reader-image');
    if (!currentHasImage) {
      imagesSettled = true;
      done();
      return;
    }
    if (imageIsSettled(img, true)) {
      imagesSettled = true;
      done();
      return;
    }
    function finish() {
      if (token !== renderToken) return;
      imagesSettled = true;
      done();
    }
    if (!img || !img.addEventListener) {
      imagesSettled = true;
      done();
      return;
    }
    img.addEventListener('load', finish);
    img.addEventListener('error', finish);
    imageCleanup = function () {
      img.removeEventListener('load', finish);
      img.removeEventListener('error', finish);
    };
    if (imageIsSettled(img, true)) finish();
  }

  function onPageRendered(page, opts) {
    opts = opts || {};
    try {
      bindWindowListeners();
      renderToken += 1;
      var token = renderToken;
      disconnectWatchers();
      currentComicId = opts.comicId != null ? opts.comicId : null;
      currentPageId = page && page.id != null ? page.id : null;
      currentHasImage = !!(page && page.image_path);
      currentImmediate = !!opts.immediate;
      currentRevisited = !currentImmediate && wasRevealed(currentComicId, currentPageId);
      imagesSettled = false;
      timedOut = false;

      if (typeof root.IntersectionObserver !== 'function') {
        revealVisibleFallback();
        return;
      }

      if (currentImmediate) {
        revealNow();
        return;
      }

      if (currentRevisited) {
        showFooter('fade');
        return;
      }

      hideFooter();
      watchContent(token);

      settleTimer = setTimeout(function () {
        if (token !== renderToken || revealed) return;
        timedOut = true;
        imagesSettled = true;
        afterLayout(token, function () { evaluate(token); });
      }, IMAGE_SETTLE_TIMEOUT_MS);

      waitForImage(token, function () {
        if (token !== renderToken) return;
        afterLayout(token, function () { evaluate(token); });
      });
    } catch (e) {
      revealVisibleFallback();
    }
  }

  function onReaderOpened() {
    try {
      bindWindowListeners();
      clearMemory();
      renderToken += 1;
      disconnectWatchers();
      resetSurface();
      currentComicId = null;
      currentPageId = null;
    } catch (e) {
      revealVisibleFallback();
    }
  }

  function onReaderClosed() {
    try {
      clearMemory();
      renderToken += 1;
      disconnectWatchers();
      resetSurface();
      currentComicId = null;
      currentPageId = null;
    } catch (e) {
      revealVisibleFallback();
    }
  }

  function isTypingTarget(el) {
    if (!el) return false;
    var tag = String(el.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function isActivatable(el) {
    if (!el) return false;
    var tag = String(el.tagName || '').toLowerCase();
    if (tag === 'button' || tag === 'a' || tag === 'summary') return true;
    var role = el.getAttribute && el.getAttribute('role');
    return role === 'button' || role === 'link';
  }

  function isShownOverlay(el) {
    if (!el) return false;
    if (el.classList && el.classList.contains('hidden')) return false;
    if (el.style && el.style.display === 'none') return false;
    return true;
  }

  function overlayAboveReader() {
    var d = doc();
    if (!d) return false;
    var reader = byId('reader-modal');
    var ids = [
      'auth-modal',
      'credits-modal',
      'comic-info-modal',
      'create-modal',
      'contact-modal',
      'structure-builder-page',
      'nav-menu-dropdown'
    ];
    var i;
    for (i = 0; i < ids.length; i++) {
      var el = byId(ids[i]);
      if (!el) continue;
      if (ids[i] === 'comic-info-modal') {
        if (!(el.classList && el.classList.contains('is-open'))) continue;
      } else if (!isShownOverlay(el)) {
        continue;
      }
      if (reader && reader.contains && reader.contains(el)) continue;
      return true;
    }
    if (!d.querySelectorAll) return false;
    var nodes = d.querySelectorAll('.viewport-dialog, [class*="fixed inset-0"]');
    for (i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (!node || node.id === 'reader-modal') continue;
      if (reader && reader.contains && reader.contains(node)) continue;
      if (node.classList && node.classList.contains('viewport-dialog') && node.classList.contains('hidden')) continue;
      if (!isShownOverlay(node)) continue;
      if (node.classList && node.classList.contains('viewport-dialog')) {
        var styleDisplay = node.style && node.style.display;
        if (node.classList.contains('hidden')) continue;
        if (!styleDisplay && node.classList.contains('hidden')) continue;
      }
      return true;
    }
    return false;
  }

  function onKeyDown(event) {
    if (!readerOpen()) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (overlayAboveReader()) return;
    var key = event.key;
    if (key === '/') return;
    var target = event.target;
    if (isTypingTarget(target)) return;
    var scroll = byId('reader-scroll');
    if (!scroll) return;
    var active = doc() && doc().activeElement;
    if (active === scroll || (scroll.contains && active && scroll.contains(active) && active !== scroll)) {
      return;
    }
    var footer = byId('reader-choices-footer');
    if (footer && footer.contains && active && footer.contains(active)) return;

    var handled = false;
    if (key === 'PageDown') {
      scroll.scrollTop += Math.max(40, scroll.clientHeight * 0.9);
      handled = true;
    } else if (key === 'PageUp') {
      scroll.scrollTop -= Math.max(40, scroll.clientHeight * 0.9);
      handled = true;
    } else if (key === 'End') {
      scroll.scrollTop = scroll.scrollHeight;
      handled = true;
    } else if (key === 'Home') {
      scroll.scrollTop = 0;
      handled = true;
    } else if (key === 'ArrowDown') {
      scroll.scrollTop += 40;
      handled = true;
    } else if (key === 'ArrowUp') {
      scroll.scrollTop -= 40;
      handled = true;
    } else if (key === ' ' || key === 'Spacebar') {
      if (isActivatable(active) || isActivatable(target)) return;
      var pageStep = Math.max(40, scroll.clientHeight * 0.9);
      scroll.scrollTop += event.shiftKey ? -pageStep : pageStep;
      handled = true;
    }
    if (handled && event.preventDefault) event.preventDefault();
  }

  function onViewportChange() {
    if (!readerOpen()) return;
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      resizeTimer = null;
      if (!readerOpen()) return;
      if (revealed) {
        padScrollForFooter();
        return;
      }
      if (!imagesSettled && !timedOut) return;
      var token = renderToken;
      afterLayout(token, function () {
        if (token !== renderToken || revealed) return;
        if (isShortPage(byId('reader-scroll'))) showFooter('fade');
        else evaluate(token);
      });
    }, RESIZE_SETTLE_MS);
  }

  function bindWindowListeners() {
    if (listenersBound) return;
    var d = doc();
    if (!d || !d.addEventListener) return;
    listenersBound = true;
    d.addEventListener('keydown', onKeyDown);
    if (root.addEventListener) {
      root.addEventListener('resize', onViewportChange);
      root.addEventListener('orientationchange', onViewportChange);
    }
  }

  var api = {
    IMAGE_SETTLE_TIMEOUT_MS: IMAGE_SETTLE_TIMEOUT_MS,
    SHORT_PAGE_TOLERANCE_PX: SHORT_PAGE_TOLERANCE_PX,
    SLIDE_MS: SLIDE_MS,
    FADE_MS: FADE_MS,
    LIVE_REGION_TEXT: LIVE_REGION_TEXT,
    decideReveal: decideReveal,
    shouldAdjustScrollForReveal: shouldAdjustScrollForReveal,
    overlayAboveReader: overlayAboveReader,
    imageIsSettled: imageIsSettled,
    isShortPage: isShortPage,
    pageKey: pageKey,
    markRevealed: markRevealed,
    wasRevealed: wasRevealed,
    clearMemory: clearMemory,
    revealedCount: function () { return revealedPages.size; },
    onPageRendered: onPageRendered,
    onReaderOpened: onReaderOpened,
    onReaderClosed: onReaderClosed,
    revealNow: revealNow
  };

  root.PypChoiceReveal = api;
})(typeof window !== 'undefined' ? window : this);
