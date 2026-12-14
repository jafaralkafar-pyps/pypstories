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
  var provisionalReveal = false;
  var shortReveal = false;
  var sentinelReveal = false;
  var sentinelSeenAt = 0;
  var sentinelWaitTimer = null;
  var sentinelWaitDone = false;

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
    if (state.provisional && state.grewPastShort && !state.focusInFooter) return 'hidden';
    if (state.sentinelReveal && state.grewPastShort) return 'reveal-immediate';
    if (state.heightUnknown && !state.sentinelSeen) return 'hidden';
    if (state.reservedTall && state.timedOut && !state.sentinelSeen && !state.shortPage) return 'hidden';
    if (state.imagesSettled === false && !state.timedOut) return 'hidden';
    if (state.shortPage && state.heightUnknown) return 'hidden';
    if (state.shortPage && state.firstImageSettled === false && !state.timedOut) return 'hidden';
    if (state.shortPage) return 'reveal-immediate';
    if (state.sentinelSeen && state.intersectingSettled === false && !state.sentinelWaitDone) return 'hidden';
    if (state.sentinelSeen) return 'reveal-animated';
    return 'hidden';
  }

  function shouldRememberReveal(state) {
    state = state || {};
    if (state.provisional && !state.allImagesSettled) return false;
    if (state.provisional && state.allImagesSettled && state.shortPage) return true;
    if (state.sentinelSeen || state.sentinelReveal) return true;
    if (state.shortPage && state.allImagesSettled) return true;
    return false;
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

  function showFooter(mode, remember) {
    var modal = byId('reader-modal');
    var footer = byId('reader-choices-footer');
    if (!modal || !footer) return;
    revealed = true;
    revealMode = mode || 'immediate';
    provisionalReveal = remember === false;
    if (remember === false) shortReveal = true;
    modal.classList.remove('reader-choices-awaiting');
    modal.classList.remove('reader-choices-animate');
    modal.classList.remove('reader-choices-fade');
    modal.classList.remove('reader-choices-instant');
    modal.classList.add('reader-choices-shown');
    if (revealMode === 'animated') modal.classList.add('reader-choices-animate');
    else if (revealMode === 'fade') modal.classList.add('reader-choices-fade');
    else modal.classList.add('reader-choices-instant');
    setInert(footer, false);
    if (remember !== false && currentComicId != null && currentPageId != null) {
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
    provisionalReveal = false;
    shortReveal = false;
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
    if (sentinelWaitTimer) {
      clearTimeout(sentinelWaitTimer);
      sentinelWaitTimer = null;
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

  function stackImages() {
    var stack = byId('reader-image-stack');
    if (stack && stack.querySelectorAll) {
      return Array.prototype.slice.call(stack.querySelectorAll('img'));
    }
    var single = byId('reader-image');
    return single ? [single] : [];
  }

  function allImagesSettled() {
    if (!currentHasImage) return true;
    var imgs = stackImages();
    if (!imgs.length) return true;
    var i;
    for (i = 0; i < imgs.length; i++) {
      if (!imgs[i].complete) return false;
    }
    return true;
  }

  function firstImageSettled() {
    if (!currentHasImage) return true;
    var imgs = stackImages();
    if (!imgs.length) return true;
    return !!imgs[0].complete;
  }

  function heightsKnown() {
    var imgs = stackImages();
    var i;
    for (i = 0; i < imgs.length; i++) {
      var unknown = imgs[i].getAttribute && imgs[i].getAttribute('data-size-unknown') === '1';
      if (unknown && !imgs[i].complete) return false;
    }
    return true;
  }

  function focusInChoicesFooter() {
    var footer = byId('reader-choices-footer');
    var active = doc() && doc().activeElement;
    return !!(footer && active && footer.contains && footer.contains(active));
  }

  function intersectingImagesSettled() {
    var scroll = byId('reader-scroll');
    if (!scroll || !scroll.getBoundingClientRect) return allImagesSettled();
    var rootBox = scroll.getBoundingClientRect();
    var imgs = stackImages();
    var i;
    for (i = 0; i < imgs.length; i++) {
      if (!imgs[i].getBoundingClientRect) {
        if (!imgs[i].complete) return false;
        continue;
      }
      var box = imgs[i].getBoundingClientRect();
      var visible = box.bottom > rootBox.top && box.top < rootBox.bottom;
      if (visible && !imgs[i].complete) return false;
    }
    return true;
  }

  function maybeRehide(token) {
    if (token !== renderToken) return;
    if (!revealed || sentinelReveal || currentRevisited || currentImmediate) return;
    if (!provisionalReveal && !shortReveal) return;
    if (focusInChoicesFooter()) return;
    var scroll = byId('reader-scroll');
    if (!scroll) return;
    if (!isShortPage(scroll) && !sentinelIsVisible()) {
      if (currentComicId != null && currentPageId != null) {
        revealedPages.delete(pageKey(currentComicId, currentPageId));
      }
      hideFooter();
      observeSentinel(token);
    }
  }

  function tryRevealFromSentinel(token) {
    if (token !== renderToken || revealed) return;
    if (!heightsKnown()) return;
    if (!sentinelSeenAt) sentinelSeenAt = Date.now();
    var waited = Date.now() - sentinelSeenAt >= IMAGE_SETTLE_TIMEOUT_MS;
    if (waited) sentinelWaitDone = true;
    var settled = intersectingImagesSettled();
    var decision = decideReveal({
      observerSupported: true,
      imagesSettled: true,
      timedOut: timedOut,
      shortPage: false,
      sentinelSeen: true,
      intersectingSettled: settled,
      sentinelWaitDone: sentinelWaitDone || waited,
      revisited: currentRevisited,
      errorState: currentImmediate
    });
    if (decision === 'reveal-animated' || decision === 'reveal-immediate') {
      sentinelReveal = true;
      provisionalReveal = false;
      shortReveal = false;
      showFooter(decision === 'reveal-animated' ? 'animated' : 'fade', true);
      return;
    }
    if (!sentinelWaitTimer) {
      var left = Math.max(0, IMAGE_SETTLE_TIMEOUT_MS - (Date.now() - sentinelSeenAt));
      sentinelWaitTimer = setTimeout(function () {
        sentinelWaitTimer = null;
        sentinelWaitDone = true;
        tryRevealFromSentinel(token);
      }, left);
    }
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
      var entry = entries && entries[0];
      if (!entry || !entry.isIntersecting) return;
      tryRevealFromSentinel(token);
    }, { root: scroll, threshold: 0 });
    observer.observe(sentinel);
    if (sentinelIsVisible()) tryRevealFromSentinel(token);
  }

  function evaluate(token) {
    if (token !== renderToken) return;
    if (revealed) {
      maybeRehide(token);
      return;
    }
    var scroll = byId('reader-scroll');
    var known = heightsKnown();
    var firstReady = firstImageSettled() || timedOut;
    var short = isShortPage(scroll);
    if (currentHasImage && !firstReady) return;
    if (!known) {
      observeSentinel(token);
      return;
    }
    var decision = decideReveal({
      observerSupported: typeof root.IntersectionObserver === 'function',
      errorState: currentImmediate,
      revisited: currentRevisited,
      imagesSettled: firstReady,
      timedOut: timedOut,
      shortPage: short && known,
      heightUnknown: !known,
      reservedTall: !short,
      firstImageSettled: firstImageSettled(),
      sentinelSeen: false
    });
    if (decision === 'visible') {
      revealVisibleFallback();
      return;
    }
    if (decision === 'reveal-immediate') {
      var remember = shouldRememberReveal({
        provisional: !allImagesSettled(),
        allImagesSettled: allImagesSettled(),
        shortPage: true
      });
      showFooter('fade', remember);
      shortReveal = true;
      afterLayout(token, function () { maybeRehide(token); });
      setTimeout(function () { maybeRehide(token); }, 60);
      setTimeout(function () { maybeRehide(token); }, 240);
      return;
    }
    if (decision === 'hidden' && (firstReady || timedOut)) {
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
        maybeRehide(token);
        return;
      }
      afterLayout(token, function () { evaluate(token); });
    });
    contentObserver.observe(content);
    var ad = byId('reader-ad');
    if (ad) contentObserver.observe(ad);
  }

  function waitForImage(token, done) {
    var imgs = stackImages();
    if (!currentHasImage || !imgs.length) {
      imagesSettled = true;
      done();
      return;
    }
    var listeners = [];
    function finish() {
      if (token !== renderToken) return;
      if (firstImageSettled()) imagesSettled = true;
      done();
      if (revealed) maybeRehide(token);
      else afterLayout(token, function () { evaluate(token); });
      if (sentinelSeenAt && !revealed) tryRevealFromSentinel(token);
    }
    imgs.forEach(function (img) {
      if (!img || !img.addEventListener) return;
      img.addEventListener('load', finish);
      img.addEventListener('error', finish);
      listeners.push(img);
    });
    imageCleanup = function () {
      listeners.forEach(function (img) {
        img.removeEventListener('load', finish);
        img.removeEventListener('error', finish);
      });
    };
    if (firstImageSettled()) {
      imagesSettled = true;
      done();
    }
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
      var imageCount = 0;
      if (page && Array.isArray(page.images)) imageCount = page.images.length;
      else if (page && page.image_path) imageCount = 1;
      currentHasImage = imageCount > 0;
      currentImmediate = !!opts.immediate;
      currentRevisited = !currentImmediate && wasRevealed(currentComicId, currentPageId);
      imagesSettled = false;
      timedOut = false;
      provisionalReveal = false;
      shortReveal = false;
      sentinelReveal = false;
      sentinelSeenAt = 0;
      sentinelWaitDone = false;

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
        maybeRehide(renderToken);
        return;
      }
      if (currentHasImage && !firstImageSettled() && !timedOut) return;
      var token = renderToken;
      afterLayout(token, function () {
        if (token !== renderToken || revealed) return;
        evaluate(token);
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
    shouldRememberReveal: shouldRememberReveal,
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
