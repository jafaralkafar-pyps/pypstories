
    // Tailwind script
    function initTailwind() {
      document.documentElement.style.setProperty('--accent', '#3b82f6');
    }

    // State
    let currentUser = null;
    let currentComicId = null;
    let currentPages = [];
    let currentReaderPage = null;
    let readerFromEditor = false;
    let allComics = [];
    let previousView = 'home'; // for restoring after reader or editor
    let catalogMode = 'home'; // 'home' (hero) or 'browse' (no hero)
    let adsenseConfig = { enabled: false, client: '', slot: '' };
    let adsenseScriptLoading = null;

    async function loadPublicConfig() {
      try {
        const res = await fetch('/api/public-config');
        const data = await res.json();
        if (data && data.adsense) {
          adsenseConfig = {
            enabled: !!data.adsense.enabled,
            client: data.adsense.client || '',
            slot: data.adsense.slot || '',
          };
        }
        window.__tutorialVideoUrl = (data && data.tutorialVideoUrl) || '';
        uploadLimits = normalizeUploadLimits(data && data.uploads);
      } catch (e) {
        console.warn('[config] public-config failed', e);
      }
    }

    let uploadLimits = null;

    function normalizeUploadLimits(uploads) {
      if (window.PypUploads) return window.PypUploads.normalize(uploads);
      return {
        formats: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
        max_mb: 25,
        max_files: 25,
        max_batch_mb: 100,
      };
    }

    async function loadUploadLimits() {
      if (uploadLimits) return uploadLimits;
      try {
        const res = await fetch('/api/public-config');
        const data = await res.json();
        uploadLimits = normalizeUploadLimits(data && data.uploads);
      } catch (e) {
        uploadLimits = normalizeUploadLimits(null);
      }
      return uploadLimits;
    }

    function showToast(message, kind) {
      let stack = document.getElementById('pyp-toast-stack');
      if (!stack) {
        stack = document.createElement('div');
        stack.id = 'pyp-toast-stack';
        stack.setAttribute('aria-live', 'polite');
        document.body.appendChild(stack);
      }
      const toast = document.createElement('div');
      toast.className = 'pyp-toast pyp-toast-' + (kind === 'success' || kind === 'error' ? kind : 'info');
      toast.setAttribute('role', 'status');
      const text = document.createElement('span');
      text.textContent = message == null ? '' : String(message);
      const close = document.createElement('button');
      close.type = 'button';
      close.setAttribute('aria-label', 'Dismiss');
      close.textContent = '✕';
      const remove = () => { if (toast.parentNode) toast.remove(); };
      close.addEventListener('click', remove);
      toast.appendChild(text);
      toast.appendChild(close);
      stack.appendChild(toast);
      setTimeout(remove, 5000);
    }

    function setUploadMessage(el, message) {
      if (!el) return;
      el.textContent = message || '';
      el.classList.toggle('hidden', !message);
    }

    function ensureAdSenseScript() {
      // Script may already be in index.html <head> for AdSense site verification
      const headScript = document.querySelector('script[src*="pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"]');
      if (headScript || window.adsbygoogle) {
        return Promise.resolve(true);
      }
      if (!adsenseConfig.enabled || !adsenseConfig.client) return Promise.resolve(false);
      if (adsenseScriptLoading) return adsenseScriptLoading;

      adsenseScriptLoading = new Promise((resolve) => {
        const s = document.createElement('script');
        s.async = true;
        s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(adsenseConfig.client)}`;
        s.crossOrigin = 'anonymous';
        s.dataset.adsenseLoader = '1';
        s.onload = () => resolve(true);
        s.onerror = () => resolve(false);
        document.head.appendChild(s);
      });
      return adsenseScriptLoading;
    }

    /**
     * Exactly one AdSense unit in the reader, only when there is real story content.
     * Avoids "ads without publisher content" on empty/shell screens.
     */
    async function updateReaderAd() {
      const adContainer = document.getElementById('reader-ad');
      if (!adContainer) return;

      const isOwner = currentUser && readerComic && (
        readerComic.author === currentUser.username ||
        Number(readerComic.user_id) === Number(currentUser.id)
      );

      const page = currentReaderPage;
      const hasPublisherContent = !!(
        page &&
        readerComic &&
        readerComic.status === 'published' &&
        ((page.image_path && String(page.image_path).trim()) ||
          (page.text_content && String(page.text_content).trim().length > 40) ||
          (page.title && String(page.title).trim().length > 0 && page.image_path))
      );

      if (!adsenseConfig.enabled || !adsenseConfig.client || !adsenseConfig.slot || isOwner || !hasPublisherContent) {
        adContainer.classList.add('hidden');
        adContainer.innerHTML = '';
        return;
      }

      const ready = await ensureAdSenseScript();
      adContainer.classList.remove('hidden');
      adContainer.innerHTML = `
        <div class="text-[10px] text-slate-500 mb-1.5">Advertisement</div>
        <ins class="adsbygoogle"
             style="display:block;min-height:100px;background:#0f172a;border-radius:12px;"
             data-ad-client="${adsenseConfig.client}"
             data-ad-slot="${adsenseConfig.slot}"
             data-ad-format="auto"
             data-full-width-responsive="true"></ins>
      `;

      if (!ready) return;
      try {
        (window.adsbygoogle = window.adsbygoogle || []).push({});
      } catch (e) {
        console.warn('[Ads] push failed', e);
      }
    }

    function hideMainViews() {
      const account = document.getElementById('view-account');
      if (account && !account.classList.contains('hidden')) flushNoticeMarkRead();
      ['view-catalog', 'view-my-comics', 'view-purchased', 'view-admin-reviews', 'view-account'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
      });
    }

    function isCatalogVisible() {
      const catalog = document.getElementById('view-catalog');
      return catalog && !catalog.classList.contains('hidden');
    }

    function rememberCurrentView() {
      if (isCatalogVisible()) {
        previousView = catalogMode;
      } else if (!document.getElementById('view-my-comics')?.classList.contains('hidden')) {
        previousView = 'my-comics';
      } else if (!document.getElementById('view-purchased')?.classList.contains('hidden')) {
        previousView = 'purchased';
      } else if (!document.getElementById('view-admin-reviews')?.classList.contains('hidden')) {
        previousView = 'admin-reviews';
      } else if (!document.getElementById('view-account')?.classList.contains('hidden')) {
        previousView = 'account';
      } else if (!document.getElementById('create-modal')?.classList.contains('hidden')) {
        previousView = 'edit';
      }
    }

    function restorePreviousView() {
      if (previousView === 'edit' && editingComicId) {
        document.getElementById('reader-modal').classList.add('hidden');
        document.getElementById('create-modal').classList.remove('hidden');
        document.getElementById('create-form').classList.add('hidden');
        document.getElementById('create-form-actions')?.classList.add('hidden');
        document.getElementById('editor-section').classList.remove('hidden');
        document.getElementById('navbar').classList.remove('hidden');
        return;
      }
      if (previousView === 'my-comics') {
        showMyComics();
      } else if (previousView === 'purchased') {
        showPurchased();
      } else if (previousView === 'admin-reviews') {
        showAdminReviews();
      } else if (previousView === 'account') {
        showAccount();
      } else if (previousView === 'browse') {
        showBrowse();
      } else {
        showHome();
      }
    }

    async function closeStructureBuilder(options = {}) {
      const el = document.getElementById('structure-builder-page');
      if (!el) return;
      if (options.save !== false && typeof window.__saveStoryStructure === 'function') {
        try { await window.__saveStoryStructure(); } catch (e) { console.error(e); }
      }
      window.__saveStoryStructure = null;
      el.remove();
    }

    /** When set, Browse lists only this creator's published works (/search/username). */
    let authorFilter = '';

    function creatorSharePath(username) {
      const u = String(username || '').trim();
      if (!u) return '';
      return `/search/${encodeURIComponent(u)}`;
    }

    function updateAuthorBrowseBanner() {
      const banner = document.getElementById('browse-author-banner');
      const nameEl = document.getElementById('browse-author-name');
      const heading = document.getElementById('browse-heading');
      if (!banner || !nameEl) return;
      if (authorFilter) {
        banner.classList.remove('hidden');
        nameEl.textContent = '@' + authorFilter;
        if (heading && catalogMode === 'browse') {
          heading.textContent = 'Stories by @' + authorFilter;
        }
      } else {
        banner.classList.add('hidden');
        nameEl.textContent = '';
        if (heading && catalogMode === 'browse') {
          heading.textContent = 'Browse interactive stories & comics';
        }
      }
    }

    function clearAuthorFilter() {
      authorFilter = '';
      const search = document.getElementById('search-input');
      if (search) search.value = '';
      updateAuthorBrowseBanner();
      if (window.history && window.history.replaceState) {
        window.history.replaceState({}, document.title, '/browse' === window.location.pathname ? '/browse' : window.location.pathname === '/' ? '/' : '/');
        // Prefer clean browse path when clearing a creator search
        if (window.location.pathname.startsWith('/search/')) {
          window.history.replaceState({}, document.title, '/');
        }
      }
      showBrowse();
    }

    /** Open Browse filtered to a creator's published stories (share link target). */
    function showCreatorPublished(username) {
      const u = String(username || '').trim();
      if (!u || !/^[a-zA-Z0-9_-]{1,32}$/.test(u)) {
        showBrowse();
        return;
      }
      authorFilter = u;
      const search = document.getElementById('search-input');
      if (search) search.value = '';
      showCatalog('browse');
    }

    function showCatalog(mode) {
      // Fire-and-forget save+close so navbar works from Structure page
      closeStructureBuilder({ save: true });
      document.getElementById('reader-modal').classList.add('hidden');
      document.getElementById('create-modal').classList.add('hidden');
      document.getElementById('navbar').classList.remove('hidden');
      hideMainViews();
      document.getElementById('view-catalog').classList.remove('hidden');

      catalogMode = mode;
      const hero = document.getElementById('home-hero');
      const browseHeading = document.getElementById('browse-heading');
      const seoAbout = document.getElementById('seo-about');
      if (mode === 'home') {
        // Home shows full catalog; drop author filter so landing stays general
        if (authorFilter && !window.location.pathname.startsWith('/search/')) {
          authorFilter = '';
        }
        hero.classList.remove('hidden');
        browseHeading.classList.add('hidden');
        if (seoAbout) seoAbout.classList.remove('hidden');
        document.getElementById('browse-author-banner')?.classList.add('hidden');
      } else {
        hero.classList.add('hidden');
        browseHeading.classList.remove('hidden');
        if (seoAbout) seoAbout.classList.add('hidden');
        updateAuthorBrowseBanner();
      }
      guardSearchAgainstAutofill();
      loadComics();
    }

    function debounceSearch() {
      clearTimeout(window.searchTimeout);
      window.searchTimeout = setTimeout(() => loadComics(), 220);
    }

    /** Chrome/password managers often dump the saved email into the story search box. */
    function scrubSearchAutofill() {
      const el = document.getElementById('search-input');
      if (!el) return;
      const v = (el.value || '').trim();
      // Clear values that look like an email, not a story title search
      if (v.includes('@') || (v.includes('.') && /\S+@\S+/.test(v))) {
        el.value = '';
      }
    }

    function guardSearchAgainstAutofill() {
      scrubSearchAutofill();
      // Autofill often runs after load (async)
      [50, 200, 500, 1000, 2000].forEach((ms) => setTimeout(scrubSearchAutofill, ms));
      const el = document.getElementById('search-input');
      if (el && !el.dataset.autofillGuard) {
        el.dataset.autofillGuard = '1';
        el.addEventListener('animationstart', scrubSearchAutofill); // Chrome autofill animation
        el.addEventListener('change', scrubSearchAutofill);
      }
    }

    // Navbar + Auth UI
    async function updateAuthUI() {
      const container = document.getElementById('auth-section');

      try {
        const res = await fetch('/api/me');
        const data = await res.json();
        currentUser = data.user;

        if (currentUser) {
          const displayName = currentUser.username || (currentUser.email ? currentUser.email.split('@')[0] : 'User');
          const emailOrName = currentUser.username || currentUser.email || 'User';
          const initial = (emailOrName)[0].toUpperCase();
          const verifiedBadge = currentUser.email_verified ? '' : ' <span class="text-[10px] text-amber-400">(unverified)</span>';
          const isStaff = currentUser.role === 'admin' || currentUser.role === 'editor';
          const bal = ((currentUser.credit_balance_cents || 0) / 100).toFixed(2);
          // Desktop: full buttons. Mobile: menu dropdown.
          // Use custom .nav-desktop-only / .nav-mobile-only (built CSS lacks md:inline-flex).
          container.innerHTML = `
            <div class="flex items-center gap-1.5 sm:gap-2 justify-end">
              <button type="button" onclick="showCreditsModal()" class="nav-desktop-only text-xs px-2 py-1.5 hover:bg-slate-800 rounded-xl border border-slate-700" title="Credits">$${bal}</button>
              <div onclick="showAccountModal()" class="nav-desktop-only nav-desktop-flex cursor-pointer items-center gap-2 bg-slate-900 hover:bg-slate-800 px-3 py-1 rounded-2xl text-sm">
                <div class="w-6 h-6 bg-slate-700 rounded-full flex items-center justify-center text-[10px]">${initial}</div>
                <span class="font-medium max-w-[8rem] truncate">${displayName}${verifiedBadge}</span>
                <span data-notice-count class="hidden ml-1 text-[10px] px-2 py-0.5 bg-blue-600 text-white rounded-full"></span>
              </div>
              <button type="button" onclick="showMyComics()" class="nav-desktop-only text-xs px-2 py-1.5 hover:bg-slate-800 rounded-xl border border-slate-700">My Stories</button>
              <button type="button" onclick="showPurchased()" class="nav-desktop-only text-xs px-2 py-1.5 hover:bg-slate-800 rounded-xl border border-slate-700">My Library</button>
              ${isStaff ? '<button type="button" onclick="showAdminReviews()" class="nav-desktop-only text-xs px-2 py-1.5 hover:bg-slate-800 rounded-xl border border-slate-700">Review Queue</button>' : ''}
              <button type="button" onclick="logout()" class="nav-desktop-only text-xs px-3 py-1.5 hover:bg-slate-800 rounded-xl border border-slate-700">Log out</button>

              <div id="nav-user-menu" class="nav-mobile-only relative">
                <button type="button" id="nav-menu-btn"
                  class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl border border-slate-600 bg-slate-900 hover:bg-slate-800 text-xs font-medium"
                  aria-expanded="false" aria-haspopup="true" aria-controls="nav-menu-dropdown">
                  <span class="w-6 h-6 bg-slate-700 rounded-full flex items-center justify-center text-[10px] flex-shrink-0">${initial}</span>
                  <span class="max-w-[5.5rem] truncate">${displayName}</span>
                  <span data-notice-count class="hidden ml-1 text-[10px] px-2 py-0.5 bg-blue-600 text-white rounded-full"></span>
                  <svg class="w-3.5 h-3.5 text-slate-400 flex-shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.17l3.71-3.94a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clip-rule="evenodd"/></svg>
                </button>
                <div id="nav-menu-dropdown"
                  class="hidden absolute right-0 top-full mt-1.5 w-52 py-1.5 rounded-2xl border border-slate-700 bg-slate-900 shadow-xl z-[60]">
                  <div class="px-3 py-2 border-b border-slate-800 text-[11px] text-slate-500">Credits: $${bal}</div>
                  <button type="button" class="nav-menu-item" data-nav-action="credits">Add / manage credits</button>
                  <button type="button" class="nav-menu-item" data-nav-action="account">Account <span data-notice-count class="hidden ml-1 text-[10px] px-2 py-0.5 bg-blue-600 text-white rounded-full"></span></button>
                  <button type="button" class="nav-menu-item" data-nav-action="stories">My Stories</button>
                  <button type="button" class="nav-menu-item" data-nav-action="library">My Library</button>
                  ${isStaff ? '<button type="button" class="nav-menu-item" data-nav-action="review">Review Queue</button>' : ''}
                  <div class="my-1 border-t border-slate-800"></div>
                  <button type="button" class="nav-menu-item text-red-300" data-nav-action="logout">Log out</button>
                </div>
              </div>
            </div>
          `;
          wireNavUserMenu();
          refreshNoticeBadge();
          bindNoticeRefresh();
        } else {
          bindNoticeRefresh();
          container.innerHTML = `
            <div class="flex items-center gap-1.5 sm:gap-2">
              <button type="button" onclick="showAuthModal('login')" class="px-2.5 sm:px-4 py-1 sm:py-1.5 text-xs sm:text-sm font-medium border border-slate-600 rounded-2xl hover:bg-slate-900">Log in</button>
              <button type="button" onclick="showAuthModal('register')" class="px-2.5 sm:px-4 py-1 sm:py-1.5 text-xs sm:text-sm font-medium bg-white text-slate-900 rounded-2xl hover:bg-slate-100">Sign up</button>
            </div>`;
        }
      } catch (e) {
        container.innerHTML = `
          <div class="flex items-center gap-1.5 sm:gap-2">
            <button type="button" onclick="showAuthModal('login')" class="px-2.5 sm:px-4 py-1 sm:py-1.5 text-xs sm:text-sm font-medium border border-slate-600 rounded-2xl hover:bg-slate-900">Log in</button>
            <button type="button" onclick="showAuthModal('register')" class="px-2.5 sm:px-4 py-1 sm:py-1.5 text-xs sm:text-sm font-medium bg-white text-slate-900 rounded-2xl hover:bg-slate-100">Sign up</button>
          </div>`;
        bindNoticeRefresh();
      }
    }

    let noticePollTimer = null;
    let noticeMarkReadTimer = null;
    let noticePollBound = false;

    function bindNoticeRefresh() {
      if (!noticePollBound) {
        noticePollBound = true;
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible' && currentUser) refreshNoticeBadge();
        });
        window.addEventListener('focus', function () {
          if (currentUser) refreshNoticeBadge();
        });
      }
      if (noticePollTimer) {
        clearInterval(noticePollTimer);
        noticePollTimer = null;
      }
      if (!currentUser) return;
      noticePollTimer = setInterval(function () {
        if (!currentUser || document.visibilityState === 'hidden') return;
        refreshNoticeBadge();
      }, 60000);
    }

    function scheduleNoticeMarkRead() {
      if (noticeMarkReadTimer) clearTimeout(noticeMarkReadTimer);
      noticeMarkReadTimer = setTimeout(function () {
        noticeMarkReadTimer = null;
        markDisplayedNoticesRead();
      }, 2000);
    }

    function flushNoticeMarkRead() {
      if (!noticeMarkReadTimer) return;
      clearTimeout(noticeMarkReadTimer);
      noticeMarkReadTimer = null;
      markDisplayedNoticesRead();
    }

    function markDisplayedNoticesRead() {
      if (!currentUser) return;
      fetch('/api/notifications/read-all', { method: 'POST' })
        .then(function (res) { if (res.ok) refreshNoticeBadge(); })
        .catch(function () {});
    }

    async function refreshNoticeBadge() {
      const badges = document.querySelectorAll('[data-notice-count]');
      if (!badges.length || !currentUser) return;
      try {
        const res = await fetch('/api/notifications');
        if (!res.ok) return;
        const data = await res.json();
        const count = Number(data.unread_count) || 0;
        const label = count > 9 ? '9+' : String(count);
        badges.forEach((el) => {
          if (count > 0) {
            el.textContent = label;
            el.classList.remove('hidden');
          } else {
            el.textContent = '';
            el.classList.add('hidden');
          }
        });
      } catch (e) {}
    }

    function placeAccountNotice(notice) {
      const card = window.PypNotices.renderNotice(notice, {
        onRead: async () => {
          const res = await fetch('/api/notifications/' + notice.id + '/read', { method: 'POST' });
          if (!res.ok) return;
          notice.unread = false;
          const data = await res.json().catch(() => ({}));
          if (data.read_at) notice.read_at = data.read_at;
          const replacement = placeAccountNotice(notice);
          card.replaceWith(replacement);
          refreshNoticeBadge();
        },
        onDismiss: () => card.remove(),
        onOpen: (href) => {
          const comicId = myStoriesComicId(href);
          if (comicId) {
            if (window.history && typeof window.history.pushState === 'function') {
              window.history.pushState({}, document.title, href);
            }
            openMyStoriesFromLink(comicId);
            return;
          }
          window.location.assign(href);
        },
      });
      return card;
    }

    async function loadAccountNotices() {
      const list = document.getElementById('account-notices-list');
      const empty = document.getElementById('account-notices-empty');
      if (!list || !window.PypNotices) return;
      while (list.firstChild) list.removeChild(list.firstChild);
      try {
        const res = await fetch('/api/notifications');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (empty) {
            empty.textContent = data.error || 'Could not load notices.';
            empty.classList.remove('hidden');
          }
          return;
        }
        const items = Array.isArray(data.notifications) ? data.notifications : [];
        if (empty) {
          empty.textContent = 'No notices.';
          empty.classList.toggle('hidden', items.length > 0);
        }
        items.forEach((notice) => list.appendChild(placeAccountNotice(notice)));
        if (items.some((notice) => notice.unread)) scheduleNoticeMarkRead();
      } catch (e) {
        if (empty) {
          empty.textContent = 'Could not load notices.';
          empty.classList.remove('hidden');
        }
      }
    }

    function setNotifyStatus(message, ok) {
      const status = document.getElementById('admin-notify-status');
      if (!status) return;
      status.textContent = message || '';
      status.classList.remove('hidden', 'text-red-400', 'text-emerald-400');
      if (!message) {
        status.classList.add('hidden');
        return;
      }
      status.classList.add(ok ? 'text-emerald-400' : 'text-red-400');
    }

    function wireAdminNotify() {
      const panel = document.getElementById('admin-notify-panel');
      if (!panel) return;
      const isAdmin = currentUser && currentUser.role === 'admin';
      panel.classList.toggle('hidden', !isAdmin);
      if (!isAdmin || panel.dataset.wired) return;
      panel.dataset.wired = '1';
      let selectedUser = null;
      const results = document.getElementById('admin-notify-results');
      const selected = document.getElementById('admin-notify-selected');

      document.getElementById('admin-notify-search').onclick = async () => {
        setNotifyStatus('', true);
        selectedUser = null;
        if (selected) selected.textContent = '';
        while (results.firstChild) results.removeChild(results.firstChild);
        const q = document.getElementById('admin-notify-query').value.trim();
        const res = await fetch('/api/admin/notifications/users?q=' + encodeURIComponent(q));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return setNotifyStatus(data.error || 'Could not search users.', false);
        const users = Array.isArray(data.users) ? data.users : [];
        if (!users.length) return setNotifyStatus('No matching users.', false);
        users.forEach((user) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'block w-full text-left text-sm px-3 py-1.5 border border-slate-700 rounded-xl';
          const name = user.username ? '@' + user.username : 'User ' + user.id;
          button.textContent = name + ' · ' + (user.email || '');
          button.onclick = () => {
            selectedUser = user;
            if (selected) selected.textContent = 'Sending to ' + button.textContent;
            setNotifyStatus('', true);
          };
          results.appendChild(button);
        });
      };

      document.getElementById('admin-notify-send').onclick = async () => {
        if (!selectedUser) return setNotifyStatus('Choose a user first.', false);
        const res = await fetch('/api/admin/notifications', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: selectedUser.id,
            title: document.getElementById('admin-notify-title').value,
            body: document.getElementById('admin-notify-body').value,
            link_url: document.getElementById('admin-notify-link').value,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return setNotifyStatus(data.error || 'Could not send notice.', false);
        document.getElementById('admin-notify-title').value = '';
        document.getElementById('admin-notify-body').value = '';
        document.getElementById('admin-notify-link').value = '';
        setNotifyStatus('Notice sent.', true);
      };

      selectNotifyUser = (user) => {
        if (!user || !user.id) return;
        selectedUser = user;
        const name = user.username ? '@' + user.username : 'User ' + user.id;
        if (selected) selected.textContent = 'Sending to ' + name + ' · ' + (user.email || '');
        setNotifyStatus('', true);
        panel.classList.remove('hidden');
        const title = document.getElementById('admin-notify-title');
        if (title) title.focus();
        panel.scrollIntoView({ block: 'start' });
      };
    }

    let selectNotifyUser = () => {};
    let contactOldestId = null;
    let contactListGen = 0;

    function loadAdminContactMessages(beforeId) {
      const panel = document.getElementById('admin-contact-panel');
      if (!panel) return;
      const isAdmin = currentUser && currentUser.role === 'admin';
      panel.classList.toggle('hidden', !isAdmin);
      if (!isAdmin) return;
      const list = document.getElementById('admin-contact-list');
      const empty = document.getElementById('admin-contact-empty');
      const older = document.getElementById('admin-contact-older');
      if (!list) return;
      if (older && older.dataset.wired !== '1') {
        older.dataset.wired = '1';
        older.onclick = () => {
          if (contactOldestId) loadAdminContactMessages(contactOldestId);
        };
      }
      const append = beforeId != null && beforeId !== '';
      const gen = ++contactListGen;
      if (!append) {
        list.textContent = '';
        contactOldestId = null;
        if (older) older.classList.add('hidden');
      }
      let url = '/api/admin/contact-messages';
      if (append) url += '?before=' + encodeURIComponent(beforeId);
      fetch(url)
        .then((res) => res.json().catch(() => ({})).then((data) => ({ ok: res.ok, data })))
        .then(({ ok, data }) => {
          if (gen !== contactListGen) return;
          const messages = ok && Array.isArray(data.messages) ? data.messages : [];
          if (!append) list.textContent = '';
          if (empty) {
            if (!ok) {
              empty.textContent = data.error || 'Could not load contact messages.';
              empty.classList.remove('hidden');
            } else if (!append) {
              empty.textContent = 'No contact messages.';
              empty.classList.toggle('hidden', messages.length > 0);
            }
          }
          messages.forEach((item) => {
            const card = document.createElement('article');
            card.className = 'border border-slate-800 rounded-2xl p-3';
            const who = document.createElement('p');
            who.className = 'text-sm text-slate-200';
            const linked = item.username ? ' · @' + item.username : ' · No account linked';
            who.textContent = (item.name || '') + ' · ' + (item.email || '') + linked;
            const when = document.createElement('p');
            when.className = 'text-xs text-slate-500 mt-1';
            when.textContent = item.created_label || '';
            card.appendChild(who);
            card.appendChild(when);
            if (item.flagged) {
              const badge = document.createElement('p');
              badge.className = 'mt-1 text-xs text-amber-300';
              badge.textContent = 'Flagged: ' + (item.flag_reason || '');
              card.appendChild(badge);
            }
            const body = document.createElement('p');
            body.className = 'text-sm text-slate-300 whitespace-pre-line mt-2';
            body.textContent = item.message || '';
            card.appendChild(body);
            if (item.user_id && item.username) {
              const button = document.createElement('button');
              button.type = 'button';
              button.className = 'mt-3 px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-xl text-sm font-medium';
              button.textContent = 'Send notice';
              button.onclick = () => {
                selectNotifyUser({
                  id: item.user_id,
                  username: item.username,
                  email: item.account_email || item.email || '',
                });
              };
              card.appendChild(button);
            }
            list.appendChild(card);
          });
          if (messages.length) contactOldestId = messages[messages.length - 1].id;
          if (older) older.classList.toggle('hidden', !(ok && data.has_more === true));
        })
        .catch(() => {
          if (gen !== contactListGen) return;
          if (empty) {
            empty.textContent = 'Could not load contact messages.';
            empty.classList.remove('hidden');
          }
        });
    }

    function closeNavUserMenu() {
      const dd = document.getElementById('nav-menu-dropdown');
      const btn = document.getElementById('nav-menu-btn');
      if (dd) dd.classList.add('hidden');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function wireNavUserMenu() {
      const root = document.getElementById('nav-user-menu');
      const btn = document.getElementById('nav-menu-btn');
      const dd = document.getElementById('nav-menu-dropdown');
      if (!root || !btn || !dd) return;

      btn.onclick = (e) => {
        e.stopPropagation();
        const open = dd.classList.toggle('hidden') === false;
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      };

      dd.querySelectorAll('[data-nav-action]').forEach((item) => {
        item.onclick = (e) => {
          e.stopPropagation();
          const action = item.dataset.navAction;
          closeNavUserMenu();
          if (action === 'credits') showCreditsModal();
          else if (action === 'account') showAccountModal();
          else if (action === 'stories') showMyComics();
          else if (action === 'library') showPurchased();
          else if (action === 'review') showAdminReviews();
          else if (action === 'logout') logout();
        };
      });

      if (!document.body.dataset.navMenuOutside) {
        document.body.dataset.navMenuOutside = '1';
        document.addEventListener('click', (e) => {
          const menu = document.getElementById('nav-user-menu');
          if (menu && !menu.contains(e.target)) closeNavUserMenu();
        });
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') closeNavUserMenu();
        });
      }
    }

    function showAuthModal(tab) {
      if (typeof window.ensurePrivatePanels === 'function') window.ensurePrivatePanels();
      document.getElementById('auth-modal').classList.remove('hidden');
      clearAuthForms();
      switchAuthTab(tab === 'register' ? 'register' : 'login');
    }

    function clearAuthForms() {
      const inputs = [
        'login-email', 'login-password',
        'reg-email', 'reg-username', 'reg-password', 'reg-password2',
        'forgot-email',
        'reset-password', 'reset-password2'
      ];
      inputs.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });

      const errorEls = ['login-error', 'reg-error', 'forgot-error', 'reset-error'];
      errorEls.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
          el.textContent = '';
          el.classList.add('hidden');
        }
      });

      const successEl = document.getElementById('forgot-success');
      if (successEl) {
        successEl.textContent = '';
        successEl.classList.add('hidden');
      }

      const resendStatus = document.getElementById('login-resend-status');
      if (resendStatus) {
        resendStatus.textContent = '';
        resendStatus.classList.add('hidden');
        resendStatus.classList.remove('text-red-400');
        resendStatus.classList.add('text-emerald-400');
      }
    }

    function closeAuthModal() {
      document.getElementById('auth-modal').classList.add('hidden');
      clearAuthForms();
    }

    function switchAuthTab(tab) {
      // Hide all auth forms
      document.getElementById('login-form').classList.add('hidden');
      document.getElementById('register-form').classList.add('hidden');
      document.getElementById('forgot-password-form').classList.add('hidden');
      document.getElementById('reset-password-form').classList.add('hidden');
      const inbox = document.getElementById('check-inbox-panel');
      if (inbox) inbox.classList.add('hidden');

      const tabLogin = document.getElementById('tab-login');
      const tabReg = document.getElementById('tab-register');

      if (tab === 'login') {
        document.getElementById('login-form').classList.remove('hidden');
        tabLogin.classList.add('border-b-2', 'border-blue-500');
        tabLogin.classList.remove('text-slate-400');
        tabReg.classList.remove('border-b-2', 'border-blue-500');
        tabReg.classList.add('text-slate-400');
      } else if (tab === 'register') {
        document.getElementById('register-form').classList.remove('hidden');
        tabReg.classList.add('border-b-2', 'border-blue-500');
        tabReg.classList.remove('text-slate-400');
        tabLogin.classList.remove('border-b-2', 'border-blue-500');
        tabLogin.classList.add('text-slate-400');
      } else if (tab === 'inbox') {
        if (inbox) inbox.classList.remove('hidden');
        tabLogin.classList.remove('border-b-2', 'border-blue-500');
        tabLogin.classList.add('text-slate-400');
        tabReg.classList.remove('border-b-2', 'border-blue-500');
        tabReg.classList.add('text-slate-400');
      }
    }

    function showForgotPassword() {
      document.getElementById('login-form').classList.add('hidden');
      document.getElementById('register-form').classList.add('hidden');
      const inbox = document.getElementById('check-inbox-panel');
      if (inbox) inbox.classList.add('hidden');
      document.getElementById('forgot-password-form').classList.remove('hidden');
    }

    async function login() {
      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;
      const rememberMe = document.getElementById('login-remember') ? document.getElementById('login-remember').checked : true;
      const errorEl = document.getElementById('login-error');
      errorEl.classList.add('hidden');
      
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ email, password, rememberMe })
      });
      const data = await res.json();
      
      if (data.error) {
        errorEl.textContent = data.error;
        errorEl.classList.remove('hidden');
        if (data.requiresVerification) {
          errorEl.textContent += ' Use “Resend verification email” below. Also check your spam/junk folder.';
        }
        return;
      }
      closeAuthModal();
      await updateAuthUI();
      showHome();
    }

    async function register() {
      const email = document.getElementById('reg-email').value.trim();
      const username = document.getElementById('reg-username').value.trim();
      const pw = document.getElementById('reg-password').value;
      const pw2 = document.getElementById('reg-password2').value;
      const errorEl = document.getElementById('reg-error');
      errorEl.classList.add('hidden');

      if (!email || !pw) {
        errorEl.textContent = 'Email and password are required';
        errorEl.classList.remove('hidden');
        return;
      }
      if (pw !== pw2) {
        errorEl.textContent = "Passwords don't match";
        errorEl.classList.remove('hidden');
        return;
      }
      if (pw.length < 8) {
        errorEl.textContent = "Password must be at least 8 characters";
        errorEl.classList.remove('hidden');
        return;
      }
      if (username) {
        if (username.length < 3 || username.length > 24) {
          errorEl.textContent = 'Display name must be 3–24 characters';
          errorEl.classList.remove('hidden');
          return;
        }
        if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
          errorEl.textContent = 'Display name can only use letters, numbers, underscores, and hyphens';
          errorEl.classList.remove('hidden');
          return;
        }
      }
      
      const res = await fetch('/api/register', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ email, username, password: pw })
      });
      const data = await res.json();
      
      if (data.error) {
        // Account already exists (often unverified from an earlier attempt)
        if (res.status === 409) {
          errorEl.textContent = data.error + ' Check spam/junk, or switch to Log in and use Resend verification email.';
        } else {
          errorEl.textContent = data.error;
        }
        errorEl.classList.remove('hidden');
        return;
      }

      const loginEmail = document.getElementById('login-email');
      if (loginEmail) loginEmail.value = email;
      showCheckInbox(email);
      if (data.email_sent === false) {
        showInboxSendFailure(data.message || 'Account created, but we could not send the verification email. Use Resend, and check your spam/junk folder.');
        return;
      }
      armResendCooldown(60, {
        kind: 'ok',
        statusText: function (seconds) { return 'Sent. You can resend in ' + seconds + 's'; },
      });
    }

    function showInboxSendFailure(message) {
      if (resendCooldownTimer) {
        clearInterval(resendCooldownTimer);
        resendCooldownTimer = null;
      }
      resendButtons().forEach(function (button) {
        if (button.dataset.idleLabel) button.textContent = button.dataset.idleLabel;
        button.disabled = false;
      });
      resendStatusEls().forEach(function (statusEl) {
        statusEl.textContent = message;
        statusEl.classList.remove('hidden', 'text-emerald-400');
        statusEl.classList.add('text-red-400');
      });
    }

    function showCheckInbox(email) {
      const emailEl = document.getElementById('check-inbox-email');
      if (emailEl) emailEl.textContent = email || '';
      const modal = document.getElementById('auth-modal');
      if (modal) modal.classList.remove('hidden');
      switchAuthTab('inbox');
    }

    let resendCooldownTimer = null;

    function resendButtons() {
      return ['check-inbox-resend', 'login-resend-btn']
        .map(function (id) { return document.getElementById(id); })
        .filter(Boolean);
    }

    function resendStatusEls() {
      return ['check-inbox-status', 'login-resend-status']
        .map(function (id) { return document.getElementById(id); })
        .filter(Boolean);
    }

    function armResendCooldown(seconds, options) {
      const opts = options || {};
      let left = Math.max(1, Math.floor(Number(seconds) || 60));
      if (resendCooldownTimer) clearInterval(resendCooldownTimer);

      const paint = function () {
        resendButtons().forEach(function (button) {
          if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent || 'Resend verification email';
          button.disabled = left > 0;
          button.textContent = left > 0 ? ('Resend in ' + left + 's') : button.dataset.idleLabel;
        });
        if (typeof opts.statusText === 'function') {
          const text = opts.statusText(left);
          const isError = opts.kind === 'error';
          resendStatusEls().forEach(function (statusEl) {
            statusEl.textContent = text;
            statusEl.classList.remove('hidden');
            statusEl.classList.toggle('text-red-400', isError);
            statusEl.classList.toggle('text-emerald-400', !isError);
          });
        }
      };
      paint();
      resendCooldownTimer = setInterval(function () {
        left -= 1;
        if (left <= 0) {
          clearInterval(resendCooldownTimer);
          resendCooldownTimer = null;
          left = 0;
          paint();
          resendStatusEls().forEach(function (statusEl) {
            statusEl.textContent = 'You can resend the verification email.';
            statusEl.classList.remove('hidden', 'text-red-400');
            statusEl.classList.add('text-emerald-400');
          });
          return;
        }
        paint();
      }, 1000);
    }

    async function resendVerification(email) {
      const res = await fetch('/api/resend-verification', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ email })
      });
      const data = await res.json().catch(function () { return {}; });
      if (res.status === 429) {
        return {
          ok: false,
          retryAfter: Number(data.retry_after_seconds) || 60,
          message: data.error || 'Please wait before requesting another email.',
        };
      }
      if (!res.ok || data.error) {
        return { ok: false, message: data.error || 'Failed to send verification email.' };
      }
      return { ok: true, message: data.message || 'Verification email sent if the account exists and is unverified. Check your inbox and spam/junk folder.' };
    }

    async function sendResendFor(email, statusEl) {
      resendButtons().forEach(function (button) {
        if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent || 'Resend verification email';
        button.disabled = true;
        button.textContent = 'Sending…';
      });
      let result;
      try {
        result = await resendVerification(email);
      } catch (e) {
        result = { ok: false, message: 'Failed to send verification email.' };
      }
      if (result.retryAfter) {
        armResendCooldown(result.retryAfter, {
          kind: 'error',
          statusText: function (seconds) {
            return 'Please wait ' + seconds + ' seconds before requesting another email.';
          },
        });
        return;
      }
      if (result.ok) {
        const message = result.message || 'If an account exists and still needs verification, a verification email has been sent. Check your inbox and spam/junk folder. If you just requested one, wait a minute before trying again.';
        armResendCooldown(60, {
          kind: 'ok',
          statusText: function () { return message; },
        });
        return;
      }
      const message = result.message || 'Failed to send verification email.';
      if (statusEl) {
        statusEl.textContent = message;
        statusEl.classList.remove('hidden', 'text-emerald-400');
        statusEl.classList.add('text-red-400');
      } else {
        showToast(message, 'error');
      }
      // The server records the send time before SMTP, so a failed send still starts the cooldown.
      armResendCooldown(60, {
        kind: 'error',
        statusText: function () { return message; },
      });
    }

    async function resendFromLogin() {
      const email = document.getElementById('login-email').value.trim();
      const statusEl = document.getElementById('login-resend-status');
      const errorEl = document.getElementById('login-error');
      if (errorEl) errorEl.classList.add('hidden');

      if (!email) {
        if (statusEl) {
          statusEl.textContent = 'Enter your email address above first.';
          statusEl.classList.remove('hidden', 'text-emerald-400');
          statusEl.classList.add('text-red-400');
        } else {
          showToast('Please enter your email first.', 'error');
        }
        return;
      }

      await sendResendFor(email, statusEl);
    }

    function wireCheckInbox() {
      const resendBtn = document.getElementById('check-inbox-resend');
      if (resendBtn && !resendBtn.dataset.wired) {
        resendBtn.dataset.wired = '1';
        resendBtn.addEventListener('click', function () {
          const emailEl = document.getElementById('check-inbox-email');
          const email = emailEl ? emailEl.textContent.trim() : '';
          const statusEl = document.getElementById('check-inbox-status');
          if (!email) {
            if (statusEl) {
              statusEl.textContent = 'Enter your email address first.';
              statusEl.classList.remove('hidden', 'text-emerald-400');
              statusEl.classList.add('text-red-400');
            }
            return;
          }
          sendResendFor(email, statusEl);
        });
      }
      const backBtn = document.getElementById('check-inbox-login');
      if (backBtn && !backBtn.dataset.wired) {
        backBtn.dataset.wired = '1';
        backBtn.addEventListener('click', function () {
          const emailEl = document.getElementById('check-inbox-email');
          const email = emailEl ? emailEl.textContent.trim() : '';
          switchAuthTab('login');
          const loginEmail = document.getElementById('login-email');
          if (loginEmail && email) loginEmail.value = email;
        });
      }
    }

    function showPageBanner(kind, build) {
      const existing = document.getElementById('pyp-page-banner');
      if (existing) existing.remove();
      const banner = document.createElement('div');
      banner.id = 'pyp-page-banner';
      banner.className = kind === 'error' ? 'is-error' : 'is-success';
      banner.setAttribute('role', 'status');
      const host = document.getElementById('view-catalog') || document.body;
      host.insertBefore(banner, host.firstChild);
      build(banner);
    }

    function showVerifiedBanner() {
      showPageBanner('success', function (banner) {
        const text = document.createElement('div');
        text.style.flex = '1';
        const strong = document.createElement('strong');
        strong.textContent = "You're verified and logged in.";
        text.appendChild(strong);
        text.appendChild(document.createTextNode(' Welcome to PYPStories.'));
        const actions = document.createElement('div');
        actions.style.display = 'flex';
        actions.style.gap = '0.5rem';
        actions.style.flexShrink = '0';
        const start = document.createElement('button');
        start.type = 'button';
        start.className = 'banner-action';
        start.textContent = 'Start a story';
        start.addEventListener('click', function () {
          banner.remove();
          showCreateComic();
        });
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'banner-dismiss';
        dismiss.setAttribute('aria-label', 'Dismiss');
        dismiss.textContent = '✕';
        dismiss.addEventListener('click', function () { banner.remove(); });
        actions.appendChild(start);
        actions.appendChild(dismiss);
        banner.appendChild(text);
        banner.appendChild(actions);
      });
    }

    function showVerifyFailedBanner(message) {
      showPageBanner('error', function (banner) {
        const text = document.createElement('div');
        text.style.flex = '1';
        text.textContent = message || 'Verification failed. The link may have expired.';
        const actions = document.createElement('div');
        actions.style.display = 'flex';
        actions.style.gap = '0.5rem';
        const resend = document.createElement('button');
        resend.type = 'button';
        resend.className = 'banner-action';
        resend.textContent = 'Resend verification email';
        resend.addEventListener('click', function () {
          banner.remove();
          showAuthModal('login');
          const emailInput = document.getElementById('login-email');
          const statusEl = document.getElementById('login-resend-status');
          if (emailInput && emailInput.value.trim()) {
            resendFromLogin();
            return;
          }
          if (emailInput) emailInput.focus();
          if (statusEl) {
            statusEl.textContent = 'Enter your email address, then resend the verification email.';
            statusEl.classList.remove('hidden', 'text-emerald-400');
            statusEl.classList.add('text-red-400');
          }
        });
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'banner-dismiss';
        dismiss.setAttribute('aria-label', 'Dismiss');
        dismiss.textContent = '✕';
        dismiss.addEventListener('click', function () { banner.remove(); });
        actions.appendChild(resend);
        actions.appendChild(dismiss);
        banner.appendChild(text);
        banner.appendChild(actions);
      });
    }

    async function sendForgotPassword() {
      const email = document.getElementById('forgot-email').value.trim();
      const errorEl = document.getElementById('forgot-error');
      const successEl = document.getElementById('forgot-success');
      errorEl.classList.add('hidden');
      successEl.classList.add('hidden');

      if (!email) {
        errorEl.textContent = 'Please enter your email.';
        errorEl.classList.remove('hidden');
        return;
      }

      const res = await fetch('/api/forgot-password', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ email })
      });
      const data = await res.json();

      if (data.error) {
        errorEl.textContent = data.error;
        errorEl.classList.remove('hidden');
      } else {
        successEl.textContent = data.message || 'Check your email for the reset link (including spam/junk).';
        successEl.classList.remove('hidden');
      }
    }

    async function submitPasswordReset() {
      const token = new URLSearchParams(window.location.search).get('token');
      const pw = document.getElementById('reset-password').value;
      const pw2 = document.getElementById('reset-password2').value;
      const errorEl = document.getElementById('reset-error');
      errorEl.classList.add('hidden');

      if (!pw || pw !== pw2) {
        errorEl.textContent = "Passwords don't match or are missing";
        errorEl.classList.remove('hidden');
        return;
      }
      if (pw.length < 8) {
        errorEl.textContent = 'Password must be at least 8 characters';
        errorEl.classList.remove('hidden');
        return;
      }

      const res = await fetch('/api/reset-password', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ token, password: pw })
      });
      const data = await res.json();

      if (data.error) {
        errorEl.textContent = data.error;
        errorEl.classList.remove('hidden');
      } else {
        alert(data.message || 'Password reset successful!');
        // Clean URL and go to login
        window.history.replaceState({}, document.title, window.location.pathname);
        document.getElementById('reset-password-form').classList.add('hidden');
        switchAuthTab('login');
      }
    }

    async function logout() {
      await fetch('/api/logout', { method: 'POST' });
      currentUser = null;
      await updateAuthUI();
      showHome();
    }

    /** Start Stripe Express onboarding for creator payouts */
    async function startStripeConnect(buttonEl) {
      if (!currentUser) {
        showAuthModal('login');
        return;
      }
      const prevText = buttonEl ? buttonEl.textContent : '';
      if (buttonEl) {
        buttonEl.disabled = true;
        buttonEl.textContent = 'Connecting…';
      }
      try {
        const r = await fetch('/api/stripe/connect', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
        });
        let d = {};
        try { d = await r.json(); } catch (_) {}
        if (!r.ok || !d.url) {
          alert(d.error || `Could not start Stripe Connect (HTTP ${r.status}). Check that Stripe Connect is enabled in your Stripe Dashboard.`);
          return;
        }
        window.location.href = d.url;
      } catch (e) {
        console.error(e);
        alert('Network error starting Stripe Connect. Try again.');
      } finally {
        if (buttonEl) {
          buttonEl.disabled = false;
          buttonEl.textContent = prevText || 'Connect Stripe';
        }
      }
    }

    async function showAccount() {
      if (typeof window.ensurePrivatePanels === 'function') window.ensurePrivatePanels();
      if (!currentUser) return showAuthModal();

      await closeStructureBuilder({ save: true });
      document.getElementById('reader-modal').classList.add('hidden');
      document.getElementById('create-modal').classList.add('hidden');
      document.getElementById('navbar').classList.remove('hidden');
      hideMainViews();
      document.getElementById('view-account').classList.remove('hidden');

      document.getElementById('account-email').textContent = currentUser.email || '';
      const unEl = document.getElementById('account-username');
      if (unEl) unEl.textContent = currentUser.username ? `@${currentUser.username}` : '';
      const credEl = document.getElementById('account-credits-balance');
      if (credEl) credEl.textContent = ((currentUser.credit_balance_cents || 0) / 100).toFixed(2);

      ['current-password', 'new-password', 'confirm-new-password'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
      const err = document.getElementById('change-password-error');
      const succ = document.getElementById('change-password-success');
      if (err) { err.classList.add('hidden'); err.textContent = ''; }
      if (succ) { succ.classList.add('hidden'); succ.textContent = ''; }

      const readAll = document.getElementById('account-notices-read-all');
      if (readAll && !readAll.dataset.wired) {
        readAll.dataset.wired = '1';
        readAll.onclick = async () => {
          if (noticeMarkReadTimer) {
            clearTimeout(noticeMarkReadTimer);
            noticeMarkReadTimer = null;
          }
          const res = await fetch('/api/notifications/read-all', { method: 'POST' });
          if (!res.ok) return;
          await loadAccountNotices();
          refreshNoticeBadge();
        };
      }
      await loadAccountNotices();

      // Stripe Connect
      const connectBox = document.getElementById('account-stripe-connect');
      if (connectBox) {
        if (!currentUser.stripe_account_id) {
          connectBox.classList.remove('hidden');
          const btn = document.getElementById('account-connect-stripe-btn');
          if (btn) {
            btn.onclick = () => startStripeConnect(btn);
          }
        } else {
          connectBox.classList.add('hidden');
        }
      }

      // Creator earnings
      try {
        const earnRes = await fetch('/api/creator/earnings');
        if (earnRes.ok) {
          const earn = await earnRes.json();
          const s = earn.summary || {};
          document.getElementById('account-earn-pending').textContent = `$${(((s.pending || 0) + (s.processing || 0)) / 100).toFixed(2)}`;
          document.getElementById('account-earn-available').textContent = `$${((s.available || 0) / 100).toFixed(2)}`;
          document.getElementById('account-earn-paid').textContent = `$${((s.paid || 0) / 100).toFixed(2)}`;

          const payoutBtn = document.getElementById('account-payout-btn');
          if (payoutBtn) {
            if (s.can_payout) {
              payoutBtn.disabled = false;
              payoutBtn.classList.remove('opacity-50', 'cursor-not-allowed');
            } else {
              payoutBtn.disabled = true;
              payoutBtn.classList.add('opacity-50', 'cursor-not-allowed');
            }
            payoutBtn.onclick = async () => {
              if (!confirm('Request payout of available earnings to your Stripe account?')) return;
              const r = await fetch('/api/creator/payout', { method: 'POST' });
              const d = await r.json();
              if (r.status === 202) {
                alert(d.message || 'Your payout is being confirmed with Stripe. Please do not retry; we will resolve it.');
                showAccount();
                return;
              }
              if (!r.ok) return alert(d.error || d.message || 'Payout failed');
              alert(`Payout sent: $${(d.amount_cents / 100).toFixed(2)}`);
              showAccount();
            };
          }

          const recentEl = document.getElementById('account-earnings-recent');
          if (recentEl) {
            const recent = earn.recent || [];
            if (!recent.length) {
              recentEl.innerHTML = '<div class="text-slate-500">No earnings yet.</div>';
            } else {
              recentEl.innerHTML = '<div class="text-slate-500 mb-1">Recent</div>' + recent.slice(0, 10).map(row => {
                const amt = ((row.creator_cents || 0) / 100).toFixed(2);
                const when = (row.created_at || '').slice(0, 10);
                return `<div class="flex justify-between gap-2 border-t border-slate-800 pt-1.5">
                  <span>${row.source || 'sale'} · ${row.status}</span>
                  <span>$${amt} <span class="text-slate-600">${when}</span></span>
                </div>`;
              }).join('');
            }
          }
        }
      } catch (e) {}
    }

    // Back-compat name used by navbar onclick
    function showAccountModal() {
      showAccount();
    }

    async function changePassword() {
      const current = document.getElementById('current-password').value;
      const newPass = document.getElementById('new-password').value;
      const confirm = document.getElementById('confirm-new-password').value;

      const errEl = document.getElementById('change-password-error');
      const succEl = document.getElementById('change-password-success');
      errEl.classList.add('hidden');
      succEl.classList.add('hidden');

      if (!current || !newPass || !confirm) {
        errEl.textContent = 'Please fill out all fields';
        errEl.classList.remove('hidden');
        return;
      }
      if (newPass.length < 8) {
        errEl.textContent = 'New password must be at least 8 characters';
        errEl.classList.remove('hidden');
        return;
      }
      if (newPass !== confirm) {
        errEl.textContent = 'New passwords do not match';
        errEl.classList.remove('hidden');
        return;
      }

      try {
        const res = await fetch('/api/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currentPassword: current, newPassword: newPass })
        });
        const data = await res.json();

        if (!res.ok || data.error) {
          errEl.textContent = data.error || 'Failed to change password';
          errEl.classList.remove('hidden');
          return;
        }

        succEl.textContent = data.message || 'Password changed successfully!';
        succEl.classList.remove('hidden');

        ['current-password', 'new-password', 'confirm-new-password'].forEach(id => {
          const el = document.getElementById(id);
          if (el) el.value = '';
        });
      } catch (e) {
        errEl.textContent = 'Failed to connect to server';
        errEl.classList.remove('hidden');
      }
    }

    // === BROWSE COMICS ===
    async function loadGenres() {
      const sel = document.getElementById('genre-filter');
      sel.innerHTML = '<option value="All">All genres</option>';
      try {
        const res = await fetch('/api/genres');
        const genres = await res.json();
        if (Array.isArray(genres)) {
          genres.forEach(g => {
            if (g !== 'All') {
              const opt = document.createElement('option');
              opt.value = g;
              opt.textContent = g;
              sel.appendChild(opt);
            }
          });
        }
      } catch(e) {}
    }

    async function loadComics() {
      const q = document.getElementById('search-input').value;
      const genre = document.getElementById('genre-filter').value;
      const sort = document.getElementById('sort-filter').value;

      const params = new URLSearchParams();
      if (q) params.append('q', q);
      if (authorFilter) params.append('author', authorFilter);
      if (genre && genre !== 'All') params.append('genre', genre);
      if (sort) params.append('sort', sort);

      const res = await fetch('/api/comics?' + params.toString());
      const data = await res.json();
      if (!Array.isArray(data)) return;
      allComics = data;

      renderComicsGrid(allComics, document.getElementById('comics-grid'), true);

      const emptyEl = document.getElementById('browse-empty');
      if (emptyEl && authorFilter && !allComics.length) {
        emptyEl.classList.remove('hidden');
        const ownName = currentUser && currentUser.username ? String(currentUser.username) : '';
        const mine = ownName && ownName.toLowerCase() === String(authorFilter).toLowerCase();
        emptyEl.textContent = mine
          ? "You haven't published any stories yet. Approved stories appear here after you click Publish on My Stories."
          : ('No published stories yet for @' + authorFilter + '.');
      } else if (emptyEl && !allComics.length) {
        emptyEl.textContent = 'No stories match your filters.';
      }
    }

    // Full-story minimum is $5.99. Free and chapter-priced stories are not a full purchase.
    function formatViews(n) {
      const count = Math.max(0, Math.floor(Number(n) || 0));
      return count === 1 ? '1 view' : (count + ' views');
    }

    async function recordStoryView(comicId) {
      const id = Number(comicId);
      if (!id) return null;
      try {
        const res = await fetch('/api/comics/' + id + '/view', { method: 'POST' });
        if (!res.ok) return null;
        const data = await res.json();
        const count = Number(data.view_count);
        return Number.isFinite(count) ? count : null;
      } catch (e) {
        return null;
      }
    }

    function storyOffersOfflineCopy(comic) {
      if (!comic || !comic.allow_download) return false;
      if (comic.offline_copy_included === 0 || comic.offline_copy_included === false) return false;
      const cents = Number(comic.price_cents);
      return Number.isFinite(cents) && cents >= 599;
    }

    function storyPublicPath(comic) {
      const slug = String((comic && comic.title) || 'story')
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80);
      return '/story/' + comic.id + '/' + (slug || 'story');
    }

    function renderComicsGrid(comics, container, showEmpty = true) {
      container.innerHTML = '';
      const emptyEl = document.getElementById('browse-empty');
      
      if (!comics.length) {
        if (showEmpty && emptyEl) emptyEl.classList.remove('hidden');
        return;
      }
      if (emptyEl) emptyEl.classList.add('hidden');

      comics.forEach(comic => {
        const card = document.createElement('a');
        card.href = storyPublicPath(comic);
        card.className = 'comic-card bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden cursor-pointer flex flex-col';
        
        const coverAlt = String(comic.title || 'Story cover').replace(/"/g, '&quot;');
        const imgHtml = comic.cover_image 
          ? `<img src="${comic.cover_image}" class="w-full h-full object-contain bg-slate-950" alt="${coverAlt}">` 
          : `<div class="h-full w-full bg-gradient-to-br from-slate-800 to-slate-900 flex items-center justify-center text-5xl opacity-40">\u{1F4D6}</div>`;

        card.innerHTML = `
          <div class="relative bg-slate-950" style="height:7rem;">
            ${imgHtml}
            <div class="absolute top-3 right-3 text-[10px] px-2 py-0.5 bg-black/60 rounded-full">${comic.genre}</div>
          </div>
          <div class="p-4 flex-1 flex flex-col">
            <div class="font-semibold text-lg leading-tight line-clamp-2">${comic.title}</div>
            <div class="text-xs text-slate-400 mt-1">by ${comic.author}</div>
            
            <div class="flex-1"></div>
            
            <div class="flex justify-between items-center text-xs pt-3 border-t border-slate-800 mt-2 text-slate-400 gap-2">
              <div class="truncate">${comic.page_count || 0} pages · ${formatViews(comic.view_count)}${storyOffersOfflineCopy(comic) ? ' · Offline copy included' : ''}</div>
              <div class="flex-shrink-0 text-right">
                <span class="text-amber-300/90">${comic.avg_rating != null ? '★ ' + comic.avg_rating : '★ —'}</span>
                <span class="text-slate-500">${comic.rating_count ? ' (' + comic.rating_count + ')' : ''}</span>
                <span class="ml-1.5">${comic.price || (comic.price_cents ? '$' + (comic.price_cents/100).toFixed(2) : 'Free')}</span>
              </div>
            </div>
          </div>
        `;
        
        card.dataset.comicId = comic.id;
        // onclick removed in favor of delegation on #comics-grid to avoid any closure issues
        container.appendChild(card);
      });
    }

    function updateCreatorShareBox() {
      const box = document.getElementById('creator-share-box');
      const input = document.getElementById('creator-share-url');
      const status = document.getElementById('creator-share-copy-status');
      if (!box || !input) return;
      if (status) status.classList.add('hidden');

      const un = currentUser && currentUser.username;
      if (!un) {
        box.classList.add('hidden');
        return;
      }

      const path = creatorSharePath(un);
      const origin = window.location.origin || '';
      input.value = origin + path;
      box.classList.remove('hidden');
    }

    function myStoriesComicId(href) {
      const match = String(href || '').match(/^\/my-stories\?comic=([1-9]\d*)$/);
      if (!match) return null;
      const id = Number(match[1]);
      return Number.isInteger(id) && id > 0 ? id : null;
    }

    async function openMyStoriesFromLink(comicId) {
      if (!currentUser) {
        showAuthModal('login');
        return;
      }
      await showMyComics();
      const id = Number(comicId);
      if (!Number.isInteger(id) || id <= 0) return;
      const grid = document.getElementById('my-comics-grid');
      if (!grid) return;
      grid.querySelectorAll('.pyp-story-highlight').forEach((el) => el.classList.remove('pyp-story-highlight'));
      const card = grid.querySelector('.comic-card[data-comic-id="' + id + '"]');
      if (!card) return;
      if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center' });
      card.classList.add('pyp-story-highlight');
      setTimeout(() => card.classList.remove('pyp-story-highlight'), 2500);
    }

    // === MY COMICS ===
    async function showMyComics() {
      if (!currentUser) {
        showAuthModal();
        return;
      }
      
      await closeStructureBuilder({ save: true });
      // Close any full-page views (reader/editor) so navbar nav works
      document.getElementById('reader-modal').classList.add('hidden');
      document.getElementById('create-modal').classList.add('hidden');
      document.getElementById('navbar').classList.remove('hidden');
      hideMainViews();
      document.getElementById('view-my-comics').classList.remove('hidden');

      // Stripe Connect prompt stays light on My Stories; full earnings live on Account
      const existingWarnings = document.getElementById('view-my-comics').querySelectorAll('.connect-stripe-warning');
      existingWarnings.forEach(el => el.remove());

      if (!currentUser.stripe_account_id) {
        const connectDiv = document.createElement('div');
        connectDiv.className = 'mb-6 p-4 bg-amber-900/30 border border-amber-600 rounded-2xl text-sm connect-stripe-warning';
        connectDiv.innerHTML = `
          To sell your stories, connect Stripe for payouts (also under Account).
          <button class="ml-2 px-3 py-1 bg-white text-slate-900 rounded-xl text-xs font-medium">Connect Stripe</button>
          <button type="button" class="ml-2 px-3 py-1 border border-slate-600 rounded-xl text-xs">Open Account</button>
        `;
        const btns = connectDiv.querySelectorAll('button');
        btns[0].type = 'button';
        btns[0].onclick = () => startStripeConnect(btns[0]);
        btns[1].onclick = () => showAccount();
        document.getElementById('view-my-comics').prepend(connectDiv);
      }

      updateCreatorShareBox();

      const res = await fetch('/api/comics?sort=new&my=1');
      const all = await res.json();
      const mine = all.filter(c => c.author === currentUser.username);

      const grid = document.getElementById('my-comics-grid');
      const empty = document.getElementById('my-comics-empty');
      grid.innerHTML = '';

      if (!mine.length) {
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');

      mine.forEach(comic => {
        const div = document.createElement('div');
        div.className = 'comic-card bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 cursor-pointer';
        const status = comic.status || 'draft';
        const statusLabels = {
          draft: 'Draft',
          submitted: 'Submitted',
          in_review: 'In review',
          changes_requested: 'Changes requested',
          approved: 'Approved',
          published: 'Published',
          quarantined: 'Quarantined',
        };
        const statusText = statusLabels[status] || (status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, ' '));
        const statusColor =
          status === 'published' ? 'text-green-400'
          : status === 'approved' ? 'text-blue-400'
          : status === 'quarantined' ? 'text-red-400'
          : 'text-amber-400';
        const quarantineNote = status === 'quarantined'
          ? `<div class="mt-2 text-xs text-red-300/90 leading-snug">Content filter flagged text. Edit titles, page text, or choice labels to remove disallowed language, then re-submit. See <a href="/content-policy.html" class="underline hover:text-red-200" onclick="event.stopPropagation()">Content Policy</a>.</div>`
          : '';
        const approvedHint = status === 'approved'
          ? '<div class="mt-1 text-xs text-blue-300 font-semibold">Approved. Click Publish to make it live.</div>'
          : '';
        const changesNote = status === 'changes_requested' && comic.review_notes
          ? `<div class="mt-2 text-xs text-amber-200/90 leading-snug">${escapeHtml(String(comic.review_notes).slice(0, 300))}</div>`
          : '';
        div.innerHTML = `
          <div class="font-semibold text-xl">${comic.title}</div>
          <div class="text-sm text-slate-400 mt-0.5">${comic.genre} • ${comic.page_count || 0} pages ${comic.price ? '• $' + comic.price : '• Free'}</div>
          <div class="mt-1 text-xs ${statusColor}">Status: ${statusText}</div>
          ${approvedHint}
          ${changesNote}
          ${quarantineNote}
          <div class="mt-4 text-xs flex flex-wrap gap-3 text-slate-400">
            <span>${formatViews(comic.view_count)}</span>
            <span class="text-amber-300/90">${comic.avg_rating != null ? '★ ' + comic.avg_rating : 'No ratings'}${comic.rating_count ? ' (' + comic.rating_count + ')' : ''}</span>
            <span>${comic.comment_count || 0} comments</span>
          </div>
          <div class="mt-5 flex gap-2 text-sm">
            <button class="flex-1 py-2 bg-slate-800 hover:bg-slate-700 rounded-2xl text-xs sm:text-sm" data-action="edit">Edit</button>
            <button class="flex-1 py-2 border border-slate-700 hover:bg-slate-800 rounded-2xl text-xs sm:text-sm" data-action="read">Read</button>
            ${ (status === 'draft' || status === 'changes_requested' || status === 'quarantined') ? `
              <button class="flex-1 py-2 bg-blue-600 hover:bg-blue-500 rounded-2xl text-xs sm:text-sm text-white" data-action="submit">${status === 'quarantined' ? 'Re-submit after fix' : 'Submit for Review'}</button>
            ` : ''}
            ${ status === 'approved' ? `
              <button class="flex-1 py-2 bg-green-600 hover:bg-green-500 rounded-2xl text-xs sm:text-sm text-white" data-action="publish">Publish</button>
            ` : ''}
            ${ status === 'published' ? `
              <button class="flex-1 py-2 border border-amber-700/70 text-amber-200 hover:bg-amber-950/40 rounded-2xl text-xs sm:text-sm" data-action="unpublish">Unpublish</button>
            ` : ''}
          </div>
        `;
        div.dataset.comicId = comic.id;
        grid.appendChild(div);
      });
    }

    let libraryFilter = 'all';

    function setLibraryTabStyles() {
      document.querySelectorAll('.library-tab').forEach((btn) => {
        const active = btn.dataset.libraryFilter === libraryFilter;
        btn.className = 'library-tab px-3 py-1.5 rounded-2xl border text-xs sm:text-sm ' + (
          active
            ? 'border-blue-500 bg-blue-600/20 text-blue-200'
            : 'border-slate-700 text-slate-300 hover:bg-slate-900'
        );
      });
    }

    async function downloadOfflineCopy(comicId) {
      try {
        const res = await fetch(`/api/comics/${comicId}/offline`);
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          alert(data.error || 'Download failed');
          return;
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const match = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/);
        link.href = url;
        link.download = match ? match[1] : 'story.html';
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        console.error(err);
        alert('Download failed');
      }
    }

    async function showPurchased(filter) {
      if (!currentUser) {
        showAuthModal();
        return;
      }
      if (filter) libraryFilter = filter;

      await closeStructureBuilder({ save: true });
      document.getElementById('reader-modal').classList.add('hidden');
      document.getElementById('create-modal').classList.add('hidden');
      document.getElementById('navbar').classList.remove('hidden');
      hideMainViews();
      document.getElementById('view-purchased').classList.remove('hidden');
      setLibraryTabStyles();

      const tabs = document.getElementById('library-tabs');
      if (tabs && !tabs.dataset.wired) {
        tabs.dataset.wired = '1';
        tabs.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-library-filter]');
          if (!btn) return;
          showPurchased(btn.dataset.libraryFilter);
        });
      }

      const grid = document.getElementById('purchased-grid');
      const empty = document.getElementById('purchased-empty');
      grid.innerHTML = '';

      let payload = { items: [], counts: {} };
      try {
        const res = await fetch(`/api/me/library?filter=${encodeURIComponent(libraryFilter)}`);
        if (!res.ok) {
          empty.classList.remove('hidden');
          empty.textContent = 'Could not load your library. Try again.';
          return;
        }
        payload = await res.json();
        // Back-compat if server returns a bare array
        if (Array.isArray(payload)) payload = { items: payload, counts: {} };
      } catch (e) {
        empty.classList.remove('hidden');
        empty.textContent = 'Could not load your library. Try again.';
        return;
      }

      const counts = payload.counts || {};
      document.querySelectorAll('.library-tab').forEach((btn) => {
        const key = btn.dataset.libraryFilter;
        const n = counts[key];
        const labels = {
          all: 'All',
          purchased: 'Purchased',
          saved: 'Saved',
          read: 'Previously Read',
        };
        btn.textContent = n != null ? `${labels[key] || key} (${n})` : (labels[key] || key);
      });
      setLibraryTabStyles();

      const items = payload.items || [];
      const emptyMsgs = {
        all: 'Your library is empty. Buy a story, save a free one, or start reading from Browse.',
        purchased: "You haven't purchased any stories yet.",
        saved: 'No saved free stories yet. Open a free story and tap Save to My Library.',
        read: "You haven't opened any stories yet. Read one and it will show up here.",
      };

      if (!items.length) {
        empty.classList.remove('hidden');
        empty.textContent = emptyMsgs[libraryFilter] || 'Nothing here yet.';
        return;
      }
      empty.classList.add('hidden');

      items.forEach((comic) => {
        const div = document.createElement('div');
        div.className = 'comic-card bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 cursor-pointer overflow-hidden';
        const chips = [];
        if (comic.purchased) chips.push('<span class="px-2 py-0.5 rounded-full bg-emerald-900/50 text-emerald-300 text-[10px]">Purchased</span>');
        if (comic.saved) chips.push('<span class="px-2 py-0.5 rounded-full bg-blue-900/50 text-blue-300 text-[10px]">Saved</span>');
        if (comic.previously_read) chips.push('<span class="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 text-[10px]">Previously Read</span>');
        const marketNote = comic.on_marketplace
          ? ''
          : '<div class="mt-1 text-xs text-amber-400/90">Off Browse — still in your library</div>';
        const cover = comic.cover_image
          ? `<div class="mb-3 rounded-2xl overflow-hidden bg-slate-950 aspect-[3/2]"><img src="${escapeHtml(comic.cover_image)}" alt="" class="w-full h-full object-cover"></div>`
          : '';
        div.innerHTML = `
          ${cover}
          <div class="font-semibold text-xl">${escapeHtml(comic.title || 'Untitled')}</div>
          <div class="text-sm text-slate-400 mt-0.5">by ${escapeHtml(comic.author || 'Unknown')} · ${comic.page_count || 0} pages</div>
          <div class="mt-2 flex flex-wrap gap-1.5">${chips.join('')}</div>
          ${marketNote}
          <div class="mt-5 flex flex-wrap gap-2 text-sm">
            <button type="button" class="flex-1 py-2 bg-blue-600 hover:bg-blue-500 rounded-2xl text-xs sm:text-sm text-white" data-action="read">Read</button>
            <button type="button" class="flex-1 py-2 border border-slate-700 hover:bg-slate-800 rounded-2xl text-xs sm:text-sm" data-action="info">Details</button>
            ${comic.can_download_offline ? '<button type="button" class="flex-1 py-2 border border-emerald-700/70 text-emerald-200 hover:bg-emerald-950/40 rounded-2xl text-xs sm:text-sm" data-action="download">Download offline copy</button>' : ''}
          </div>
        `;
        div.dataset.comicId = comic.id;
        grid.appendChild(div);
      });

      grid.querySelectorAll('.comic-card').forEach((card) => {
        card.addEventListener('click', (e) => {
          const id = parseInt(card.dataset.comicId, 10);
          if (!id) return;
          const btn = e.target.closest('button[data-action]');
          if (btn && btn.dataset.action === 'info') {
            e.stopPropagation();
            showComicInfo(id);
            return;
          }
          if (btn && btn.dataset.action === 'download') {
            e.stopPropagation();
            e.preventDefault();
            downloadOfflineCopy(id);
            return;
          }
          openReader(id);
        });
      });
    }

    async function showAdminReviews() {
      if (!currentUser || (currentUser.role !== 'admin' && currentUser.role !== 'editor')) {
        showHome();
        return;
      }

      await closeStructureBuilder({ save: true });
      // Close other views
      document.getElementById('reader-modal').classList.add('hidden');
      document.getElementById('create-modal').classList.add('hidden');
      document.getElementById('navbar').classList.remove('hidden');
      hideMainViews();
      document.getElementById('view-admin-reviews').classList.remove('hidden');
      wireAdminNotify();
      loadAdminContactMessages();

      const res = await fetch('/api/admin/pending-stories');
      const stories = await res.json();

      const grid = document.getElementById('admin-reviews-grid');
      const empty = document.getElementById('admin-reviews-empty');
      grid.innerHTML = '';

      if (!stories.length) {
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');

      stories.forEach(story => {
        const div = document.createElement('div');
        div.className = 'comic-card bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5';
        const isClaimedByMe = story.claimed_by && story.claimed_by === currentUser.username;
        const isQuarantined = story.status === 'quarantined';
        const statusLabel = isQuarantined
          ? 'Quarantined (auto filter)'
          : story.status === 'submitted' ? 'Submitted' : 'In Review';
        const statusColor = isQuarantined ? 'text-red-400' : 'text-slate-400';
        const quarantineNote = isQuarantined && story.review_notes
          ? `<div class="mt-2 text-xs text-red-300/90 leading-snug">${String(story.review_notes).replace(/</g, '&lt;').slice(0, 300)}</div>`
          : isQuarantined
            ? `<div class="mt-2 text-xs text-red-300/90">Waiting for creator to fix flagged text and re-submit.</div>`
            : '';
        div.innerHTML = `
          <div class="font-semibold text-xl">${story.title}</div>
          <div class="text-sm text-slate-400 mt-0.5">by ${story.author} • ${story.page_count || 0} pages</div>
          <div class="mt-2 text-xs ${statusColor}">Status: ${statusLabel} ${story.claimed_by ? '• Claimed by ' + story.claimed_by : ''}</div>
          ${quarantineNote}
          <div class="mt-4 flex gap-2 text-sm">
            ${!isQuarantined && !story.claimed_by ? `
              <button class="flex-1 py-2 bg-blue-600 hover:bg-blue-500 rounded-2xl text-xs sm:text-sm text-white" data-action="claim">Claim for Review</button>
            ` : ''}
            ${!isQuarantined && isClaimedByMe ? `
              <button class="flex-1 py-2 bg-green-600 hover:bg-green-500 rounded-2xl text-xs sm:text-sm text-white" data-action="approve">Approve</button>
              <button class="flex-1 py-2 bg-amber-600 hover:bg-amber-500 rounded-2xl text-xs sm:text-sm text-white" data-action="changes">Request Changes</button>
            ` : ''}
            <button class="flex-1 py-2 border border-slate-700 hover:bg-slate-800 rounded-2xl text-xs sm:text-sm" data-action="view">View</button>
            ${currentUser.role === 'admin' ? `
              <button class="flex-1 py-2 border border-red-800 text-red-300 hover:bg-red-950/50 rounded-2xl text-xs sm:text-sm" data-action="remove">Remove from Browse</button>
            ` : ''}
          </div>
        `;
        div.dataset.comicId = story.id;
        div.dataset.status = story.status;
        div.dataset.claimedBy = story.claimed_by || '';
        grid.appendChild(div);
      });

      // Attach listeners
      grid.querySelectorAll('button[data-action]').forEach(btn => {
        btn.onclick = async (e) => {
          const card = btn.closest('.comic-card');
          const id = card.dataset.comicId;
          const action = btn.dataset.action;
          if (action === 'claim') {
            await fetch(`/api/admin/pending/${id}/claim`, { method: 'POST' });
            showAdminReviews();
          } else if (action === 'approve') {
            const notes = prompt('Any notes for the creator? (optional)') || '';
            await fetch('/api/admin/review', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ comicId: id, decision: 'approve', notes })
            });
            alert('Approved. Creator notified.');
            showAdminReviews();
          } else if (action === 'changes') {
            const notes = prompt('Enter notes for changes needed:') || '';
            if (!notes) return;
            await fetch('/api/admin/review', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ comicId: id, decision: 'changes_requested', notes })
            });
            alert('Changes requested. Creator notified.');
            showAdminReviews();
          } else if (action === 'view') {
            openReader(id);
          } else if (action === 'remove') {
            if (currentUser.role !== 'admin') return;
            if (!confirm('ADMIN: Remove from Browse (quarantine)? Buyers keep access. Creator must re-submit after fixes.')) return;
            const notes = prompt('Optional note:', 'Removed from Browse by admin.') || '';
            try {
              const r = await fetch(`/api/comics/${id}/admin-remove`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ notes }),
              });
              const data = await r.json().catch(() => ({}));
              if (!r.ok) {
                alert(data.error || 'Remove failed');
                return;
              }
              alert('Story quarantined / removed from Browse.');
              showAdminReviews();
            } catch (e) {
              alert('Remove failed');
            }
          }
        };
      });
    }

    function showHome() {
      authorFilter = '';
      updateAuthorBrowseBanner();
      showCatalog('home');
    }

    function showBrowse() {
      // Nav "Browse" shows full catalog (not stuck on a creator share filter)
      if (authorFilter && !window.location.pathname.startsWith('/search/')) {
        authorFilter = '';
      } else if (window.location.pathname.startsWith('/search/')) {
        // Leaving a deep link for normal browse
        authorFilter = '';
        if (window.history && window.history.replaceState) {
          window.history.replaceState({}, document.title, '/');
        }
      }
      updateAuthorBrowseBanner();
      showCatalog('browse');
    }

    // === CREATE / EDIT ===
    let editingComicId = null;
    let editorComic = null;
    const REVIEW_LOCK_STATUSES = ['approved', 'published', 'submitted', 'in_review'];
    const REVIEW_LOCK_WARNING = 'Changing the title, description, price, cover, or pages sends this story back to Draft and it needs review again.';
    const REVIEW_RESET_MESSAGE = 'Saved. This story is a Draft again. Submit for Review when you\'re ready.';
    // Where to return when leaving the editor (not overwritten by preview reader)
    let viewBeforeEditor = 'my-comics';

    async function showCreateComic() {
      if (!currentUser) {
        showAuthModal();
        return;
      }
      if (!currentUser.email_verified) {
        showToast('Please verify your email address before creating stories. Check your inbox and spam/junk folder, or use Resend verification email on the Log in screen.', 'error');
        return;
      }
      editingComicId = null;
      editorComic = null;

      // Save previous for restore on Done
      rememberCurrentView();
      viewBeforeEditor = previousView === 'edit' ? 'my-comics' : previousView;

      // Full-page edit/create view below navbar (navbar always visible)
      hideMainViews();
      document.getElementById('reader-modal').classList.add('hidden');

      document.getElementById('create-modal-title').textContent = 'Create New Story';
      document.getElementById('create-form').classList.remove('hidden');
      document.getElementById('create-form-actions')?.classList.remove('hidden');
      document.getElementById('editor-section').classList.add('hidden');
      
      document.getElementById('comic-title').value = '';
      document.getElementById('comic-desc').value = '';
      document.getElementById('comic-genre').value = 'Fantasy';
      document.getElementById('comic-price').value = '0';
      
      // Clear page add fields if any
      const titleInput = document.getElementById('page-title');
      if (titleInput) titleInput.value = '';

      renderCreatorTutorial();
      
      document.getElementById('create-modal').classList.remove('hidden');
    }

    /** Normalize env/config value into a normal YouTube watch URL (opens on YouTube). */
    function youtubeWatchUrl(raw) {
      if (!raw) return '';
      const s = String(raw).trim();
      if (!s) return '';
      let m = s.match(/youtu\.be\/([a-zA-Z0-9_-]{6,})/);
      if (m) return `https://www.youtube.com/watch?v=${m[1]}`;
      m = s.match(/[?&]v=([a-zA-Z0-9_-]{6,})/);
      if (m) return `https://www.youtube.com/watch?v=${m[1]}`;
      m = s.match(/youtube\.com\/embed\/([a-zA-Z0-9_-]{6,})/);
      if (m) return `https://www.youtube.com/watch?v=${m[1]}`;
      m = s.match(/youtube\.com\/shorts\/([a-zA-Z0-9_-]{6,})/);
      if (m) return `https://www.youtube.com/watch?v=${m[1]}`;
      if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return `https://www.youtube.com/watch?v=${s}`;
      if (/^https?:\/\//i.test(s)) return s;
      return '';
    }

    function renderCreatorTutorial() {
      const mount = document.getElementById('creator-tutorial');
      if (!mount) return;

      const watchUrl = youtubeWatchUrl(window.__tutorialVideoUrl || '');

      const videoBlock = watchUrl
        ? `<a href="${escapeHtml(watchUrl)}" target="_blank" rel="noopener noreferrer"
             class="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-red-600 hover:bg-red-500 text-white text-sm font-medium">
             Watch how-to video on YouTube
             <span class="text-red-100 text-xs opacity-90" aria-hidden="true">↗</span>
           </a>
           <p class="mt-2 text-[11px] text-slate-500">Opens YouTube in a new tab so it doesn’t take over this screen.</p>`
        : `<div class="rounded-2xl border border-dashed border-slate-600 bg-slate-950/80 px-4 py-4 text-sm text-slate-400">
             <div class="text-slate-300 font-medium mb-1">Tutorial video coming soon</div>
             <p class="text-xs text-slate-500">Until then, follow the simple steps below.</p>
           </div>`;

      mount.innerHTML = `
        <div class="mb-6 rounded-3xl border border-slate-700 bg-slate-950/60 p-4 sm:p-5">
          <div class="text-sm font-semibold text-slate-200 mb-1">New here? How to build a story</div>
          <p class="text-xs text-slate-500 mb-3">Create your story, upload page images, then link choices in Build Structure.</p>
          <div class="mb-1">${videoBlock}</div>
          <ol class="mt-4 space-y-2 text-xs sm:text-sm text-slate-400 list-decimal list-inside">
            <li><span class="text-slate-300">Name your story</span> — title, short description, genre, and price (0 = free).</li>
            <li><span class="text-slate-300">Click Create Story</span> — opens the editor for this story.</li>
            <li><span class="text-slate-300">Add Cover</span> (optional) — image shown on the browse page.</li>
            <li><span class="text-slate-300">+ Add Page(s)</span> — upload your panel images (filenames become page names).</li>
            <li><span class="text-slate-300">Build Structure</span> — set the start page, drag pages into choice slots, type choice labels, Save.</li>
            <li><span class="text-slate-300">Preview</span> — try reading it, then Submit for Review when ready.</li>
          </ol>
          <p class="mt-3 text-[11px] text-slate-500">
            All stories must follow our
            <a href="/content-policy.html" target="_blank" rel="noopener" class="text-blue-400 hover:text-blue-300 underline">Content Policy</a>
            (family-friendly: no adult content or profanity).
            <a href="/terms.html" target="_blank" rel="noopener" class="text-blue-400 hover:text-blue-300 underline">Terms of Service</a>
          </p>
        </div>
      `;
    }

    async function createComic() {
      const title = document.getElementById('comic-title').value.trim();
      const description = document.getElementById('comic-desc').value.trim();
      const genre = document.getElementById('comic-genre').value;
      const price = parseFloat(document.getElementById('comic-price').value) || 0;

      if (!title) { showToast('Please give your story a title', 'error'); return; }
      if (price > 0 && price < 5.99) { showToast('Full story / bundle minimum is $5.99 (or $0 free). Use chapters for smaller prices.', 'error'); return; }

      try {
        const res = await fetch('/api/comics', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, description, genre, price })
        });
        const comic = await res.json();

        if (!res.ok || comic.error) {
          showToast(comic.error || 'Failed to create story. Please try again.', 'error');
          return;
        }

        // Switch to editor
        editingComicId = comic.id;
        document.getElementById('create-form').classList.add('hidden');
        document.getElementById('create-form-actions')?.classList.add('hidden');
        document.getElementById('editor-section').classList.remove('hidden');
        document.getElementById('create-modal-title').textContent = 'Edit Story';

        await loadEditor(comic.id);
      } catch (err) {
        console.error(err);
        showToast('Failed to reach the server. Make sure you ran "npm start" and are viewing the site at http://localhost:3000 (not the file directly).', 'error');
      }
    }

    async function editComic(comicId) {
      editingComicId = Number(comicId);

      // Save previous for restore on Done
      rememberCurrentView();
      viewBeforeEditor = previousView === 'edit' ? 'my-comics' : previousView;

      // Full-page edit/create view below navbar (navbar always visible)
      hideMainViews();
      document.getElementById('reader-modal').classList.add('hidden');

      document.getElementById('create-modal-title').textContent = 'Edit Story';
      document.getElementById('create-form').classList.add('hidden');
      document.getElementById('create-form-actions')?.classList.add('hidden');
      document.getElementById('editor-section').classList.remove('hidden');
      document.getElementById('create-modal').classList.remove('hidden');
      
      await loadEditor(comicId);
    }

    async function saveComicDetails() {
      if (!editingComicId) return;
      const titleInput = document.getElementById('editor-comic-title');
      const priceInput = document.getElementById('editor-comic-price');
      const statusEl = document.getElementById('editor-details-status');
      if (!titleInput || !priceInput) return;

      const descInput = document.getElementById('editor-comic-desc');
      const title = titleInput.value.trim();
      const description = descInput ? descInput.value.trim() : '';
      if (!title) { showToast('Please enter a story title', 'error'); return; }
      if (title.length > 200) { showToast('Title must be 200 characters or fewer', 'error'); return; }

      let val = priceInput.value.trim().replace(/^\$/, '');
      // Check standard dollar format: integer or up to 2 decimal places (e.g. 10, 10.5, 10.50)
      if (!/^\d+(\.\d{1,2})?$/.test(val)) {
        showToast('Please enter a valid dollar amount (e.g. 10 or 10.50)', 'error');
        return;
      }

      const price = parseFloat(val) || 0;
      if (price > 0 && price < 5.99) { showToast('Full story / bundle minimum is $5.99 (or $0 free).', 'error'); return; }

      const stored = editorComic || {};
      const storedPriceCents = stored.price_cents != null
        ? Number(stored.price_cents)
        : Math.round((parseFloat(stored.price) || 0) * 100);
      const payload = {};
      if (title !== String(stored.title || '').trim()) payload.title = title;
      if (description !== String(stored.description || '').trim()) payload.description = description;
      if (Math.round(price * 100) !== storedPriceCents) payload.price = price;
      if (Object.keys(payload).length === 0) {
        if (statusEl) statusEl.textContent = 'No changes to save.';
        return;
      }
      if (REVIEW_LOCK_STATUSES.includes(stored.status) && !confirm(REVIEW_LOCK_WARNING)) return;

      try {
        const res = await fetch(`/api/comics/${editingComicId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const updated = await res.json();
        if (!res.ok || updated.error) {
          showToast(updated.error || 'Failed to update story details', 'error');
          return;
        }
        titleInput.value = updated.title || title;
        if (descInput) descInput.value = updated.description || '';
        priceInput.value = updated.price ? parseFloat(updated.price).toFixed(2) : '0.00';
        if (updated.review_invalidated) {
          showToast(REVIEW_RESET_MESSAGE, 'info');
        }
        if (statusEl) {
          statusEl.textContent = updated.review_invalidated
            ? REVIEW_RESET_MESSAGE
            : 'Details saved.';
          statusEl.classList.remove('text-slate-500');
          statusEl.classList.add('text-emerald-400');
          if (!updated.review_invalidated) {
            setTimeout(() => {
              statusEl.textContent = '0 = Free • ≥$5.99 = full story/bundle • chapters for smaller prices';
              statusEl.classList.add('text-slate-500');
              statusEl.classList.remove('text-emerald-400');
            }, 4000);
          }
        }
        // reload for full consistency (lists, etc.)
        await loadEditor(editingComicId);
      } catch (err) {
        console.error(err);
        showToast('Failed to update story details', 'error');
      }
    }

    /** @deprecated use saveComicDetails — kept for any leftover onclick */
    async function saveComicPrice() {
      return saveComicDetails();
    }

    function updateEditorCoverPreview(coverUrl) {
      const img = document.getElementById('editor-cover-img');
      const ph = document.getElementById('editor-cover-placeholder');
      if (!img || !ph) return;
      if (coverUrl) {
        img.src = coverUrl;
        img.classList.remove('hidden');
        img.style.objectFit = 'contain';
        ph.classList.add('hidden');
      } else {
        img.removeAttribute('src');
        img.classList.add('hidden');
        ph.classList.remove('hidden');
      }
    }

    function wireEditorCoverUpload(comicId) {
      const fileInput = document.getElementById('editor-cover-input');
      const coverBtn = document.getElementById('editor-cover-btn');
      const status = document.getElementById('editor-cover-status');
      const limitsEl = document.getElementById('editor-cover-limits');
      if (!fileInput || !coverBtn) return;

      loadUploadLimits().then((limits) => {
        fileInput.accept = window.PypUploads ? window.PypUploads.acceptValue(limits) : fileInput.accept;
        if (limitsEl && window.PypUploads) limitsEl.textContent = window.PypUploads.eachHint(limits);
      });

      coverBtn.onclick = () => fileInput.click();

      fileInput.onchange = async () => {
        const file = fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
        fileInput.value = '';
        if (!file || !comicId) return;
        const limits = await loadUploadLimits();
        const problem = window.PypUploads ? window.PypUploads.fileProblem(file, limits) : '';
        if (problem) {
          if (status) status.textContent = problem;
          showToast(problem, 'error');
          return;
        }
        if (editorComic && REVIEW_LOCK_STATUSES.includes(editorComic.status) && !confirm(REVIEW_LOCK_WARNING)) {
          return;
        }

        // Local preview at fixed thumbnail size
        const localUrl = URL.createObjectURL(file);
        updateEditorCoverPreview(localUrl);
        if (status) status.textContent = 'Uploading…';
        coverBtn.disabled = true;
        coverBtn.textContent = 'Uploading…';

        try {
          const form = new FormData();
          form.append('cover', file);
          const res = await fetch(`/api/comics/${comicId}/cover`, {
            method: 'POST',
            body: form
          });
          const data = await res.json();
          if (!res.ok || data.error) {
            if (status) status.textContent = data.error || 'Upload failed';
            coverBtn.disabled = false;
            coverBtn.textContent = 'Add Cover';
            return;
          }
          updateEditorCoverPreview(data.cover_image);
          if (data.review_invalidated) showToast(REVIEW_RESET_MESSAGE, 'info');
          coverBtn.textContent = 'Change Cover';
          coverBtn.disabled = false;
          await loadEditor(comicId);
        } catch (e) {
          console.error(e);
          if (status) status.textContent = 'Upload failed';
          coverBtn.disabled = false;
          coverBtn.textContent = 'Add Cover';
        }
      };
    }

    function storyActionError(data, fallback) {
      const issues = data && Array.isArray(data.issues) ? data.issues.slice(0, 5) : [];
      const detail = issues.length ? ' ' + issues.join(' ') : '';
      return ((data && data.error) || fallback) + detail;
    }

    async function flushStoryStructure() {
      if (typeof window.__saveStoryStructure !== 'function') return true;
      try {
        return await window.__saveStoryStructure() !== false;
      } catch (err) {
        console.error(err);
        return false;
      }
    }

    async function submitStoryForReview(comicId) {
      const flushed = await flushStoryStructure();
      if (!flushed) {
        showToast('Could not save choice labels before submit.', 'error');
        return false;
      }
      const res = await fetch('/api/comics/' + comicId + '/submit', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(storyActionError(data, 'Could not submit for review.'), 'error');
        return false;
      }
      showToast('Submitted for review. We\'ll send you a notice when it\'s approved.', 'success');
      return true;
    }

    async function publishStoryNow(comicId) {
      const res = await fetch('/api/comics/' + comicId + '/publish', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(storyActionError(data, 'Could not publish story.'), 'error');
        return false;
      }
      showToast('Published! It\'s live on Browse.', 'success');
      return true;
    }

    async function unpublishStoryNow(comicId) {
      if (!confirm('Unpublish this story? It leaves Browse and becomes a Draft. Any later edits also require Submit for Review again before it can go live.')) {
        return false;
      }
      const res = await fetch('/api/comics/' + comicId + '/unpublish', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Could not unpublish story.', 'error');
        return false;
      }
      showToast('Unpublished. It\'s a Draft again.', 'info');
      return true;
    }

    function renderEditorStatusBar(comic) {
      const text = document.getElementById('editor-status-text');
      const actions = document.getElementById('editor-status-actions');
      if (!text || !actions || !comic) return;
      const status = comic.status || 'draft';
      text.replaceChildren();
      actions.replaceChildren();
      const lead = document.createElement('strong');
      const addLead = (label, rest) => {
        lead.textContent = label;
        text.appendChild(lead);
        if (rest) text.appendChild(document.createTextNode(rest));
      };
      if (status === 'submitted' || status === 'in_review') {
        addLead('Submitted for review.', ' We\'ll send you a notice when it\'s approved.');
      } else if (status === 'changes_requested') {
        addLead('Changes requested.');
        if (comic.review_notes) {
          const notes = document.createElement('div');
          notes.className = 'mt-1 whitespace-pre-wrap text-slate-300';
          notes.textContent = comic.review_notes;
          text.appendChild(notes);
        }
      } else if (status === 'quarantined') {
        addLead('Quarantined.');
        const note = document.createElement('div');
        note.className = 'mt-1 text-red-300';
        note.appendChild(document.createTextNode('Content filter flagged text. Edit titles, page text, or choice labels to remove disallowed language, then re-submit. See '));
        const link = document.createElement('a');
        link.href = '/content-policy.html';
        link.className = 'underline';
        link.textContent = 'Content Policy';
        note.appendChild(link);
        note.appendChild(document.createTextNode('.'));
        text.appendChild(note);
      } else if (status === 'approved') {
        addLead('Approved.', ' Click Publish to make it live.');
      } else if (status === 'published') {
        addLead('Published.', ' Live on Browse. Editing the title, description, price, cover or pages sends it back to Draft for review.');
      } else {
        addLead('Draft.', ' Only you can see this story.');
      }

      const buttonClass = 'text-xs px-3 py-1.5 rounded-xl';
      const addAction = (label, className, onClick) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = buttonClass + ' ' + className;
        button.textContent = label;
        button.addEventListener('click', onClick);
        actions.appendChild(button);
      };
      addAction('Preview', 'border border-slate-600 hover:bg-slate-800', () => previewComic());
      if (status === 'draft' || status === 'changes_requested') {
        addAction('Submit for Review', 'bg-blue-600 hover:bg-blue-500', async () => {
          if (await submitStoryForReview(comic.id)) await loadEditor(comic.id);
        });
      } else if (status === 'quarantined') {
        addAction('Re-submit after fix', 'bg-blue-600 hover:bg-blue-500', async () => {
          if (await submitStoryForReview(comic.id)) await loadEditor(comic.id);
        });
      } else if (status === 'approved') {
        addAction('Publish', 'bg-green-600 hover:bg-green-500', async () => {
          if (await publishStoryNow(comic.id)) await loadEditor(comic.id);
        });
      } else if (status === 'published') {
        addAction('Unpublish', 'border border-amber-700/70 text-amber-200 hover:bg-amber-950/40', async () => {
          if (await unpublishStoryNow(comic.id)) await loadEditor(comic.id);
        });
      }
    }

    async function wireEditorNextPart(comic) {
      const select = document.getElementById('editor-next-comic');
      const status = document.getElementById('editor-next-status');
      if (!select || !comic) return;
      const savedValue = comic.next_comic && comic.next_comic.id ? String(comic.next_comic.id) : '';
      select.onchange = null;
      select.replaceChildren();
      const none = document.createElement('option');
      none.value = '';
      none.textContent = 'None';
      select.appendChild(none);
      try {
        const res = await fetch('/api/comics?my=1');
        const rows = await res.json();
        (Array.isArray(rows) ? rows : []).forEach((row) => {
          if (Number(row.id) === Number(comic.id) || row.status !== 'published') return;
          const option = document.createElement('option');
          option.value = String(row.id);
          option.textContent = row.title || ('Story ' + row.id);
          select.appendChild(option);
        });
      } catch (err) {
        console.error(err);
      }
      select.value = [...select.options].some((option) => option.value === savedValue) ? savedValue : '';
      select.onchange = async () => {
        const nextValue = select.value;
        const label = select.options[select.selectedIndex] ? select.options[select.selectedIndex].textContent : 'None';
        const question = nextValue
          ? ('Readers who finish this story will open "' + label + '" next. Save that?')
          : 'Clear the next part?';
        if (!confirm(question)) {
          select.value = savedValue;
          return;
        }
        try {
          const res = await fetch('/api/comics/' + comic.id, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ next_comic_id: nextValue || null }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.error) {
            if (status) status.textContent = data.error || 'Could not save the next part.';
            select.value = savedValue;
            return;
          }
          if (status) status.textContent = nextValue ? 'Next part saved.' : 'Next part cleared.';
          if (data.status && editorComic) editorComic.status = data.status;
          await loadEditor(comic.id);
        } catch (err) {
          console.error(err);
          if (status) status.textContent = 'Could not save the next part.';
          select.value = savedValue;
        }
      };
    }

    async function loadEditor(comicId) {
      const res = await fetch(`/api/comics/${comicId}`);
      const comic = await res.json();
      
      editorComic = comic;
      const titleInput = document.getElementById('editor-comic-title');
      const descInput = document.getElementById('editor-comic-desc');
      if (descInput) descInput.value = comic.description || '';
      const reviewNote = document.getElementById('editor-review-note');
      if (reviewNote) reviewNote.classList.toggle('hidden', !REVIEW_LOCK_STATUSES.includes(comic.status));
      renderEditorStatusBar(comic);
      wireEditorNextPart(comic);
      if (titleInput) {
        titleInput.value = comic.title || '';
        titleInput.onkeydown = (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            saveComicDetails();
          }
        };
      }
      document.getElementById('editor-comic-genre').textContent = comic.genre;
      updateEditorCoverPreview(comic.cover_image || null);
      wireEditorCoverUpload(comicId);
      const status = document.getElementById('editor-cover-status');
      const coverBtn = document.getElementById('editor-cover-btn');
      if (comic.cover_image) {
        if (status) status.textContent = 'Cover saved — full image shown on Browse (3:2 works best).';
        if (coverBtn) coverBtn.textContent = 'Change Cover';
      } else {
        if (status) status.textContent = 'Click Add Cover. Recommended: 3:2 landscape (e.g. 1200×800).';
        if (coverBtn) coverBtn.textContent = 'Add Cover';
      }

      const downloadBox = document.getElementById('editor-allow-download');
      if (downloadBox) {
        downloadBox.checked = !!comic.allow_download;
        downloadBox.onchange = async () => {
          const turningOn = downloadBox.checked;
          if (turningOn) {
            const ack = confirm('Buyers keep this copy permanently, even after refunds or if you remove the story. Turning this off later does not remove copies already downloaded.');
            if (!ack) {
              downloadBox.checked = false;
              return;
            }
          }
          try {
            const res = await fetch(`/api/comics/${editingComicId}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                allow_download: turningOn ? 1 : 0,
                allow_download_ack: turningOn === true,
              }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
              showToast(data.error || 'Could not update offline download', 'error');
              downloadBox.checked = !turningOn;
              return;
            }
            downloadBox.checked = !!data.allow_download;
          } catch (err) {
            console.error(err);
            showToast('Could not update offline download', 'error');
            downloadBox.checked = !turningOn;
          }
        };
      }

      const priceInput = document.getElementById('editor-comic-price');
      if (priceInput) {
        priceInput.value = comic.price ? parseFloat(comic.price).toFixed(2) : '0.00';
        // Format on blur for standard dollar format (e.g. accept "10" as "10.00")
        priceInput.onblur = () => {
          let val = priceInput.value.trim().replace(/^\$/, '');
          if (/^\d+(\.\d{1,2})?$/.test(val)) {
            priceInput.value = parseFloat(val).toFixed(2);
          } else if (val === '') {
            priceInput.value = '0.00';
          }
        };
        // Pressing Enter in the price field saves (acts like clicking Save)
        priceInput.onkeydown = (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            saveComicDetails();
          }
        };
      }

      const pagesRes = await fetch(`/api/comics/${comicId}/pages`);
      const { pages } = await pagesRes.json();
      currentPages = pages || [];

      renderPagesList(pages);
      await loadEditorChapters(comicId);
    }

    async function loadEditorChapters(comicId) {
      const list = document.getElementById('editor-chapters-list');
      if (!list) return;
      try {
        const res = await fetch(`/api/comics/${comicId}/chapters`);
        const chapters = await res.json();
        if (!chapters.length) {
          list.innerHTML = '<div class="text-slate-500">No chapters yet. Add chapters to sell for credits (e.g. $0.99).</div>';
          return;
        }
        list.innerHTML = chapters.map(ch => `
          <div class="flex flex-wrap items-center gap-2 bg-slate-900 border border-slate-800 rounded-xl px-2 py-1.5" data-chapter-id="${ch.id}">
            <span class="flex-1 min-w-[8rem] font-medium">${escapeHtml(ch.title)}</span>
            <span class="text-slate-400">$${(ch.price_cents / 100).toFixed(2)}</span>
            <button type="button" class="px-2 py-0.5 border border-slate-700 rounded-lg hover:bg-slate-800" data-ch-edit="${ch.id}">Edit</button>
            <button type="button" class="px-2 py-0.5 border border-red-900/50 text-red-300 rounded-lg hover:bg-red-950/40" data-ch-del="${ch.id}">Delete</button>
          </div>
        `).join('');
        list.querySelectorAll('[data-ch-edit]').forEach(btn => {
          btn.onclick = async () => {
            const id = btn.getAttribute('data-ch-edit');
            const ch = chapters.find(c => String(c.id) === String(id));
            if (!ch) return;
            const title = prompt('Chapter title', ch.title);
            if (title === null) return;
            const priceStr = prompt('Price in USD (e.g. 0.99 or 0 for free)', (ch.price_cents / 100).toFixed(2));
            if (priceStr === null) return;
            const r = await fetch(`/api/chapters/${id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title: title.trim(), price: parseFloat(priceStr) || 0 }),
            });
            const d = await r.json();
            if (!r.ok) { showToast(d.error || 'Failed to update chapter', 'error'); return; }
            await loadEditorChapters(comicId);
          };
        });
        list.querySelectorAll('[data-ch-del]').forEach(btn => {
          btn.onclick = async () => {
            if (!confirm('Delete this chapter?')) return;
            const id = btn.getAttribute('data-ch-del');
            const r = await fetch(`/api/chapters/${id}`, { method: 'DELETE' });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) { showToast(d.error || 'Failed to delete', 'error'); return; }
            await loadEditorChapters(comicId);
          };
        });
      } catch (e) {
        list.innerHTML = '<div class="text-red-400">Could not load chapters</div>';
      }
    }

    async function addEditorChapter() {
      if (!editingComicId) return;
      const title = prompt('Chapter title');
      if (!title || !title.trim()) return;
      const priceStr = prompt('Price in USD (e.g. 0.99)', '0.99');
      if (priceStr === null) return;
      const price = parseFloat(priceStr) || 0;
      const r = await fetch(`/api/comics/${editingComicId}/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), price }),
      });
      const d = await r.json();
      if (!r.ok) { showToast(d.error || 'Failed to add chapter', 'error'); return; }
      await loadEditorChapters(editingComicId);
    }

    function renderPagesList(pages) {
      const container = document.getElementById('pages-list');
      container.innerHTML = '';

      if (!pages || !pages.length) {
        container.innerHTML = `<div class="text-sm text-slate-400 border border-slate-800 rounded-2xl p-4">No pages yet. Click "+ Add Page" above to upload the first page of your story.</div>`;
        return;
      }

      pages.forEach((page, index) => {
        const div = document.createElement('div');
        div.className = `bg-slate-950 border ${page.is_start ? 'border-emerald-700' : 'border-slate-800'} rounded-2xl p-2 sm:p-3 text-sm flex gap-2 sm:gap-3 items-start`;
        
        const thumb = page.image_path 
          ? `<img src="${escapeHtml(page.image_path)}" style="width:48px;height:48px;min-width:48px;" class="object-cover rounded-xl flex-shrink-0">`
          : `<div style="width:48px;height:48px;min-width:48px;" class="bg-slate-900 rounded-xl flex items-center justify-center text-lg flex-shrink-0">\u{1F4C4}</div>`;

        const choiceCount = page.choices ? page.choices.length : 0;

        div.innerHTML = `
          <div>${thumb}</div>
          <div class="flex-1 min-w-0 overflow-hidden">
            <div class="flex items-center gap-2">
              <span class="font-medium truncate" title="${escapeHtml(pageDisplayName(page))}">${escapeHtml(pageDisplayName(page))}</span>
              ${page.is_start ? '<span class="text-[10px] px-1.5 py-px bg-emerald-900 text-emerald-400 rounded">START</span>' : ''}
              ${(page.images && page.images.length > 1) ? `<span class="text-[10px] px-1.5 py-px bg-slate-800 text-slate-300 rounded">x${page.images.length}</span>` : ''}
            </div>
            <div class="text-xs text-slate-400 line-clamp-2 mt-0.5">${escapeHtml(page.text_content || '(no text)')}</div>
            <div class="text-[10px] mt-1 text-blue-400">${choiceCount} choice${choiceCount === 1 ? '' : 's'}</div>
            ${page.choices && page.choices.length > 0 ? `
              <div class="flex gap-1 mt-2">
                ${page.choices.slice(0,3).map(ch => 
                  ch.image ? `<img src="${escapeHtml(ch.image)}" class="w-8 h-8 object-cover rounded border border-slate-700">` : ''
                ).join('')}
              </div>` : ''}
          </div>
          <div class="flex flex-col gap-1 text-[10px] flex-shrink-0" style="min-width: 58px;">
            <button class="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 rounded text-xs" onclick="addChoiceToPage(${page.id}, event)">+ Choice</button>
            <button class="px-2 py-0.5 bg-blue-800 hover:bg-blue-700 rounded text-xs" onclick="editPage(${page.id}, event)">Edit</button>
            <button class="px-2 py-0.5 text-red-400 hover:bg-slate-800 rounded text-xs" onclick="deletePage(${page.id}, event)">Delete</button>
          </div>
        `;
        container.appendChild(div);
      });
    }

    async function addNewPage() {
      if (!editingComicId) return;
      const limits = await loadUploadLimits();
      const pageAccept = window.PypUploads ? window.PypUploads.acceptValue(limits) : 'image/jpeg,image/png,image/webp,image/gif';
      const pageHint = 'JPEG, PNG, WebP or GIF · up to ' + ((limits && limits.max_page_images) || 40) + ' images per page';

      // Create popup widget with MULTI file support for mass uploads
      const widget = document.createElement('div');
      widget.className = 'fixed inset-0 bg-black/70 flex items-center justify-center z-[9999]';
      widget.innerHTML = `
        <div id="add-pages-panel" class="bg-slate-900 border border-slate-700 rounded-3xl max-w-lg w-full mx-4">
          <div class="add-pages-pin p-4 sm:p-6 pb-2">
            <h3 class="text-xl font-semibold mb-2">Add Pages</h3>
            <div id="page-upload-hint" class="text-xs text-slate-400 mb-3">${escapeHtml(pageHint)}</div>
            <div class="mb-3">
              <label class="text-xs text-slate-400">Title prefix (optional)</label>
              <input id="page-title-prefix" type="text" class="w-full bg-slate-950 border border-slate-700 rounded-2xl px-4 py-2 text-sm mt-1" placeholder="e.g. Chapter 1 - ">
              <div id="use-filenames-row" class="flex items-center gap-2 mt-1.5">
                <input type="checkbox" id="use-filenames" class="accent-blue-600" checked>
                <label for="use-filenames" class="text-xs text-slate-400">Use filenames as titles (great for bulk)</label>
              </div>
            </div>
            <div id="single-extras">
              <div class="mb-3">
                <label class="text-xs text-slate-400">Page text / caption (optional)</label>
                <textarea id="page-text" rows="2" class="w-full bg-slate-950 border border-slate-700 rounded-2xl px-4 py-2 text-sm mt-1" placeholder="Describe this page..."></textarea>
              </div>
              <div class="flex items-center gap-2 mb-3">
                <input type="checkbox" id="make-start" class="accent-blue-600">
                <label for="make-start" class="text-sm">Make this the starting page</label>
              </div>
            </div>
            <div id="page-mode-row" class="hidden mb-3 text-xs text-slate-300">
              <label class="flex items-center gap-2"><input type="radio" name="page-image-mode" id="page-mode-one" value="one" checked> Put all images on one page (scrolling comic)</label>
              <label class="flex items-center gap-2 mt-1"><input type="radio" name="page-image-mode" id="page-mode-each" value="each"> Each image becomes its own page</label>
            </div>
            <p id="page-size-warning" class="hidden text-xs text-amber-300 mb-2"></p>
            <p id="page-width-warning" class="hidden text-xs text-amber-300 mb-2"></p>
            <p id="multi-file-hint" class="hidden text-xs text-slate-400 mb-3">Each image becomes its own page and uses its filename as the page title. The starting page stays as it is.</p>
            <div id="drop-zone" class="border-2 border-dashed border-blue-500 rounded-2xl p-4 text-center cursor-pointer hover:bg-slate-800 transition">
              <div class="text-3xl mb-1">📁</div>
              <div class="font-medium">Drag & drop images here</div>
              <div class="text-sm text-slate-400">or click to browse (multiple files OK)</div>
            </div>
            <input type="file" id="page-file-input" accept="${escapeHtml(pageAccept)}" multiple class="hidden">
            <p id="page-upload-message" class="hidden text-xs text-red-300 mt-2" role="status"></p>
          </div>
          <div id="selected-list" class="add-pages-scroll hidden mx-4 sm:mx-6 border border-slate-800 rounded-xl p-2 text-xs space-y-1 bg-slate-950"></div>
          <div class="add-pages-pin p-4 sm:p-6 pt-3">
            <div id="upload-progress" class="hidden mb-3">
              <div id="upload-progress-track"><div id="upload-progress-bar"></div></div>
              <p id="upload-progress-label" class="text-xs text-slate-400 mt-1"></p>
            </div>
            <div class="flex gap-3">
              <button type="button" id="cancel-page" class="flex-1 py-2 border border-slate-700 rounded-2xl text-sm">Cancel</button>
              <button type="button" id="upload-page" class="flex-1 py-2 bg-blue-600 hover:bg-blue-500 rounded-2xl text-sm font-medium disabled:opacity-50">Add Page(s)</button>
            </div>
            <div class="text-[10px] text-center text-slate-500 mt-2">Tip: For large stories, upload in batches of ~10-20 images.</div>
          </div>
        </div>
      `;

      document.body.appendChild(widget);
      widget.style.zIndex = '99999';
      const addPagesPanel = widget.querySelector('#add-pages-panel');
      if (addPagesPanel) addPagesPanel.addEventListener('click', function (event) { event.stopImmediatePropagation(); });

      const dropZone = widget.querySelector('#drop-zone');
      const fileInput = widget.querySelector('#page-file-input');
      const selectedList = widget.querySelector('#selected-list');
      const prefixInput = widget.querySelector('#page-title-prefix');
      const useFilenamesCb = widget.querySelector('#use-filenames');
      const singleExtras = widget.querySelector('#single-extras');
      const textArea = widget.querySelector('#page-text');
      const makeStart = widget.querySelector('#make-start');
      const cancelBtn = widget.querySelector('#cancel-page');
      const uploadBtn = widget.querySelector('#upload-page');
      const pageMessage = widget.querySelector('#page-upload-message');
      const useFilenamesRow = widget.querySelector('#use-filenames-row');
      const multiHint = widget.querySelector('#multi-file-hint');
      const modeRow = widget.querySelector('#page-mode-row');
      const modeOne = widget.querySelector('#page-mode-one');
      const modeEach = widget.querySelector('#page-mode-each');
      const sizeWarning = widget.querySelector('#page-size-warning');
      const widthWarning = widget.querySelector('#page-width-warning');
      const progressWrap = widget.querySelector('#upload-progress');
      const progressBar = widget.querySelector('#upload-progress-bar');
      const progressLabel = widget.querySelector('#upload-progress-label');

      let selectedFiles = [];

      function sortSelectedNaturally() {
        selectedFiles.sort(function (a, b) {
          return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        });
      }

      function largeFileWarnings(files) {
        return (files || []).filter(function (file) { return Number(file.size) > 4 * 1024 * 1024; }).map(function (file) {
          return file.name + ' is ' + (file.size / 1024 / 1024).toFixed(1) + ' MB. Large images load slowly on phones; saving as WebP or JPEG usually makes them much smaller.';
        });
      }

      function readNaturalWidth(file) {
        return new Promise(function (resolve) {
          const url = URL.createObjectURL(file);
          const img = new Image();
          img.onload = function () {
            const width = img.naturalWidth;
            URL.revokeObjectURL(url);
            resolve(width);
          };
          img.onerror = function () {
            URL.revokeObjectURL(url);
            resolve(0);
          };
          img.src = url;
        });
      }

      async function refreshSelectionWarnings() {
        const large = largeFileWarnings(selectedFiles);
        if (sizeWarning) {
          sizeWarning.textContent = large.join(' ');
          sizeWarning.classList.toggle('hidden', !large.length);
        }
        if (!widthWarning) return;
        const widths = [];
        for (let i = 0; i < selectedFiles.length; i++) {
          const width = await readNaturalWidth(selectedFiles[i]);
          if (width > 0 && widths.indexOf(width) === -1) widths.push(width);
        }
        if (widths.length > 1) {
          widthWarning.textContent = 'These images have different widths (' + widths.map(function (w) { return w + 'px'; }).join(', ') + '). They will all be shown at the same width, so some may look larger or blurrier. For a seamless strip, export every part at the same width.';
          widthWarning.classList.remove('hidden');
        } else {
          widthWarning.textContent = '';
          widthWarning.classList.add('hidden');
        }
      }

      function updateSelectedUI() {
        sortSelectedNaturally();
        const multi = selectedFiles.length > 1;
        const eachPage = !!(modeEach && modeEach.checked);
        if (modeRow) modeRow.classList.toggle('hidden', !multi);
        if (selectedFiles.length === 0) {
          selectedList.classList.add('hidden');
          selectedList.innerHTML = '';
          singleExtras.style.display = '';
          if (useFilenamesRow) useFilenamesRow.style.display = '';
          if (multiHint) multiHint.classList.add('hidden');
          refreshSelectionWarnings();
          applyModeLimits(true);
          return;
        }

        const hideExtras = multi && eachPage;
        singleExtras.style.display = hideExtras ? 'none' : '';
        if (useFilenamesRow) useFilenamesRow.style.display = hideExtras ? 'none' : '';
        if (multiHint) multiHint.classList.toggle('hidden', !(multi && eachPage));
        selectedList.classList.remove('hidden');
        selectedList.innerHTML = '';
        refreshSelectionWarnings();

        const totalSize = selectedFiles.reduce((sum, f) => sum + f.size, 0);
        const header = document.createElement('div');
        header.className = 'flex justify-between items-center px-1 pb-1 text-[10px] text-slate-400 border-b border-slate-800 mb-1';
        header.innerHTML = `<span>${selectedFiles.length} image(s) selected • ${(totalSize / 1024 / 1024).toFixed(1)} MB total</span>`;
        const clearAll = document.createElement('button');
        clearAll.textContent = 'Clear all';
        clearAll.className = 'text-blue-400 hover:underline';
        clearAll.onclick = () => { selectedFiles = []; updateSelectedUI(); };
        header.appendChild(clearAll);
        selectedList.appendChild(header);

        selectedFiles.forEach((file, idx) => {
          const row = document.createElement('div');
          row.className = 'flex items-center gap-2 px-1 py-0.5 hover:bg-slate-900 rounded';
          const sizeMB = (file.size / 1024 / 1024).toFixed(1);
          const name = file.name.length > 28 ? file.name.slice(0,25) + '…' : file.name;

          // Small thumbnail preview
          const thumb = document.createElement('img');
          thumb.className = 'w-8 h-8 object-cover rounded border border-slate-700 flex-shrink-0';
          const url = URL.createObjectURL(file);
          thumb.src = url;
          // cleanup later not critical in widget lifetime

          const left = document.createElement('div');
          left.className = 'flex-1 flex items-center gap-2 min-w-0';
          left.appendChild(thumb);
          const nm = document.createElement('span');
          nm.className = 'truncate';
          nm.textContent = name;
          left.appendChild(nm);
          const sz = document.createElement('span');
          sz.className = 'text-[10px] text-slate-500 flex-shrink-0';
          sz.textContent = sizeMB + 'MB';
          left.appendChild(sz);
          row.appendChild(left);

          const rm = document.createElement('button');
          rm.className = 'text-red-400 hover:text-red-300 text-xs px-1';
          rm.textContent = '✕';
          rm.onclick = () => {
            selectedFiles.splice(idx, 1);
            URL.revokeObjectURL(url);
            updateSelectedUI();
          };
          row.appendChild(rm);
          selectedList.appendChild(row);
        });
        applyModeLimits(true);
      }

      function uploadMode() {
        return (modeEach && modeEach.checked) ? 'each' : 'one';
      }

      function addFiles(newFiles) {
        const picked = window.PypUploads
          ? window.PypUploads.selectFiles(selectedFiles, newFiles, limits, { mode: uploadMode() })
          : { accepted: newFiles, messages: [] };
        selectedFiles = selectedFiles.concat(picked.accepted);
        const message = picked.messages.join(' ');
        setUploadMessage(pageMessage, message);
        if (message) showToast(message, 'error');
        // Do not auto-fill "title prefix" with the filename — that becomes a bulk
        // prefix and messes up multi-file names. Filenames are used as page titles
        // when "Use filenames as titles" is checked (default).
        updateSelectedUI();
      }

      // Click to browse (multi)
      dropZone.onclick = () => fileInput.click();

      fileInput.onchange = (e) => {
        if (e.target.files && e.target.files.length) {
          addFiles(Array.from(e.target.files));
          fileInput.value = ''; // reset so same files can be re-selected if needed
        }
      };

      // Drag and drop multi
      dropZone.ondragover = (e) => {
        e.preventDefault();
        dropZone.classList.add('bg-slate-800', 'border-blue-400');
      };
      dropZone.ondragleave = () => {
        dropZone.classList.remove('bg-slate-800', 'border-blue-400');
      };
      dropZone.ondrop = (e) => {
        e.preventDefault();
        dropZone.classList.remove('bg-slate-800', 'border-blue-400');
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          addFiles(Array.from(e.dataTransfer.files));
        }
      };

      const modeLimitMessage = 'Each image becomes its own page: up to 25 images and 100 MB per batch. Remove some or switch back.';
      const hintEl = widget.querySelector('#page-upload-hint');

      function setUploadEnabled(enabled) {
        if (!uploadBtn) return;
        uploadBtn.disabled = !enabled;
        uploadBtn.classList.toggle('opacity-50', !enabled);
        uploadBtn.classList.toggle('cursor-not-allowed', !enabled);
      }

      function updateUploadHint() {
        if (!hintEl) return;
        const eachVisible = !!(modeEach && modeEach.checked && modeRow && !modeRow.classList.contains('hidden'));
        if (eachVisible) {
          hintEl.textContent = window.PypUploads
            ? window.PypUploads.batchHint(limits)
            : 'JPEG, PNG, WebP or GIF · up to 25 images, 100 MB total per batch';
        } else {
          hintEl.textContent = 'JPEG, PNG, WebP or GIF · up to ' + ((limits && limits.max_page_images) || 40) + ' images per page';
        }
      }

      function applyModeLimits(keepMessage) {
        updateUploadHint();
        const modeRowHidden = !modeRow || modeRow.classList.contains('hidden');
        const eachOverLimit = uploadMode() === 'each' && !modeRowHidden && selectedFiles.length > 0;
        let blocked = false;
        if (eachOverLimit) {
          const checked = window.PypUploads
            ? window.PypUploads.selectFiles([], selectedFiles, limits, { mode: 'each' })
            : { accepted: selectedFiles, messages: [] };
          blocked = checked.messages.length > 0 || checked.accepted.length !== selectedFiles.length;
        }
        if (blocked) {
          setUploadMessage(pageMessage, modeLimitMessage);
          setUploadEnabled(false);
          return;
        }
        setUploadEnabled(true);
        if (!keepMessage || (pageMessage && pageMessage.textContent === modeLimitMessage)) {
          if (pageMessage && pageMessage.textContent === modeLimitMessage) setUploadMessage(pageMessage, '');
          else if (!keepMessage && pageMessage && !pageMessage.classList.contains('hidden') && pageMessage.textContent === modeLimitMessage) {
            setUploadMessage(pageMessage, '');
          }
        }
        if (pageMessage && pageMessage.textContent === modeLimitMessage) setUploadMessage(pageMessage, '');
      }

      if (modeOne) modeOne.addEventListener('change', function () { updateSelectedUI(); });
      if (modeEach) modeEach.addEventListener('change', function () { updateSelectedUI(); });

      cancelBtn.onclick = () => {
        selectedFiles.forEach(f => { /* urls auto GC */ });
        widget.remove();
      };

      uploadBtn.onclick = async () => {
        if (selectedFiles.length === 0) {
          setUploadMessage(pageMessage, 'Please select or drop at least one image');
          showToast('Please select or drop at least one image', 'error');
          return;
        }
        if (!editingComicId) {
          setUploadMessage(pageMessage, 'No story selected. Close this and open the editor again.');
          showToast('No story selected. Close this and open the editor again.', 'error');
          return;
        }

        const prefix = (prefixInput.value || '').trim();
        const useFilenames = useFilenamesCb.checked;

        uploadBtn.textContent = 'Uploading…';
        uploadBtn.disabled = true;
        cancelBtn.disabled = true;

        let progressFileIndex = 1;
        let progressFinishedBytes = 0;
        function showUploadProgress(pct, fileEvent) {
          const count = selectedFiles.length;
          let percent = Math.max(0, Math.min(100, Math.round(pct)));
          let index = Math.min(count, Math.max(1, Math.ceil((percent / 100) * count)));
          if (fileEvent && fileEvent.onePage) {
            const totalBytes = selectedFiles.reduce(function (sum, file) { return sum + (Number(file.size) || 0); }, 0) || 1;
            const sent = progressFinishedBytes + (Number(fileEvent.loaded) || 0);
            percent = Math.max(0, Math.min(100, Math.round((sent / totalBytes) * 100)));
            index = fileEvent.index;
          }
          if (progressWrap) progressWrap.classList.remove('hidden');
          if (progressBar) progressBar.style.width = percent + '%';
          if (progressLabel) {
            progressLabel.textContent = 'Uploading ' + index + ' of ' + count + ' · ' + percent + '%';
          }
        }

        function resetUploadButton() {
          uploadBtn.textContent = 'Add Page(s)';
          setUploadEnabled(true);
          cancelBtn.disabled = false;
          applyModeLimits(true);
          if (progressWrap) progressWrap.classList.add('hidden');
          if (progressBar) progressBar.style.width = '0';
        }

        function postForm(url, form, progress) {
          return new Promise(function (resolve, reject) {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', url);
            xhr.withCredentials = true;
            if (xhr.upload) {
              xhr.upload.onprogress = function (event) {
                if (!(event.lengthComputable && event.total > 0)) return;
                if (progress && progress.onePage) {
                  showUploadProgress(0, {
                    onePage: true,
                    index: progress.index,
                    loaded: event.loaded,
                  });
                  return;
                }
                showUploadProgress((event.loaded / event.total) * 100);
              };
            }
            xhr.onload = function () {
              const text = xhr.responseText || '';
              let data = {};
              if (text) {
                try { data = JSON.parse(text); }
                catch (_) { data = { error: text.slice(0, 200) || ('HTTP ' + xhr.status) }; }
              }
              resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data: data });
            };
            xhr.onerror = function () { reject(new Error('network or browser error')); };
            xhr.onabort = function () { reject(new Error('upload aborted')); };
            xhr.send(form);
          });
        }

        try {
          showUploadProgress(0);
          const putOnOnePage = selectedFiles.length > 1 && !(modeEach && modeEach.checked);
          if (putOnOnePage) {
            const maxPageImages = (limits && limits.max_page_images) || 40;
            if (selectedFiles.length > maxPageImages) {
              const limitMessage = 'A page can have at most 40 images. Remove some or start a new page.';
              setUploadMessage(pageMessage, limitMessage);
              showToast(limitMessage, 'error');
              resetUploadButton();
              return;
            }
            const fileName = fileBaseName(selectedFiles[0].name);
            const prefixVal = (prefixInput.value || '').trim();
            let title;
            if (useFilenames && prefixVal) title = `${prefixVal} ${fileName}`.trim();
            else if (useFilenames) title = fileName;
            else if (prefixVal) title = prefixVal;
            else title = fileName;
            const singleForm = new FormData();
            singleForm.append('image', selectedFiles[0]);
            singleForm.append('title', title);
            singleForm.append('text_content', (textArea && textArea.value || '').trim());
            singleForm.append('is_start', (makeStart && makeStart.checked) ? '1' : '0');
            progressFileIndex = 1;
            progressFinishedBytes = 0;
            const created = await postForm(`/api/comics/${editingComicId}/pages`, singleForm, { onePage: true, index: 1 });
            progressFinishedBytes += Number(selectedFiles[0].size) || 0;
            const page = created.data;
            if (!created.ok || page.error) {
              const uploadError = page.error || `Upload failed (HTTP ${created.status}).`;
              setUploadMessage(pageMessage, uploadError);
              showToast(uploadError, 'error');
              resetUploadButton();
              return;
            }
            let savedCount = 1;
            for (let i = 1; i < selectedFiles.length; i++) {
              progressFileIndex = i + 1;
              const more = new FormData();
              more.append('images', selectedFiles[i]);
              const appended = await postForm(`/api/pages/${page.id}/images`, more, { onePage: true, index: i + 1 });
              progressFinishedBytes += Number(selectedFiles[i].size) || 0;
              if (!appended.ok || (appended.data && appended.data.error)) {
                const failedName = selectedFiles[i].name;
                const keepMessage = failedName + ' failed. The page was saved with the first ' + savedCount + ' image' + (savedCount === 1 ? '' : 's') + '.';
                setUploadMessage(pageMessage, keepMessage);
                showToast(keepMessage, 'error');
                resetUploadButton();
                try { await loadEditor(editingComicId); } catch (reloadErr) { console.error(reloadErr); }
                return;
              }
              savedCount += 1;
            }
            widget.remove();
            try {
              await loadEditor(editingComicId);
            } catch (reloadErr) {
              console.error(reloadErr);
              showToast('Images uploaded, but the editor failed to refresh. Close and reopen the story.', 'error');
            }
            return;
          }
          // Single file: rich endpoint (title, caption, start page)
          if (selectedFiles.length === 1) {
            const fileName = fileBaseName(selectedFiles[0].name);
            const prefixVal = (prefixInput.value || '').trim();
            // Prefer: optional prefix+filename, else filename, else typed prefix alone
            let title;
            if (useFilenames && prefixVal) title = `${prefixVal} ${fileName}`.trim();
            else if (useFilenames) title = fileName;
            else if (prefixVal) title = prefixVal;
            else title = fileName;
            const singleForm = new FormData();
            singleForm.append('image', selectedFiles[0]);
            singleForm.append('title', title);
            singleForm.append('text_content', (textArea && textArea.value || '').trim());
            singleForm.append('is_start', (makeStart && makeStart.checked) ? '1' : '0');

            const res = await postForm(`/api/comics/${editingComicId}/pages`, singleForm);
            const page = res.data;
            if (!res.ok || page.error) {
              const uploadError = page.error || `Upload failed (HTTP ${res.status}).`;
              setUploadMessage(pageMessage, uploadError);
              showToast(uploadError, 'error');
              resetUploadButton();
              return;
            }
            widget.remove();
            try {
              await loadEditor(editingComicId);
            } catch (reloadErr) {
              console.error(reloadErr);
              showToast('Image uploaded, but the editor failed to refresh. Close and reopen the story.', 'error');
            }
            return;
          }

          // Bulk path
          const form = new FormData();
          selectedFiles.forEach(f => form.append('images', f));
          if (prefix) form.append('title_prefix', prefix);

          const res = await postForm(`/api/comics/${editingComicId}/pages/bulk`, form);
          const data = res.data;

          if (!res.ok || data.error) {
            const uploadError = data.error || `Upload failed (HTTP ${res.status}).`;
            setUploadMessage(pageMessage, uploadError);
            showToast(uploadError, 'error');
            resetUploadButton();
            return;
          }
          widget.remove();
          try {
            await loadEditor(editingComicId);
          } catch (reloadErr) {
            console.error(reloadErr);
            showToast('Images uploaded, but the editor failed to refresh. Close and reopen the story.', 'error');
          }
        } catch (e) {
          console.error('Upload error:', e);
          const uploadError = 'Upload failed: ' + (e && e.message ? e.message : 'network or browser error') +
            '. Check that you are logged in and try again.';
          setUploadMessage(pageMessage, uploadError);
          showToast(uploadError, 'error');
          resetUploadButton();
        }
      };

      // Initial state
      updateSelectedUI();
    }

    async function addChoiceToPage(pageId, ev) {
      ev.stopImmediatePropagation();

      // Get current pages for target selection
      const pagesRes = await fetch(`/api/comics/${editingComicId}/pages`);
      const { pages } = await pagesRes.json();

      const otherPages = pages.filter(p => p.id !== pageId);
      if (!otherPages.length) {
        const createNew = confirm('No other pages yet. Create a new page as the destination for this choice?');
        if (createNew) {
          await addNewPage(); // user can add page first
        }
        return;
      }

      const limits = await loadUploadLimits();
      const choiceAccept = window.PypUploads ? window.PypUploads.acceptValue(limits) : 'image/jpeg,image/png,image/webp,image/gif';
      const choiceHint = window.PypUploads ? window.PypUploads.eachHint(limits) : 'JPEG, PNG, WebP or GIF · up to 25 MB each';

      // Create widget for image-based choice (no text box)
      const widget = document.createElement('div');
      widget.className = 'fixed inset-0 bg-black/70 flex items-center justify-center z-[9999]';
      let optionsHtml = otherPages.map(p =>
        `<option value="${p.id}">${escapeHtml(pageDisplayName(p))}</option>`
      ).join('');

      widget.innerHTML = `
        <div class="bg-slate-900 border border-slate-700 rounded-3xl p-6 max-w-md w-full mx-4" onclick="event.stopImmediatePropagation()">
          <h3 class="text-xl font-semibold mb-4">Add Image Choice</h3>
          
          <div class="mb-4">
            <label class="text-xs text-slate-400 block mb-1">Destination Page</label>
            <select id="choice-target" class="w-full bg-slate-950 border border-slate-700 rounded-2xl px-4 py-2 text-sm">
              ${optionsHtml}
            </select>
          </div>

          <!-- Drag & Drop for Choice Image -->
          <div id="choice-drop-zone" class="border-2 border-dashed border-amber-500 rounded-2xl p-8 text-center mb-4 cursor-pointer hover:bg-slate-800 transition">
            <div class="text-3xl mb-2">🖼️</div>
            <div class="font-medium">Drag & drop choice image here</div>
            <div class="text-sm text-slate-400">or click to browse</div>
            <div class="text-xs text-slate-500 mt-2">${escapeHtml(choiceHint)}</div>
            <input type="file" id="choice-file-input" accept="${escapeHtml(choiceAccept)}" class="hidden">
          </div>
          <p id="choice-upload-message" class="hidden text-xs text-red-300 mb-3" role="status"></p>

          <div class="flex gap-3">
            <button id="cancel-choice" class="flex-1 py-2 border border-slate-700 rounded-2xl text-sm">Cancel</button>
            <button id="add-choice-btn" class="flex-1 py-2 bg-amber-600 hover:bg-amber-500 rounded-2xl text-sm font-medium">Add Choice</button>
          </div>
          <div class="text-[10px] text-center text-slate-400 mt-2">Choices are now visual images (text optional in future).</div>
        </div>
      `;

      document.body.appendChild(widget);
      widget.style.zIndex = '99999';  // Ensure always on top of editor modals

      const dropZone = widget.querySelector('#choice-drop-zone');
      const fileInput = widget.querySelector('#choice-file-input');
      const targetSelect = widget.querySelector('#choice-target');
      const cancelBtn = widget.querySelector('#cancel-choice');
      const addBtn = widget.querySelector('#add-choice-btn');
      const choiceMessage = widget.querySelector('#choice-upload-message');

      let selectedFile = null;

      function acceptChoiceFile(file) {
        const problem = window.PypUploads ? window.PypUploads.fileProblem(file, limits) : '';
        if (problem) {
          selectedFile = null;
          setUploadMessage(choiceMessage, problem);
          showToast(problem, 'error');
          return;
        }
        selectedFile = file;
        setUploadMessage(choiceMessage, '');
        dropZone.replaceChildren();
        const name = document.createElement('div');
        name.className = 'text-emerald-400';
        name.textContent = '✓ ' + file.name;
        const change = document.createElement('div');
        change.className = 'text-xs text-slate-400 mt-1';
        change.textContent = 'Click to change';
        dropZone.appendChild(name);
        dropZone.appendChild(change);
        if (fileInput.parentNode !== dropZone) dropZone.appendChild(fileInput);
      }

      // Click browse
      dropZone.onclick = () => fileInput.click();

      fileInput.onchange = (e) => {
        if (e.target.files[0]) acceptChoiceFile(e.target.files[0]);
      };

      // Drag & drop
      dropZone.ondragover = e => { e.preventDefault(); dropZone.classList.add('bg-slate-800', 'border-amber-400'); };
      dropZone.ondragleave = () => dropZone.classList.remove('bg-slate-800', 'border-amber-400');
      dropZone.ondrop = (e) => {
        e.preventDefault();
        dropZone.classList.remove('bg-slate-800', 'border-amber-400');
        if (e.dataTransfer.files[0]) acceptChoiceFile(e.dataTransfer.files[0]);
      };

      cancelBtn.onclick = () => widget.remove();

      addBtn.onclick = async () => {
        if (!selectedFile) {
          setUploadMessage(choiceMessage, 'Please select or drop an image for this choice');
          showToast('Please select or drop an image for this choice', 'error');
          return;
        }
        const targetId = parseInt(targetSelect.value);
        if (!targetId) {
          setUploadMessage(choiceMessage, 'Select a destination page');
          showToast('Select a destination page', 'error');
          return;
        }

        const form = new FormData();
        form.append('image', selectedFile);
        form.append('to_page_id', targetId);
        // choice_text left empty since we're using images

        addBtn.textContent = 'Adding...';
        addBtn.disabled = true;

        try {
          const res = await fetch(`/api/pages/${pageId}/choices`, {
            method: 'POST',
            body: form
          });
          const result = await res.json();
          
          widget.remove();
          
          if (result.error) {
            showToast(result.error, 'error');
          } else {
            await loadEditor(editingComicId);
          }
        } catch (e) {
          showToast('Failed to add choice', 'error');
          widget.remove();
        }
      };
    }

    async function addChoice(fromPageId, choiceText, toPageId) {
      const res = await fetch(`/api/pages/${fromPageId}/choices`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ choice_text: choiceText, to_page_id: toPageId })
      });
      const result = await res.json();
      if (result.error) showToast(result.error, 'error');
      else await loadEditor(editingComicId);
    }

    async function deletePage(pageId, ev) {
      ev.stopImmediatePropagation();
      if (!confirm('Delete this page and all its choices?')) return;
      
      await fetch(`/api/pages/${pageId}`, { method: 'DELETE' });
      await loadEditor(editingComicId);
    }

    async function editPage(pageId, ev) {
      ev.stopImmediatePropagation();

      // Find the page data (from current list)
      let page = currentPages.find(p => p.id === pageId);
      if (!page) {
        // fallback fetch
        const res = await fetch(`/api/comics/${editingComicId}/pages`);
        const data = await res.json();
        page = data.pages.find(p => p.id === pageId);
      }
      if (!page) { showToast('Page not found', 'error'); return; }
      const limits = await loadUploadLimits();
      const editAccept = window.PypUploads ? window.PypUploads.acceptValue(limits) : 'image/jpeg,image/png,image/webp,image/gif';
      const editHint = window.PypUploads ? window.PypUploads.eachHint(limits) : 'JPEG, PNG, WebP or GIF · up to 25 MB each';

      // Create edit widget similar to add
      const widget = document.createElement('div');
      widget.className = 'fixed inset-0 bg-black/70 flex items-center justify-center z-[9999]';
      widget.innerHTML = `
        <div class="bg-slate-900 border border-slate-700 rounded-3xl p-6 max-w-lg w-full mx-4 max-h-[90vh] overflow-y-auto" onclick="event.stopImmediatePropagation()">
          <h3 class="text-xl font-semibold mb-4">Edit Page</h3>

          <div class="mb-3">
            <label class="text-xs text-slate-400">Page Title / Name</label>
            <input id="edit-page-title" type="text" value="${escapeHtml(page.title || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-2xl px-4 py-2 text-sm mt-1">
          </div>

          <div class="mb-4">
            <label class="text-xs text-slate-400">Images</label>
            <p class="text-xs text-slate-500 mt-1 mb-2">Image changes are saved right away.</p>
            <div id="edit-image-list" class="space-y-2 mb-2"></div>
            <p id="edit-width-warning" class="hidden text-xs text-amber-300 mb-2"></p>
            <p id="edit-size-warning" class="hidden text-xs text-amber-300 mb-2"></p>
            <p id="edit-limit-note" class="hidden text-xs text-slate-400 mb-2">This page already has 40 images.</p>
            <label class="text-xs text-slate-400">Add images</label>
            <div id="edit-drop-zone" class="border-2 border-dashed border-blue-500 rounded-2xl p-6 text-center mb-2 cursor-pointer hover:bg-slate-800 text-sm">
              <div>Drop images here or click</div>
              <div class="text-xs text-slate-500 mt-2">${escapeHtml(editHint)}</div>
              <input type="file" id="edit-page-file" accept="${escapeHtml(editAccept)}" multiple class="hidden">
            </div>
            <p id="edit-upload-message" class="hidden text-xs text-red-300" role="status"></p>
          </div>

          <div class="mb-4">
            <label class="text-xs text-slate-400">Page text / caption</label>
            <textarea id="edit-page-text" rows="4" class="w-full bg-slate-950 border border-slate-700 rounded-2xl px-4 py-2 text-sm mt-1">${escapeHtml(page.text_content || '')}</textarea>
          </div>

          <div class="flex gap-3">
            <button id="cancel-edit" class="flex-1 py-2 border border-slate-700 rounded-2xl text-sm">Cancel</button>
            <button id="save-edit" class="flex-1 py-2 bg-blue-600 hover:bg-blue-500 rounded-2xl text-sm font-medium">Save Changes</button>
          </div>
        </div>
      `;

      document.body.appendChild(widget);
      widget.style.zIndex = '99999';

      const dropZone = widget.querySelector('#edit-drop-zone');
      const fileInput = widget.querySelector('#edit-page-file');
      const titleInput = widget.querySelector('#edit-page-title');
      const textInput = widget.querySelector('#edit-page-text');
      const cancelBtn = widget.querySelector('#cancel-edit');
      const saveBtn = widget.querySelector('#save-edit');
      const editMessage = widget.querySelector('#edit-upload-message');

      const imageList = widget.querySelector('#edit-image-list');
      const widthWarning = widget.querySelector('#edit-width-warning');
      const sizeWarning = widget.querySelector('#edit-size-warning');
      const limitNote = widget.querySelector('#edit-limit-note');
      let editImages = Array.isArray(page.images) ? page.images.slice() : (page.image_path ? [{ id: null, url: page.image_path, width: null, height: null, alt: '' }] : []);

      function showEditWidthWarning(images) {
        const widths = [];
        (images || []).forEach(function (item) {
          const width = Number(item.width);
          if (width > 0 && widths.indexOf(width) === -1) widths.push(width);
        });
        if (widths.length > 1) {
          widthWarning.textContent = 'These images have different widths (' + widths.map(function (w) { return w + 'px'; }).join(', ') + '). They will all be shown at the same width, so some may look larger or blurrier. For a seamless strip, export every part at the same width.';
          widthWarning.classList.remove('hidden');
        } else {
          widthWarning.textContent = '';
          widthWarning.classList.add('hidden');
        }
      }

      function renderEditImages() {
        imageList.replaceChildren();
        const maxPageImages = (limits && limits.max_page_images) || 40;
        const atLimit = editImages.length >= maxPageImages;
        if (limitNote) limitNote.classList.toggle('hidden', !atLimit);
        dropZone.style.pointerEvents = atLimit ? 'none' : '';
        dropZone.style.opacity = atLimit ? '0.5' : '';
        editImages.forEach(function (item, index) {
          const row = document.createElement('div');
          row.className = 'flex gap-2 items-start bg-slate-950 border border-slate-800 rounded-xl p-2';
          const thumb = document.createElement('img');
          thumb.src = item.url;
          thumb.alt = '';
          thumb.style.width = '48px';
          thumb.style.height = '48px';
          thumb.style.objectFit = 'cover';
          thumb.style.objectPosition = 'top';
          thumb.className = 'rounded-lg flex-shrink-0';
          const meta = document.createElement('div');
          meta.className = 'flex-1 min-w-0';
          const label = document.createElement('div');
          label.className = 'text-xs text-slate-300';
          const sizeText = (item.width && item.height) ? (item.width + ' x ' + item.height) : 'Size unknown';
          label.textContent = (index + 1) + ' · ' + sizeText;
          const alt = document.createElement('input');
          alt.type = 'text';
          alt.className = 'w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs mt-1';
          alt.placeholder = 'Alt text';
          alt.value = item.alt || '';
          alt.setAttribute('aria-label', 'Alt text for image ' + (index + 1));
          function saveAlt() {
            if (item.id == null) return Promise.resolve(false);
            return fetch('/api/pages/' + pageId + '/images/' + item.id, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ alt: alt.value }),
            }).then(function (res) { return res.json().then(function (data) { return { ok: res.ok, data: data }; }); })
              .then(function (result) {
                if (!result.ok) {
                  setUploadMessage(editMessage, (result.data && result.data.error) || 'Could not save alt text');
                  return false;
                }
                item.alt = alt.value;
                const saved = result.data && result.data.images && result.data.images.find(function (image) {
                  return Number(image.id) === Number(item.id);
                });
                if (saved) item.alt = saved.alt;
                return true;
              }).catch(function () {
                setUploadMessage(editMessage, 'Could not save alt text');
                return false;
              });
          }
          let lastSavedAlt = alt.value;
          alt.addEventListener('change', function () {
            if (alt.value === lastSavedAlt) return;
            saveAlt().then(function (saved) { if (saved) lastSavedAlt = alt.value; });
          });
          meta.appendChild(label);
          meta.appendChild(alt);
          const actions = document.createElement('div');
          actions.className = 'flex flex-col gap-1';
          function moveButton(text, aria, disabled, direction) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'px-2 py-0.5 bg-slate-800 hover:bg-slate-700 rounded text-xs';
            btn.textContent = text;
            btn.setAttribute('aria-label', aria);
            btn.disabled = disabled;
            btn.addEventListener('click', async function () {
              const ids = editImages.map(function (image) { return image.id; });
              const swap = direction === 'up' ? index - 1 : index + 1;
              if (swap < 0 || swap >= ids.length) return;
              const tmp = ids[index];
              ids[index] = ids[swap];
              ids[swap] = tmp;
              const res = await fetch('/api/pages/' + pageId + '/images/order', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids: ids }),
              });
              const data = await res.json();
              if (!res.ok) {
                setUploadMessage(editMessage, data.error || 'Could not reorder images');
                return;
              }
              editImages = data.images || [];
              renderEditImages();
            });
            return btn;
          }
          if (index > 0) actions.appendChild(moveButton('Up', 'Move image ' + (index + 1) + ' up', false, 'up'));
          if (index < editImages.length - 1) actions.appendChild(moveButton('Down', 'Move image ' + (index + 1) + ' down', false, 'down'));
          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'px-2 py-0.5 text-red-400 hover:bg-slate-800 rounded text-xs';
          removeBtn.textContent = 'Remove';
          removeBtn.setAttribute('aria-label', 'Remove image ' + (index + 1));
          removeBtn.addEventListener('click', async function () {
            if (item.id == null) return;
            const res = await fetch('/api/pages/' + pageId + '/images/' + item.id, { method: 'DELETE' });
            const data = await res.json();
            if (!res.ok) {
              setUploadMessage(editMessage, data.error || 'Could not remove image');
              return;
            }
            editImages = data.images || [];
            renderEditImages();
          });
          actions.appendChild(removeBtn);
          row.appendChild(thumb);
          row.appendChild(meta);
          row.appendChild(actions);
          imageList.appendChild(row);
        });
        showEditWidthWarning(editImages);
      }

      async function addEditFiles(fileList) {
        const incoming = Array.from(fileList || []);
        incoming.sort(function (a, b) {
          return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        });
        const maxPageImages = (limits && limits.max_page_images) || 40;
        if (editImages.length + incoming.length > maxPageImages) {
          const limitMessage = 'A page can have at most 40 images. Remove some or start a new page.';
          setUploadMessage(editMessage, limitMessage);
          showToast(limitMessage, 'error');
          return;
        }
        const large = incoming.filter(function (file) { return Number(file.size) > 4 * 1024 * 1024; }).map(function (file) {
          return file.name + ' is ' + (file.size / 1024 / 1024).toFixed(1) + ' MB. Large images load slowly on phones; saving as WebP or JPEG usually makes them much smaller.';
        });
        sizeWarning.textContent = large.join(' ');
        sizeWarning.classList.toggle('hidden', !large.length);
        for (let i = 0; i < incoming.length; i++) {
          const file = incoming[i];
          const problem = window.PypUploads ? window.PypUploads.fileProblem(file, limits) : '';
          if (problem) {
            setUploadMessage(editMessage, problem);
            showToast(problem, 'error');
            return;
          }
          const form = new FormData();
          form.append('images', file);
          const res = await fetch('/api/pages/' + pageId + '/images', { method: 'POST', body: form });
          const data = await res.json();
          if (!res.ok) {
            setUploadMessage(editMessage, data.error || ('Could not add ' + file.name));
            showToast(data.error || ('Could not add ' + file.name), 'error');
            return;
          }
          editImages = data.images || [];
          renderEditImages();
        }
        setUploadMessage(editMessage, '');
      }

      renderEditImages();

      dropZone.onclick = () => { if (editImages.length < ((limits && limits.max_page_images) || 40)) fileInput.click(); };
      fileInput.onchange = (e) => {
        if (e.target.files && e.target.files.length) addEditFiles(e.target.files);
        fileInput.value = '';
      };

      dropZone.ondragover = (e) => { e.preventDefault(); dropZone.classList.add('bg-slate-800'); };
      dropZone.ondragleave = () => dropZone.classList.remove('bg-slate-800');
      dropZone.ondrop = (e) => {
        e.preventDefault(); dropZone.classList.remove('bg-slate-800');
        if (e.dataTransfer.files && e.dataTransfer.files.length) addEditFiles(e.dataTransfer.files);
      };

      cancelBtn.onclick = async () => {
        widget.remove();
        try { await loadEditor(editingComicId); } catch (e) {}
      };

      saveBtn.onclick = async () => {
        const form = new FormData();
        form.append('title', titleInput.value.trim());
        form.append('text_content', textInput.value.trim());

        saveBtn.textContent = 'Saving...';
        saveBtn.disabled = true;

        try {
          const res = await fetch(`/api/pages/${pageId}`, {
            method: 'POST',
            body: form
          });
          const updated = await res.json();

          widget.remove();

          if (updated.error) {
            setUploadMessage(editMessage, updated.error);
            showToast(updated.error, 'error');
          } else {
            await loadEditor(editingComicId);
          }
        } catch (e) {
          showToast('Failed to save changes', 'error');
          widget.remove();
        }
      };
    }

    async function closeCreateModal() {
      const stillDraft = !!(editingComicId && editorComic && ['draft', 'changes_requested', 'quarantined'].includes(editorComic.status));
      await closeStructureBuilder({ save: true });
      document.getElementById('create-modal').classList.add('hidden');
      document.getElementById('reader-modal').classList.add('hidden');

      // Return to where the editor was opened from (not "edit", which would re-open itself)
      previousView = viewBeforeEditor && viewBeforeEditor !== 'edit'
        ? viewBeforeEditor
        : 'my-comics';
      restorePreviousView();
      if (stillDraft) {
        showToast('Saved. This story is still a draft. Only you can see it. Submit for Review when you\'re ready.', 'info');
      }
    }

    function openStoryBuilder() {
      if (!editingComicId || !currentPages || currentPages.length === 0) {
        showToast('Add some pages first using + Add Page.', 'error');
        return;
      }

      // Full page (not a small modal) — hide story editor while building structure
      document.getElementById('create-modal').classList.add('hidden');
      document.getElementById('navbar').classList.remove('hidden');

      const existing = document.getElementById('structure-builder-page');
      if (existing) existing.remove();

      const widget = document.createElement('div');
      widget.id = 'structure-builder-page';
      widget.className = 'fixed top-14 sm:top-16 left-0 right-0 bottom-0 z-40 bg-slate-950';
      widget.innerHTML = `
        <div class="structure-builder-inner max-w-6xl mx-auto w-full h-full px-4 sm:px-6 py-4 sm:py-6">
          <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4" style="flex:0 0 auto;">
            <div>
              <h2 class="text-2xl sm:text-3xl font-semibold tracking-tighter">Story Structure</h2>
              <p class="text-slate-400 text-sm">Link choices between pages. Changes save when you switch pages.</p>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              <span id="structure-save-status" class="text-xs text-slate-500">Ready</span>
              <button type="button" id="save-structure" class="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 rounded-2xl text-sm font-medium">Save</button>
              <button type="button" id="close-builder" class="px-4 py-2 border border-slate-700 hover:bg-slate-900 rounded-2xl text-sm">Back to editor</button>
            </div>
          </div>

          <div class="mb-4" style="flex:0 0 auto;">
            <label class="block text-sm font-medium mb-1">Initial / Starting Page</label>
            <div class="flex flex-col sm:flex-row gap-2">
              <select id="initial-page" class="bg-slate-900 border border-slate-700 rounded-2xl px-3 py-2 flex-1 text-sm">
                ${currentPages.map((p, i) => `<option value="${p.id}" ${p.is_start ? 'selected' : ''}>${escapeHtml(pageDisplayName(p, i))}</option>`).join('')}
              </select>
              <button type="button" id="set-initial" class="px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-2xl text-sm">Set as Start</button>
            </div>
          </div>

          <div id="structure-builder-main" class="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            <div class="flex flex-col min-h-0 bg-slate-900 border border-slate-800 rounded-3xl p-3 sm:p-4" style="min-height:0;overflow:hidden;">
              <div class="flex flex-col sm:flex-row sm:items-center gap-2 mb-2" style="flex:0 0 auto;">
                <label class="text-sm font-medium whitespace-nowrap">Edit choices for:</label>
                <select id="focus-page" class="bg-slate-950 border border-slate-700 rounded-xl px-2 py-1.5 text-sm flex-1"></select>
              </div>

              <div id="focus-page-preview" class="mb-3 p-2 bg-slate-800 rounded-xl flex gap-2 items-center text-xs" style="flex:0 0 auto;"></div>

              <div class="text-sm font-medium mb-2" style="flex:0 0 auto;">Choice slots (up to 3)</div>
              <div id="choice-slots" class="space-y-3 pr-1" style="flex:1 1 auto;"></div>
            </div>

            <div class="flex flex-col min-h-0 bg-slate-900 border border-slate-800 rounded-3xl p-3 sm:p-4" style="min-height:0;overflow:hidden;">
              <div class="text-sm font-medium mb-2" style="flex:0 0 auto;">All pages (drag into a slot)</div>
              <div id="pages-palette" class="grid grid-cols-2 sm:grid-cols-3 gap-2 p-2 bg-slate-950 border border-slate-700 rounded-2xl" style="flex:1 1 auto;"></div>
            </div>
          </div>

          <div class="text-[10px] text-slate-500 mt-3" style="flex:0 0 auto;">Drag pages into the 3 choice slots. Switching the focused page auto-saves that page’s choices.</div>
        </div>
      `;

      document.body.appendChild(widget);

      const initialSelect = widget.querySelector('#initial-page');
      const setInitialBtn = widget.querySelector('#set-initial');
      const focusSelect = widget.querySelector('#focus-page');
      const focusPreview = widget.querySelector('#focus-page-preview');
      const slotsContainer = widget.querySelector('#choice-slots');
      const palette = widget.querySelector('#pages-palette');
      const saveBtn = widget.querySelector('#save-structure');
      const closeBtn = widget.querySelector('#close-builder');
      const statusEl = widget.querySelector('#structure-save-status');

      let focusedPageId = Number(currentPages.find(p => p.is_start)?.id || currentPages[0].id);
      let slots = [null, null, null];
      // Live references to label inputs (index 0..2) — more reliable than querySelector after re-renders
      let labelInputs = [null, null, null];
      let saving = false;
      let saveQueued = false;
      let labelSaveTimer = null;
      // pageId -> [label0, label1, label2]
      const labelDrafts = {};

      function setStatus(msg, kind) {
        if (!statusEl) return;
        statusEl.textContent = msg;
        statusEl.className = 'text-xs ' + (
          kind === 'ok' ? 'text-emerald-400' :
          kind === 'err' ? 'text-red-400' :
          kind === 'busy' ? 'text-amber-400' : 'text-slate-500'
        );
      }

      function draftsFor(pageId) {
        const id = String(pageId);
        if (!labelDrafts[id]) labelDrafts[id] = ['', '', ''];
        return labelDrafts[id];
      }

      function readLabel(i) {
        if (labelInputs[i]) return labelInputs[i].value;
        const d = draftsFor(focusedPageId)[i];
        if (d != null && d !== '') return d;
        if (slots[i] && slots[i].text) return slots[i].text;
        return '';
      }

      function writeLabel(i, value) {
        const v = value == null ? '' : String(value);
        draftsFor(focusedPageId)[i] = v;
        if (slots[i]) slots[i].text = v;
        if (labelInputs[i] && labelInputs[i].value !== v) {
          labelInputs[i].value = v;
        }
      }

      function captureAllLabels() {
        for (let i = 0; i < 3; i++) {
          if (labelInputs[i]) {
            writeLabel(i, labelInputs[i].value);
          }
        }
      }

      function getChosenPayload() {
        captureAllLabels();
        const payload = [];
        const labelsOnly = [];
        for (let i = 0; i < 3; i++) {
          const s = slots[i];
          // Prefer live input value; do not trim until send so spaces while typing aren't fought
          const raw = labelInputs[i]
            ? labelInputs[i].value
            : (draftsFor(focusedPageId)[i] || (s && s.text) || '');
          // Trim only ends for storage; keep internal spaces
          const text = String(raw).replace(/^\s+|\s+$/g, '');
          labelsOnly[i] = text;
          if (s) s.text = text;
          draftsFor(focusedPageId)[i] = text;

          if (!s || !s.to_page_id) continue;
          payload.push({
            to_page_id: Number(s.to_page_id),
            choice_image: s.choice_image || null,
            text,
            choice_text: text,
            label: text
          });
        }
        return { choices: payload, labels: labelsOnly };
      }

      async function refreshPagesFromServer() {
        const pagesRes = await fetch(`/api/comics/${editingComicId}/pages`);
        const data = await pagesRes.json();
        currentPages = data.pages || [];
        currentPages.forEach((p) => {
          if (!p.choices || !p.choices.length) return;
          const d = draftsFor(p.id);
          p.choices.slice(0, 3).forEach((ch, i) => {
            const t = (ch.text || ch.choice_text || '').trim();
            if (t) d[i] = t; // server is source of truth after a successful save
          });
        });
      }

      async function saveCurrentStructure(silent = true) {
        if (!focusedPageId) return false;

        if (saving) {
          saveQueued = true;
          return true;
        }

        saving = true;
        setStatus('Saving…', 'busy');
        let ok = true;
        try {
          do {
            saveQueued = false;
            const pageIdToSave = focusedPageId;
            const { choices: chosen, labels: labelsOnly } = getChosenPayload();

            const r = await fetch(`/api/pages/${pageIdToSave}/set-choices`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({ choices: chosen, labels: labelsOnly })
            });
            const body = await r.json().catch(() => ({}));
            if (!r.ok) {
              setStatus(body.error || `Save failed (${r.status})`, 'err');
              if (!silent) showToast(body.error || `Failed to save (${r.status})`, 'error');
              ok = false;
              break;
            }

            // Second pass: update labels by slot order (handles any field-name mismatch)
            const labelPayload = [];
            for (let i = 0; i < 3; i++) {
              if (slots[i] && slots[i].to_page_id) {
                labelPayload.push(labelsOnly[i] || readLabel(i).trim());
              }
            }
            try {
              const r2 = await fetch(`/api/pages/${pageIdToSave}/choice-labels`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ labels: labelPayload })
              });
              await r2.json().catch(() => ({}));
            } catch (e2) {
              console.warn('choice-labels secondary save failed', e2);
            }

            // Prefer server echo of saved labels when present
            const savedChoices = Array.isArray(body.choices) ? body.choices : chosen;
            const page = currentPages.find(pp => Number(pp.id) === Number(pageIdToSave));
            if (page) {
              page.choices = savedChoices.map(c => ({
                to_page_id: c.to_page_id,
                image: c.image || c.choice_image || null,
                text: c.text || '',
                choice_text: c.text || ''
              }));
            }
            const d = draftsFor(pageIdToSave);
            // Update memory only — do NOT overwrite a focused/live input (that wiped spaces mid-type)
            for (let i = 0; i < 3; i++) {
              if (!slots[i]) {
                d[i] = labelsOnly[i] || '';
                continue;
              }
              const match = savedChoices.find(c => Number(c.to_page_id) === Number(slots[i].to_page_id));
              const savedText = match ? (match.text || '') : '';
              const live = labelInputs[i] ? labelInputs[i].value : null;
              const focused = labelInputs[i] && document.activeElement === labelInputs[i];

              if (focused && live != null) {
                d[i] = live;
                slots[i].text = live;
                if (live.trim() !== savedText) saveQueued = true;
              } else if (live != null && live.trim() !== savedText && live !== (labelsOnly[i] || '')) {
                d[i] = live;
                slots[i].text = live;
                saveQueued = true;
              } else {
                d[i] = savedText || labelsOnly[i] || '';
                slots[i].text = d[i];
              }
            }
            ok = true;
          } while (saveQueued);

          if (ok) setStatus('Saved', 'ok');
        } catch (e) {
          console.error('saveCurrentStructure', e);
          setStatus('Save failed', 'err');
          if (!silent) showToast('Failed to save structure', 'error');
          ok = false;
        } finally {
          saving = false;
        }

        if (ok && saveQueued) {
          saveQueued = false;
          return saveCurrentStructure(silent);
        }
        return ok;
      }

      function scheduleLabelSave() {
        clearTimeout(labelSaveTimer);
        setStatus('Unsaved changes…', 'busy');
        // Longer debounce so typing (including spaces) isn't interrupted by save writeback
        labelSaveTimer = setTimeout(() => {
          // Don't autosave while the user is mid-keystroke in a label field
          if (labelInputs.some(el => el && document.activeElement === el)) {
            scheduleLabelSave();
            return;
          }
          saveCurrentStructure(true);
        }, 600);
      }

      function populateFocusSelect() {
        focusSelect.innerHTML = currentPages.map((p, i) =>
          `<option value="${p.id}">${escapeHtml(pageDisplayName(p, i))}</option>`
        ).join('');
        focusSelect.value = focusedPageId;
      }

      function updateFocusPreview() {
        const p = currentPages.find(pp => Number(pp.id) === Number(focusedPageId));
        if (!p) return;
        const name = pageDisplayName(p);
        focusPreview.innerHTML = `
          <img src="${escapeHtml(p.image_path || '')}" class="w-8 h-8 object-cover rounded border border-slate-600 flex-shrink-0" alt="">
          <div class="min-w-0">
            <div class="font-medium text-xs truncate" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
            <div class="text-slate-400 text-[10px] truncate">${escapeHtml((p.text_content || '').substring(0, 40))}</div>
          </div>
        `;
      }

      function renderSlots() {
        // Capture any in-progress typing before wiping the DOM
        captureAllLabels();
        labelInputs = [null, null, null];
        slotsContainer.innerHTML = '';
        const drafts = draftsFor(focusedPageId);

        for (let i = 0; i < 3; i++) {
          const slot = document.createElement('div');
          slot.className = 'border-2 border-dashed border-purple-500 rounded-2xl p-3 min-h-[70px] bg-slate-950';
          slot.dataset.slot = String(i);

          const linked = slots[i];
          if (linked) {
            const linkedPage = currentPages.find(pp => Number(pp.id) === Number(linked.to_page_id));
            // Prefer draft (what user typed), then slot, then empty
            const label = (drafts[i] != null && drafts[i] !== '')
              ? drafts[i]
              : (linked.text || '');

            const head = document.createElement('div');
            head.className = 'flex items-center gap-2 mb-2';
            const destName = linkedPage ? pageDisplayName(linkedPage) : '?';
            head.innerHTML = `
              ${linkedPage && linkedPage.image_path
                ? `<img src="${escapeHtml(linkedPage.image_path)}" class="w-6 h-6 object-cover rounded border border-slate-600 flex-shrink-0">`
                : '<div class="w-6 h-6 bg-slate-700 rounded flex-shrink-0"></div>'}
              <div class="flex-1 text-[10px] min-w-0">
                <div>Choice ${i + 1} → <span class="text-slate-200" title="${escapeHtml(destName)}">${escapeHtml(destName)}</span></div>
                <div class="text-emerald-400 truncate">${linkedPage ? escapeHtml((linkedPage.text_content || '').substring(0, 40)) : ''}</div>
              </div>
            `;
            const clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.className = 'text-red-400 text-xs px-1';
            clearBtn.textContent = '✕';
            clearBtn.onclick = async (e) => {
              e.preventDefault();
              e.stopPropagation();
              captureAllLabels();
              slots[i] = null;
              draftsFor(focusedPageId)[i] = '';
              labelInputs[i] = null;
              renderSlots();
              await saveCurrentStructure(true);
            };
            head.appendChild(clearBtn);
            slot.appendChild(head);

            const lab = document.createElement('label');
            lab.className = 'block text-[10px] text-slate-400 mb-0.5';
            lab.textContent = 'Choice label (shown in reader)';
            slot.appendChild(lab);

            const labelInput = document.createElement('input');
            labelInput.type = 'text';
            labelInput.maxLength = 200;
            labelInput.placeholder = 'e.g. Reach out to pet him';
            labelInput.className = 'w-full bg-slate-900 border border-slate-700 rounded-xl px-2 py-1.5 text-xs outline-none focus:border-purple-500';
            labelInput.value = label; // set via property, not HTML attribute
            labelInput.dataset.choiceLabel = String(i);
            labelInputs[i] = labelInput;
            linked.text = label;
            drafts[i] = label;

            labelInput.addEventListener('input', () => {
              writeLabel(i, labelInput.value);
              scheduleLabelSave();
            });
            labelInput.addEventListener('keydown', (e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                clearTimeout(labelSaveTimer);
                writeLabel(i, labelInput.value.trim());
                saveCurrentStructure(true);
                labelInput.blur();
              }
            });
            labelInput.addEventListener('blur', () => {
              clearTimeout(labelSaveTimer);
              writeLabel(i, labelInput.value.trim());
              saveCurrentStructure(true);
            });

            slot.appendChild(labelInput);
          } else {
            slot.innerHTML = `<div class="text-center text-xs text-slate-400 py-2">Drop page here for Choice ${i + 1}</div>`;
          }

          slot.ondragover = e => { e.preventDefault(); slot.classList.add('bg-purple-900/20'); };
          slot.ondragleave = () => slot.classList.remove('bg-purple-900/20');
          slot.ondrop = async (e) => {
            e.preventDefault();
            slot.classList.remove('bg-purple-900/20');
            const droppedId = parseInt(e.dataTransfer.getData('text/plain'), 10);
            if (droppedId && droppedId != focusedPageId) {
              captureAllLabels();
              const droppedPage = currentPages.find(pp => Number(pp.id) === droppedId);
              const prevText = readLabel(i);
              slots[i] = {
                to_page_id: droppedId,
                choice_image: droppedPage ? droppedPage.image_path : null,
                text: prevText
              };
              writeLabel(i, prevText);
              renderSlots();
              await saveCurrentStructure(true);
            }
          };

          slotsContainer.appendChild(slot);
        }
      }

      function populatePalette() {
        palette.innerHTML = '';
        currentPages.forEach((p, idx) => {
          if (Number(p.id) === Number(focusedPageId)) return;
          const card = document.createElement('div');
          card.className = 'bg-slate-800 border border-slate-700 rounded-xl p-1 text-xs cursor-grab flex gap-1 items-center';
          card.draggable = true;
          card.dataset.pageId = p.id;
          const name = pageDisplayName(p, idx);
          card.title = name;
          card.innerHTML = `
            ${p.image_path ? `<img src="${escapeHtml(p.image_path)}" class="w-6 h-6 object-cover rounded flex-shrink-0">` : '<div class="w-6 h-6 bg-slate-700 rounded flex-shrink-0"></div>'}
            <div class="truncate flex-1 text-[10px]">${escapeHtml(name)}</div>
          `;
          card.ondragstart = (e) => {
            e.dataTransfer.setData('text/plain', p.id);
          };
          palette.appendChild(card);
        });
      }

      function loadChoicesForFocus() {
        const p = currentPages.find(pp => Number(pp.id) === Number(focusedPageId));
        const drafts = draftsFor(focusedPageId);
        slots = [null, null, null];
        labelInputs = [null, null, null];
        if (p && p.choices) {
          p.choices.slice(0, 3).forEach((ch, i) => {
            const fromServer = (ch.text || ch.choice_text || '').trim();
            // Prefer draft if user typed something this session; else server
            const text = (drafts[i] && String(drafts[i]).trim() !== '')
              ? String(drafts[i])
              : fromServer;
            drafts[i] = text;
            slots[i] = {
              to_page_id: ch.to_page_id,
              choice_image: ch.image || null,
              text
            };
          });
        }
        renderSlots();
      }

      populateFocusSelect();
      focusSelect.value = focusedPageId;
      updateFocusPreview();
      loadChoicesForFocus();
      populatePalette();

      // Auto-save previous page's choices+labels, then load the next page's data
      focusSelect.onchange = async () => {
        const nextId = parseInt(focusSelect.value, 10);
        if (nextId === Number(focusedPageId)) return;

        clearTimeout(labelSaveTimer);
        captureAllLabels();
        const ok = await saveCurrentStructure(true);
        if (!ok) {
          focusSelect.value = focusedPageId;
          return;
        }

        focusedPageId = nextId;
        slots = [null, null, null];
        labelInputs = [null, null, null];
        slotsContainer.innerHTML = '';
        updateFocusPreview();
        try {
          await refreshPagesFromServer();
          populateFocusSelect();
          focusSelect.value = focusedPageId;
        } catch (e) {}
        loadChoicesForFocus();
        populatePalette();
        setStatus('Editing page — autosave on', 'ok');
      };

      setInitialBtn.onclick = async () => {
        const startId = initialSelect.value;
        if (!startId) return;
        const r = await fetch(`/api/pages/${startId}/set-start`, { method: 'POST' });
        if (r.ok) {
          await refreshPagesFromServer();
          initialSelect.innerHTML = currentPages.map((p, i) =>
            `<option value="${p.id}" ${Number(p.id) === Number(startId) ? 'selected' : ''}>${escapeHtml(pageDisplayName(p, i))}</option>`
          ).join('');
          setStatus('Start page set', 'ok');
        }
      };

      saveBtn.onclick = async () => {
        clearTimeout(labelSaveTimer);
        captureAllLabels();
        const ok = await saveCurrentStructure(false);
        if (ok) {
          await refreshPagesFromServer();
          const p = currentPages.find(pp => Number(pp.id) === Number(focusedPageId));
          const labels = (p && p.choices) ? p.choices.map(c => c.text || c.choice_text || '') : [];
          setStatus(labels.some(Boolean) ? 'Saved (labels OK)' : 'Saved — labels empty!', labels.some(Boolean) ? 'ok' : 'err');
          if (!labels.some(Boolean)) {
            showToast('Labels did not save. Try typing a label and pressing Enter, then Save again.', 'error');
          }
        }
      };

      const doClose = async () => {
        clearTimeout(labelSaveTimer);
        captureAllLabels();
        await saveCurrentStructure(true);
        window.__saveStoryStructure = null;
        widget.remove();
        document.getElementById('create-modal').classList.remove('hidden');
        await loadEditor(editingComicId);
      };
      closeBtn.onclick = doClose;

      // Allow preview / navbar code to flush structure saves (including labels)
      window.__saveStoryStructure = async () => {
        clearTimeout(labelSaveTimer);
        captureAllLabels();
        return saveCurrentStructure(true);
      };

      // Seed drafts from whatever is already on the server
      refreshPagesFromServer().then(() => {
        loadChoicesForFocus();
        populatePalette();
      }).catch(() => {});
    }

    async function previewComic() {
      const comicId = editingComicId;
      if (!comicId) {
        showToast('Save or open a story first.', 'error');
        return;
      }
      // Flush any open structure-builder labels before reading
      if (typeof window.__saveStoryStructure === 'function') {
        try {
          const saved = await window.__saveStoryStructure();
          if (saved === false) {
            showToast('Could not save choice labels. Check that you are logged in, then try Save again.', 'error');
            return;
          }
        } catch (e) {
          console.error(e);
        }
      }
      // Hide editor so the reader (same z-index layer) is visible; closeReader restores editor
      document.getElementById('create-modal').classList.add('hidden');
      previousView = 'edit';
      await openReader(comicId, { fromEditor: true });
    }

    // === READER ===
    let readerComic = null;
    let readerAllPages = [];
    let hasPurchasedComic = false;
    let choicesMade = 0;
    const FREE_CHOICES = 1;
    let pageHistory = [];
    const STEP_BACK_LABEL = 'Step Back';

    function applyStepBackLabel() {
      const btn = document.getElementById('reader-back-btn');
      if (!btn) return;
      const label = btn.querySelector('.reader-back-label');
      if (label) label.textContent = STEP_BACK_LABEL;
      const accessible = STEP_BACK_LABEL + ' to the previous page';
      btn.setAttribute('aria-label', accessible);
      btn.setAttribute('title', accessible);
    }

    function hideReaderBackButton() {
      const backBtn = document.getElementById('reader-back-btn');
      if (!backBtn) return;
      backBtn.classList.remove('hidden');
      backBtn.classList.add('reader-back-reserved');
      backBtn.setAttribute('tabindex', '-1');
      backBtn.setAttribute('aria-hidden', 'true');
      backBtn.onclick = null;
    }

    function notifyChoiceReveal(page, opts) {
      if (!window.PypChoiceReveal) return;
      try {
        window.PypChoiceReveal.onPageRendered(page, opts || {});
      } catch (e) {
        try { window.PypChoiceReveal.revealNow(); } catch (err) {}
      }
    }

    function revealChoicesNow() {
      if (!window.PypChoiceReveal) return;
      try { window.PypChoiceReveal.revealNow(); } catch (e) {}
    }

    function readerFocusWasLost() {
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) return true;
      const backBtn = document.getElementById('reader-back-btn');
      if (backBtn && active === backBtn && backBtn.classList.contains('reader-back-reserved')) return true;
      return false;
    }

    function focusReaderScrollIfFocusLost() {
      const moveIfLost = () => {
        if (!readerFocusWasLost()) return;
        const scroll = document.getElementById('reader-scroll');
        if (!scroll || typeof scroll.focus !== 'function') return;
        const before = scroll.scrollTop;
        try {
          scroll.focus({ preventScroll: true });
        } catch (e) {
          scroll.focus();
        }
        scroll.scrollTop = before;
      };
      moveIfLost();
      setTimeout(moveIfLost, 0);
    }

    function clearReaderSurface() {
      const stack = document.getElementById('reader-image-stack');
      const placeholder = document.getElementById('reader-image-placeholder');
      const container = document.getElementById('reader-image-container');
      if (stack) stack.replaceChildren();
      if (placeholder) placeholder.style.display = 'flex';
      if (container) {
        container.style.maxWidth = '';
        container.style.marginLeft = '';
        container.style.marginRight = '';
      }
      const text = document.getElementById('reader-text');
      if (text) text.textContent = '';
      const progress = document.getElementById('reader-progress');
      if (progress) progress.textContent = '';
    }

    function readerPageImages(page) {
      if (page && Array.isArray(page.images) && page.images.length) return page.images;
      if (page && page.image_path) return [{ url: page.image_path, width: null, height: null, alt: '' }];
      return [];
    }

    function renderReaderImages(page) {
      const stack = document.getElementById('reader-image-stack');
      const placeholder = document.getElementById('reader-image-placeholder');
      const container = document.getElementById('reader-image-container');
      if (!stack) return;
      stack.replaceChildren();
      const images = readerPageImages(page);
      if (!images.length) {
        if (placeholder) placeholder.style.display = 'flex';
        if (container) {
          container.style.maxWidth = '';
          container.style.marginLeft = '';
          container.style.marginRight = '';
        }
        return;
      }
      if (placeholder) placeholder.style.display = 'none';
      let allKnown = true;
      let maxWidth = 0;
      images.forEach(function (item, index) {
        const img = document.createElement('img');
        img.className = 'reader-strip-img is-loading';
        img.decoding = 'async';
        img.alt = item.alt ? String(item.alt) : '';
        if (index < 2) img.loading = 'eager';
        else img.loading = 'lazy';
        if (index === 0) img.setAttribute('fetchpriority', 'high');
        const width = Number(item.width);
        const height = Number(item.height);
        if (width > 0 && height > 0) {
          img.setAttribute('width', String(width));
          img.setAttribute('height', String(height));
          img.style.aspectRatio = width + ' / ' + height;
          if (width > maxWidth) maxWidth = width;
        } else {
          allKnown = false;
          img.setAttribute('data-size-unknown', '1');
        }
        img.addEventListener('load', function () { img.classList.remove('is-loading'); });
        img.addEventListener('error', function () {
          img.classList.remove('is-loading');
          img.classList.add('is-error');
          if (!(width > 0 && height > 0)) img.style.minHeight = '200px';
        });
        img.src = item.url || item.image_path || '';
        stack.appendChild(img);
      });
      if (container) {
        if (allKnown && maxWidth > 0) {
          container.style.maxWidth = maxWidth + 'px';
          container.style.marginLeft = 'auto';
          container.style.marginRight = 'auto';
        } else {
          container.style.maxWidth = '';
          container.style.marginLeft = '';
          container.style.marginRight = '';
        }
      }
    }

    function showSampleEndedPaywall() {
      const choicesContainer = document.getElementById('reader-choices');
      if (!choicesContainer) return;
      choicesContainer.innerHTML = '';
      const paywall = document.createElement('div');
      paywall.className = 'p-4 bg-slate-800 border border-amber-600 rounded-2xl text-center';
      const price = readerComic && readerComic.price ? readerComic.price : '??';
      paywall.innerHTML = `
          <div class="font-medium mb-1">Sample Ended</div>
          <div class="text-sm text-slate-400 mb-3">The first choice is free. Buy to continue the full story.</div>
          <button class="px-6 py-2 bg-white text-slate-900 rounded-2xl text-sm font-medium">Buy for $${price}</button>
        `;
      const buyBtn = paywall.querySelector('button');
      const comicId = readerComic && readerComic.id;
      if (buyBtn) buyBtn.onclick = () => { if (comicId) purchaseComic(comicId); };
      choicesContainer.appendChild(paywall);
    }

    async function refetchOpenReaderPages(comicId) {
      const modal = document.getElementById('reader-modal');
      const open = modal && !modal.classList.contains('hidden')
        && readerComic && Number(readerComic.id) === Number(comicId);
      if (!open) return false;
      const pagesRes = await fetch(`/api/comics/${comicId}/pages`);
      if (!pagesRes.ok) {
        showSampleEndedPaywall();
        hideReaderBackButton();
        revealChoicesNow();
        return false;
      }
      const data = await pagesRes.json().catch(() => ({}));
      readerAllPages = data.pages || [];
      hasPurchasedComic = true;
      const currentId = currentReaderPage && currentReaderPage.id;
      const fresh = readerAllPages.find((p) => Number(p.id) === Number(currentId));
      if (fresh) {
        renderReaderPage(fresh);
        return true;
      }
      const start = readerAllPages.find((p) => p.is_start) || readerAllPages[0];
      if (start) {
        pageHistory = [];
        renderReaderPage(start);
      }
      return true;
    }

    // === COMIC INFO MODAL (title + description shown first on browse) ===
    let infoModalComicId = null;
    let infoModalChapters = [];

    function escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    /** Prefer upload/file title over generic "Page N" labels in the editor & structure builder */
    function pageDisplayName(page, indexHint) {
      if (!page) return 'Untitled';
      const title = String(page.title || '').trim();
      if (title) return title;
      const text = String(page.text_content || '').trim();
      if (text) return text.length > 48 ? text.slice(0, 48) + '…' : text;
      let idx = indexHint;
      if (idx == null || idx < 0) {
        idx = currentPages.findIndex(p => Number(p.id) === Number(page.id));
      }
      return idx >= 0 ? `Page ${idx + 1}` : 'Untitled page';
    }

    function fileBaseName(filename) {
      return String(filename || 'Page').replace(/\.[^/.]+$/, '').trim() || 'Page';
    }

    function formatStars(avg, count) {
      if (avg == null || count === 0) return 'No ratings yet';
      return `★ ${avg} (${count} rating${count === 1 ? '' : 's'})`;
    }

    function renderStarButtons(container, myRating, onPick) {
      if (!container) return;
      container.innerHTML = '';
      for (let i = 1; i <= 5; i++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'text-2xl leading-none px-0.5 transition ' +
          (myRating && i <= myRating ? 'text-amber-400' : 'text-slate-600 hover:text-amber-300');
        btn.textContent = '★';
        btn.setAttribute('aria-label', i + ' stars');
        btn.onclick = (e) => {
          e.stopPropagation();
          onPick(i);
        };
        container.appendChild(btn);
      }
    }

    async function loadInfoFeedback(comicId) {
      const targetSel = document.getElementById('info-feedback-target');
      const chapterId = targetSel ? parseInt(targetSel.value, 10) || 0 : 0;
      const hint = document.getElementById('info-rating-hint');
      const starBox = document.getElementById('info-star-buttons');
      const list = document.getElementById('info-comments-list');
      const badge = document.getElementById('info-rating-badge');

      try {
        const res = await fetch(`/api/comics/${comicId}/feedback?chapter_id=${chapterId}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load feedback');

        const storyAvg = data.story && data.story.avg_rating;
        const storyCount = (data.story && data.story.rating_count) || 0;
        if (badge) badge.textContent = formatStars(storyAvg, storyCount);

        const activeAvg = chapterId > 0 && data.chapter
          ? data.chapter.avg_rating
          : storyAvg;
        const activeCount = chapterId > 0 && data.chapter
          ? data.chapter.rating_count
          : storyCount;

        if (hint) {
          if (!currentUser) {
            hint.textContent = 'Log in to rate and comment.';
          } else {
            const scope = chapterId > 0 ? 'this chapter' : 'this story';
            hint.textContent = data.my_rating
              ? `You rated ${scope} ${data.my_rating}/5 · Average ${activeAvg != null ? activeAvg : '—'} (${activeCount})`
              : `Tap a star to rate ${scope}. Average ${activeAvg != null ? activeAvg : '—'} (${activeCount})`;
          }
        }

        renderStarButtons(starBox, data.my_rating, async (stars) => {
          if (!currentUser) {
            closeComicInfo();
            showAuthModal('login');
            return;
          }
          const r = await fetch(`/api/comics/${comicId}/rate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ stars, chapter_id: chapterId }),
          });
          const d = await r.json();
          if (!r.ok) {
            alert(d.error || 'Could not save rating');
            return;
          }
          await loadInfoFeedback(comicId);
        });

        if (list) {
          list.innerHTML = '';
          const comments = data.comments || [];
          if (!comments.length) {
            list.innerHTML = '<div class="text-xs text-slate-500 py-2">No comments yet. Be the first!</div>';
          } else {
            comments.forEach(c => {
              const row = document.createElement('div');
              row.className = 'border border-slate-800 rounded-xl px-3 py-2 bg-slate-950/50';
              const when = c.created_at ? new Date(c.created_at).toLocaleDateString() : '';
              const chLabel = c.chapter_id
                ? (infoModalChapters.find(ch => Number(ch.id) === Number(c.chapter_id))?.title || ('Chapter ' + c.chapter_id))
                : 'Story';
              const canDelete = currentUser && (
                Number(currentUser.id) === Number(c.user_id) ||
                currentUser.role === 'admin' ||
                currentUser.role === 'editor'
              );
              row.innerHTML = `
                <div class="flex justify-between gap-2 text-[11px] text-slate-500 mb-1">
                  <span><span class="text-slate-300 font-medium">${escapeHtml(c.username)}</span> · ${escapeHtml(chLabel)} · ${escapeHtml(when)}</span>
                  ${canDelete ? `<button type="button" class="text-red-400 hover:text-red-300" data-del-comment="${c.id}">Delete</button>` : ''}
                </div>
                <div class="text-slate-200 whitespace-pre-wrap break-words">${escapeHtml(c.body)}</div>
              `;
              const del = row.querySelector('[data-del-comment]');
              if (del) {
                del.onclick = async () => {
                  if (!confirm('Delete this comment?')) return;
                  const dr = await fetch(`/api/comments/${c.id}`, { method: 'DELETE', credentials: 'same-origin' });
                  if (!dr.ok) {
                    const dd = await dr.json().catch(() => ({}));
                    alert(dd.error || 'Delete failed');
                    return;
                  }
                  await loadInfoFeedback(comicId);
                };
              }
              list.appendChild(row);
            });
          }
        }
      } catch (e) {
        console.error(e);
        if (list) list.innerHTML = '<div class="text-xs text-red-400">Could not load comments.</div>';
      }
    }

    function wireInfoFeedbackControls(comicId) {
      const targetSel = document.getElementById('info-feedback-target');
      if (targetSel) {
        targetSel.onchange = () => loadInfoFeedback(comicId);
      }
      const submitBtn = document.getElementById('info-comment-submit');
      const bodyEl = document.getElementById('info-comment-body');
      if (submitBtn) {
        submitBtn.onclick = async () => {
          if (!currentUser) {
            closeComicInfo();
            showAuthModal('login');
            return;
          }
          const body = (bodyEl && bodyEl.value || '').trim();
          if (body.length < 2) {
            alert('Write a short comment first.');
            return;
          }
          const chapterId = targetSel ? parseInt(targetSel.value, 10) || 0 : 0;
          submitBtn.disabled = true;
          try {
            const r = await fetch(`/api/comics/${comicId}/comments`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({ body, chapter_id: chapterId }),
            });
            const d = await r.json();
            if (!r.ok) {
              alert(d.error || 'Could not post comment');
              return;
            }
            if (bodyEl) bodyEl.value = '';
            await loadInfoFeedback(comicId);
          } finally {
            submitBtn.disabled = false;
          }
        };
      }
    }

    async function showComicInfo(comicId) {
      comicId = Number(comicId);
      infoModalComicId = comicId;
      const res = await fetch(`/api/comics/${comicId}`);
      const comic = await res.json();

      // Populate basic info
      document.getElementById('info-title').textContent = comic.title || 'Untitled';
      document.getElementById('info-author').innerHTML = `by <span class="text-slate-400">${comic.author || 'Unknown'}</span>`;

      const isOwner = currentUser && comic.author === currentUser.username;

      // Genre, pages, price badges
      const genreEl = document.getElementById('info-genre');
      genreEl.textContent = comic.genre || 'Other';

      const pagesEl = document.getElementById('info-pages');
      const pageCount = comic.pageCount || comic.page_count || 0;
      pagesEl.textContent = `${pageCount} page${pageCount === 1 ? '' : 's'}`;

      const offlineEl = document.getElementById('info-offline');
      if (offlineEl) {
        if (storyOffersOfflineCopy(comic)) offlineEl.classList.remove('hidden');
        else offlineEl.classList.add('hidden');
      }

      const priceEl = document.getElementById('info-price');
      const price = comic.price || (comic.price_cents ? (comic.price_cents / 100).toFixed(2) : null);
      if (price && !isOwner) {
        priceEl.textContent = `$${price}`;
      } else if (isOwner) {
        priceEl.textContent = 'Yours';
      } else {
        priceEl.textContent = 'Free';
      }

      const viewsEl = document.getElementById('info-views');
      if (viewsEl) viewsEl.textContent = formatViews(comic.view_count);
      recordStoryView(comicId).then((counted) => {
        if (counted == null || infoModalComicId !== comicId) return;
        const el = document.getElementById('info-views');
        if (el) el.textContent = formatViews(counted);
      });
      const ratingBadge = document.getElementById('info-rating-badge');
      if (ratingBadge) {
        ratingBadge.textContent = formatStars(comic.avg_rating, comic.rating_count || 0);
      }

      // Description - enforce short (≤ 240 words)
      let desc = (comic.description || 'No description has been provided for this story.').trim();
      const words = desc.split(/\s+/).filter(Boolean);
      if (words.length > 240) {
        desc = words.slice(0, 240).join(' ') + '…';
      }
      const descEl = document.getElementById('info-description');
      if (window.PypMarkdown && typeof window.PypMarkdown.render === 'function') {
        descEl.innerHTML = window.PypMarkdown.render(desc);
      } else {
        descEl.textContent = desc;
      }

      // Share link (published stories only) — opens Story Details via /?comic=ID
      const shareBox = document.getElementById('info-share-box');
      const shareInput = document.getElementById('info-share-url');
      const shareStatus = document.getElementById('info-share-copy-status');
      if (shareStatus) shareStatus.classList.add('hidden');
      if (shareBox && shareInput) {
        if (comic.status === 'published') {
          shareInput.value = `${window.location.origin}/?comic=${comicId}`;
          shareBox.classList.remove('hidden');
        } else {
          shareInput.value = '';
          shareBox.classList.add('hidden');
        }
      }

      // Determine ownership for button states
      let hasPurchased = false;
      if (currentUser) {
        try {
          const purchRes = await fetch(`/api/comics/${comicId}/purchased`);
          const purchData = await purchRes.json();
          hasPurchased = !!purchData.purchased;
        } catch (e) {}
      }

      if (currentUser && comic.author === currentUser.username) {
        hasPurchased = true;
      }
      // Reviewer who claimed for review bypasses paywall (consistent with openReader + server)
      if (currentUser && comic.reviewed_by && Number(currentUser.id) === Number(comic.reviewed_by)) {
        hasPurchased = true;
      }

      const sampleBtn = document.getElementById('info-read-sample-btn');
      const purchaseBtn = document.getElementById('info-purchase-btn');
      const saveBtn = document.getElementById('info-library-save-btn');
      const adminUnpublishBtn = document.getElementById('info-admin-unpublish-btn');
      const adminRemoveBtn = document.getElementById('info-admin-remove-btn');
      const tip = document.getElementById('info-sample-tip');
      const creditBalEl = document.getElementById('info-credit-balance');
      if (adminUnpublishBtn) {
        if (currentUser && currentUser.role === 'admin' && comic.status === 'published') {
          adminUnpublishBtn.classList.remove('hidden');
          adminUnpublishBtn.onclick = async () => {
            if (!confirm('ADMIN: Unpublish this story? It leaves Browse and becomes a Draft. Creator must re-submit for review to republish. Buyers keep access.')) return;
            try {
              const r = await fetch(`/api/comics/${comicId}/unpublish`, { method: 'POST' });
              const data = await r.json().catch(() => ({}));
              if (!r.ok) {
                alert(data.error || 'Unpublish failed');
                return;
              }
              alert('Story unpublished (Draft).');
              await showComicInfo(comicId);
              if (typeof loadComics === 'function') loadComics();
            } catch (e) {
              alert('Unpublish failed');
            }
          };
        } else {
          adminUnpublishBtn.classList.add('hidden');
          adminUnpublishBtn.onclick = null;
        }
      }
      if (adminRemoveBtn) {
        if (currentUser && currentUser.role === 'admin') {
          adminRemoveBtn.classList.remove('hidden');
          adminRemoveBtn.onclick = async () => {
            if (!confirm('ADMIN: Remove from Browse (quarantine)? Buyers who purchased or unlocked keep access. Creator must fix and re-submit to go live again.')) return;
            const notes = prompt('Optional note for the creator / review queue:', 'Removed from Browse by admin.') || '';
            try {
              const r = await fetch(`/api/comics/${comicId}/admin-remove`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ notes }),
              });
              const data = await r.json().catch(() => ({}));
              if (!r.ok) {
                alert(data.error || 'Remove failed');
                return;
              }
              alert('Story removed from Browse (quarantined). Purchasers retain access.');
              closeComicInfo();
              if (typeof loadComics === 'function') loadComics();
            } catch (e) {
              alert('Remove failed');
            }
          };
        } else {
          adminRemoveBtn.classList.add('hidden');
          adminRemoveBtn.onclick = null;
        }
      }
      if (creditBalEl) {
        if (currentUser) {
          creditBalEl.classList.remove('hidden');
          creditBalEl.innerHTML = `Your credits: $${((currentUser.credit_balance_cents || 0) / 100).toFixed(2)} · <button type="button" class="underline text-blue-400" onclick="closeComicInfo(); showCreditsModal()">Add credits</button>`;
        } else {
          creditBalEl.classList.add('hidden');
        }
      }

      // Save free stories to My Library (paid already appear under Purchased)
      if (saveBtn) {
        const isFree = !price || parseFloat(price) === 0;
        if (currentUser && isFree && !isOwner) {
          saveBtn.classList.remove('hidden');
          let saved = false;
          try {
            const st = await fetch(`/api/me/library/status/${comicId}`);
            if (st.ok) {
              const s = await st.json();
              saved = !!s.saved;
            }
          } catch (e) {}
          const paintSave = () => {
            saveBtn.textContent = saved ? '✓ Saved — tap to remove' : '☆ Save free story to My Library';
            saveBtn.className = saved
              ? 'w-full py-2.5 rounded-2xl border border-slate-600 bg-slate-800/80 hover:bg-slate-800 text-sm font-medium transition-colors'
              : 'w-full py-2.5 rounded-2xl border border-blue-600 bg-blue-950/50 hover:bg-blue-900/40 text-blue-100 text-sm font-medium transition-colors';
          };
          paintSave();
          saveBtn.onclick = async () => {
            saveBtn.disabled = true;
            try {
              if (saved) {
                const r = await fetch(`/api/me/library/save/${comicId}`, { method: 'DELETE' });
                if (!r.ok) {
                  const d = await r.json().catch(() => ({}));
                  alert(d.error || 'Could not update library');
                  return;
                }
                saved = false;
              } else {
                const r = await fetch(`/api/me/library/save/${comicId}`, { method: 'POST' });
                if (!r.ok) {
                  const d = await r.json().catch(() => ({}));
                  alert(d.error || 'Could not save to library');
                  return;
                }
                saved = true;
              }
              paintSave();
            } finally {
              saveBtn.disabled = false;
            }
          };
        } else {
          saveBtn.classList.add('hidden');
          saveBtn.onclick = null;
        }
      }

      // Chapters list + feedback target dropdown
      const chWrap = document.getElementById('info-chapters-wrap');
      const chList = document.getElementById('info-chapters-list');
      const feedbackTarget = document.getElementById('info-feedback-target');
      infoModalChapters = [];
      if (feedbackTarget) {
        feedbackTarget.innerHTML = '<option value="0">Whole story</option>';
      }
      try {
        const chRes = await fetch(`/api/comics/${comicId}/chapters`);
        const chapters = await chRes.json();
        infoModalChapters = Array.isArray(chapters) ? chapters : [];
        if (feedbackTarget && infoModalChapters.length) {
          infoModalChapters.forEach(ch => {
            const opt = document.createElement('option');
            opt.value = String(ch.id);
            opt.textContent = ch.title || ('Chapter ' + ch.id);
            feedbackTarget.appendChild(opt);
          });
        }
        if (chapters.length && chWrap && chList) {
          chWrap.classList.remove('hidden');
          chList.innerHTML = chapters.map(ch => {
            const priceLabel = ch.price_cents ? `$${(ch.price_cents / 100).toFixed(2)}` : 'Free';
            const status = ch.unlocked ? 'Unlocked' : priceLabel;
            const btn = (!ch.unlocked && ch.price_cents)
              ? `<button type="button" class="text-xs px-2 py-1 bg-emerald-700 hover:bg-emerald-600 rounded-lg" data-unlock-ch="${ch.id}">Unlock</button>`
              : `<span class="text-xs text-slate-500">${status}</span>`;
            return `<div class="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-sm">
              <span>${escapeHtml(ch.title)}</span>
              ${btn}
            </div>`;
          }).join('');
          chList.querySelectorAll('[data-unlock-ch]').forEach(btn => {
            btn.onclick = async () => {
              if (!currentUser) { closeComicInfo(); showAuthModal('login'); return; }
              const id = btn.getAttribute('data-unlock-ch');
              const r = await fetch(`/api/chapters/${id}/unlock`, { method: 'POST' });
              const d = await r.json();
              if (!r.ok) {
                if ((d.error || '').includes('Insufficient')) {
                  if (confirm('Not enough credits. Buy credits now?')) {
                    closeComicInfo();
                    showCreditsModal();
                  }
                } else {
                  alert(d.error || 'Unlock failed');
                }
                return;
              }
              await updateAuthUI();
              await showComicInfo(comicId);
            };
          });
        } else if (chWrap) {
          chWrap.classList.add('hidden');
          if (chList) chList.innerHTML = '';
        }
      } catch (e) {
        if (chWrap) chWrap.classList.add('hidden');
      }

      wireInfoFeedbackControls(comicId);
      await loadInfoFeedback(comicId);

      if (isOwner) {
        // Creator - full access, no ads
        sampleBtn.style.display = 'none';
        if (tip) tip.style.display = 'none';
        purchaseBtn.textContent = 'Read Full Story';
        purchaseBtn.onclick = () => {
          closeComicInfo();
          openReader(comicId);
        };
      } else if (!price) {
        sampleBtn.style.display = 'none';
        if (tip) tip.style.display = 'none';
        purchaseBtn.textContent = 'Start reading';
        purchaseBtn.onclick = () => {
          closeComicInfo();
          openReader(comicId);
        };
      } else if (hasPurchased) {
        sampleBtn.style.display = 'none';
        if (tip) tip.style.display = 'none';
        purchaseBtn.textContent = 'Read Full Story';
        purchaseBtn.onclick = () => {
          closeComicInfo();
          openReader(comicId);
        };
      } else {
        // Paid, not yet purchased
        sampleBtn.style.display = '';
        sampleBtn.textContent = 'Read Sample (first choice free)';
        sampleBtn.onclick = () => {
          closeComicInfo();
          openReader(comicId);
        };
        if (tip) tip.style.display = '';
        purchaseBtn.textContent = `Unlock full story $${price}`;
        purchaseBtn.onclick = async () => {
          if (!currentUser) {
            closeComicInfo();
            showAuthModal();
            return;
          }
          closeComicInfo();
          await purchaseComic(comicId);
        };
      }

      const modal = document.getElementById('comic-info-modal');
      modal.classList.remove('hidden');
      modal.classList.add('is-open');
      const scrollEl = document.getElementById('comic-info-scroll');
      if (scrollEl) scrollEl.scrollTop = 0;
    }

    function closeComicInfo() {
      const modal = document.getElementById('comic-info-modal');
      modal.classList.add('hidden');
      modal.classList.remove('is-open');
    }

    async function openReader(comicId, options = {}) {
      comicId = Number(comicId);
      readerFromEditor = !!options.fromEditor;

      if (options.fromEditor) {
        // Preview from editor: return to editor on close, don't clobber viewBeforeEditor
        previousView = 'edit';
        document.getElementById('create-modal').classList.add('hidden');
      } else {
        // Normal browse/read: remember current main view (never store "edit" as home for Done)
        rememberCurrentView();
        if (previousView === 'edit') {
          previousView = viewBeforeEditor || 'my-comics';
        }
        document.getElementById('create-modal').classList.add('hidden');
      }

      // Full-page reader view below navbar (navbar always visible)
      hideMainViews();
      document.getElementById('navbar').classList.remove('hidden');

      const res = await fetch(`/api/comics/${comicId}`);
      if (!res.ok) {
        readerComic = { id: comicId, title: 'Story', price: null, author: '' };
        readerAllPages = [];
        hasPurchasedComic = false;
        document.getElementById('reader-comic-title').textContent = 'Story';
        document.getElementById('reader-author').textContent = '';
        document.getElementById('reader-modal').classList.remove('hidden');
        if (window.PypChoiceReveal) window.PypChoiceReveal.onReaderOpened();
        pageHistory = [];
        hideReaderBackButton();
        clearReaderSurface();
        showSampleEndedPaywall();
        revealChoicesNow();
        return;
      }
      readerComic = await res.json();
      if (!options.fromEditor) recordStoryView(comicId);

      // fetch pages (full story, or the server sample when the story is paid)
      const pagesRes = await fetch(`/api/comics/${comicId}/pages`);
      if (!pagesRes.ok) {
        readerAllPages = [];
        hasPurchasedComic = false;
        const lockedOwner = currentUser && readerComic.author === currentUser.username;
        const lockedPrice = readerComic.price && !lockedOwner ? readerComic.price : null;
        document.getElementById('reader-comic-title').textContent = (readerComic.title || 'Story') + (lockedPrice ? ` ($${lockedPrice})` : '');
        document.getElementById('reader-author').textContent = readerComic.author ? ('by ' + readerComic.author) : '';
        document.getElementById('reader-modal').classList.remove('hidden');
        if (window.PypChoiceReveal) window.PypChoiceReveal.onReaderOpened();
        pageHistory = [];
        hideReaderBackButton();
        clearReaderSurface();
        showSampleEndedPaywall();
        revealChoicesNow();
        return;
      }
      const data = await pagesRes.json();
      readerAllPages = data.pages || [];

      // Check if purchased (only if logged in)
      hasPurchasedComic = false;
      choicesMade = 0;
      pageHistory = [];
      if (currentUser) {
        try {
          // Previously Read — mark open in reader
          if (!options.fromEditor) {
            fetch(`/api/me/library/read/${comicId}`, { method: 'POST' }).catch(() => {});
          }
          const purchRes = await fetch(`/api/comics/${comicId}/purchased`);
          const purchData = await purchRes.json();
          hasPurchasedComic = purchData.purchased;

          // Fetch persistent sample choice count for non-purchased paid comics
          if (!hasPurchasedComic && readerComic && readerComic.price) {
            const progRes = await fetch(`/api/comics/${comicId}/sample-progress`);
            const prog = await progRes.json();
            choicesMade = prog.choicesUsed || 0;
          }
        } catch (e) {}
      }

      // Creators do not pay to read their own comics (client-side fallback)
      if (currentUser && readerComic.author === currentUser.username) {
        hasPurchasedComic = true;
      }
      // Reviewer who claimed the story for review also gets full access (bypass paywall)
      if (currentUser && readerComic.reviewed_by && Number(currentUser.id) === Number(readerComic.reviewed_by)) {
        hasPurchasedComic = true;
      }
      if (currentUser && (currentUser.role === 'admin' || currentUser.role === 'editor')) {
        hasPurchasedComic = true;
      }

      const isOwner = currentUser && readerComic.author === currentUser.username;
      const displayPrice = readerComic.price && !isOwner ? readerComic.price : null;
      const titleEl = document.getElementById('reader-comic-title');
      titleEl.textContent = readerComic.title + (displayPrice ? ` ($${displayPrice})` : '');
      titleEl.setAttribute('title', titleEl.textContent);
      const authorEl = document.getElementById('reader-author');
      authorEl.innerHTML = `by <span class="text-slate-400">${readerComic.author}</span>`;
      authorEl.setAttribute('title', authorEl.textContent);

      document.getElementById('reader-modal').classList.remove('hidden');
      if (window.PypChoiceReveal) window.PypChoiceReveal.onReaderOpened();
      applyStepBackLabel();

      // Find start
      let start = readerAllPages.find(p => p.is_start);
      if (!start) start = readerAllPages[0];
      
      if (start) {
        currentReaderPage = start;
        renderReaderPage(start);
      } else {
        document.getElementById('reader-text').innerHTML = '<em>This comic has no pages yet.</em>';
        document.getElementById('reader-choices').innerHTML = '';
        const scrollContainer = document.getElementById('reader-scroll');
        if (scrollContainer) scrollContainer.scrollTop = 0;
        hideReaderBackButton();
        revealChoicesNow();
      }
    }

    // Path depth, not the panel's upload order. Opening panel is 1; back and restart follow history.
    function readerPathLabel(visitedCount) {
      var n = Number(visitedCount);
      if (!(n >= 1)) n = 1;
      return 'Step ' + Math.floor(n);
    }

    function renderReaderPage(page) {
      if (!page || page.error || page.id == null) {
        clearReaderSurface();
        showSampleEndedPaywall();
        hideReaderBackButton();
        revealChoicesNow();
        return;
      }
      currentReaderPage = page;

      const isFirstPage = !!page.is_start;

      // Exactly one ad unit per reader page (between text and choices)
      updateReaderAd();

      // Reset scroll to top on every page change (choices, back, restart, etc.)
      const scrollContainer = document.getElementById('reader-scroll');
      if (scrollContainer) {
        scrollContainer.scrollTop = 0;
      }
      
      renderReaderImages(page);

      document.getElementById('reader-text').textContent = page.text_content || '';

      document.getElementById('reader-progress').textContent = readerPathLabel(pageHistory.length + 1);

      // Step Back stays in the header and is shown only from Step 2 onward.
      applyStepBackLabel();
      const backBtn = document.getElementById('reader-back-btn');
      if (backBtn) {
        if (pageHistory.length > 0) {
          backBtn.classList.remove('hidden');
          backBtn.classList.remove('reader-back-reserved');
          backBtn.removeAttribute('tabindex');
          backBtn.removeAttribute('aria-hidden');
          backBtn.onclick = () => {
            if (pageHistory.length > 0) {
              const prev = pageHistory.pop();
              renderReaderPage(prev);
              focusReaderScrollIfFocusLost();
            }
          };
        } else {
          hideReaderBackButton();
        }
      }

      // Choices. The paywall runs before "The End" so a page with its later
      // choices removed still shows Sample Ended on a paid story.
      const choicesContainer = document.getElementById('reader-choices');
      choicesContainer.innerHTML = '';

      const isSampleLimited = !hasPurchasedComic && choicesMade >= FREE_CHOICES && readerComic && readerComic.price && !isFirstPage;
      if (isSampleLimited || page.locked) {
        showSampleEndedPaywall();
        notifyChoiceReveal(page, { comicId: readerComic && readerComic.id });
        return;
      }

      if (!page.choices || !page.choices.length) {
        const end = document.createElement('div');
        end.className = 'text-center py-2 text-emerald-400 text-sm';
        end.textContent = '— The End —';
        choicesContainer.appendChild(end);
        appendEndingCard(choicesContainer);
        notifyChoiceReveal(page, { comicId: readerComic && readerComic.id });
        return;
      }

      page.choices.forEach(choice => {
        const btn = document.createElement('button');
        // Compact choice row — never expand destination page art to full reader width
        btn.className = 'choice-btn w-full max-h-16 flex items-center gap-3 px-2 sm:px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-2xl text-sm text-left overflow-hidden flex-shrink-0';
        
        const target = readerAllPages.find(p => p.id === choice.to_page_id);
        const imgSrc = choice.image || (target && target.image_path ? target.image_path : null);
        // Only show text the creator actually entered — never invent "Continue" / "Choice"
        const label = (choice.text || choice.choice_text || '').trim();
        const safeLabel = label
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');

        if (imgSrc && label) {
          btn.innerHTML = `
            <img src="${imgSrc}" class="h-12 w-16 sm:h-14 sm:w-20 object-cover rounded-xl border border-slate-600 flex-shrink-0" alt="" style="width:5rem;height:3.5rem;object-fit:cover;">
            <span class="flex-1 text-sm leading-snug pr-1 line-clamp-2">${safeLabel}</span>
          `;
        } else if (imgSrc) {
          // Thumbnail only — fixed size, not full-bleed
          btn.classList.add('justify-start');
          btn.innerHTML = `
            <img src="${imgSrc}" class="h-12 w-20 sm:h-14 sm:w-24 object-cover rounded-xl border border-slate-600 flex-shrink-0" alt="" style="width:6rem;height:3.5rem;object-fit:cover;">
          `;
        } else if (label) {
          btn.classList.add('px-5', 'py-3');
          btn.textContent = label;
        } else {
          // No image and no label — still clickable, no placeholder caption
          btn.classList.add('px-5', 'py-3', 'justify-center', 'text-slate-500');
          btn.innerHTML = '<span class="text-lg leading-none">→</span>';
          btn.setAttribute('aria-label', 'Continue');
        }
        
        btn.onclick = async () => {
          pageHistory.push(currentReaderPage);

          // For logged-in users on paid comics, record sample choice server-side
          // (sample is now just the first page's choices) so the limit persists across refreshes
          if (currentUser && !hasPurchasedComic && readerComic && readerComic.price) {
            try {
              const incRes = await fetch(`/api/comics/${readerComic.id}/sample-choice`, { method: 'POST' });
              const incData = await incRes.json();
              if (typeof incData.choicesUsed === 'number') {
                choicesMade = incData.choicesUsed;
              } else {
                choicesMade++;
              }
            } catch (e) {
              choicesMade++;
            }
          } else {
            choicesMade++;
          }

          if (choice.locked || choice.to_page_id == null || choice.to_page_id === '') {
            showSampleEndedPaywall();
            revealChoicesNow();
            focusReaderScrollIfFocusLost();
            return;
          }

          const target = readerAllPages.find(p => p.id === choice.to_page_id);
          if (target) {
            renderReaderPage(target);
            focusReaderScrollIfFocusLost();
            return;
          }
          try {
            const r = await fetch(`/api/pages/${choice.to_page_id}`);
            if (!r.ok) {
              showSampleEndedPaywall();
              revealChoicesNow();
              focusReaderScrollIfFocusLost();
              return;
            }
            const fresh = await r.json();
            if (!fresh || fresh.error || fresh.id == null) {
              showSampleEndedPaywall();
              revealChoicesNow();
              focusReaderScrollIfFocusLost();
              return;
            }
            const existingIdx = readerAllPages.findIndex(p => p.id === fresh.id);
            if (existingIdx >= 0) readerAllPages[existingIdx] = fresh;
            else readerAllPages.push(fresh);
            renderReaderPage(fresh);
            focusReaderScrollIfFocusLost();
          } catch (e) {
            showSampleEndedPaywall();
            revealChoicesNow();
            focusReaderScrollIfFocusLost();
          }
        };
        choicesContainer.appendChild(btn);
      });
      notifyChoiceReveal(page, { comicId: readerComic && readerComic.id });
    }

    async function purchaseComic(comicId) {
      try {
        // Prefer credits for full story when balance is enough
        const bal = currentUser?.credit_balance_cents || 0;
        const metaRes = await fetch(`/api/comics/${comicId}`);
        const comic = await metaRes.json();
        const priceCents = comic.price_cents || (comic.price ? Math.round(parseFloat(comic.price) * 100) : 0);

        if (priceCents > 0 && bal >= priceCents) {
          const useCredits = confirm(`Unlock full story for $${(priceCents / 100).toFixed(2)} using credits?\n\nYour balance: $${(bal / 100).toFixed(2)}\n\nOK = credits · Cancel = pay with card`);
          if (useCredits) {
            const r = await fetch(`/api/comics/${comicId}/purchase-credits`, { method: 'POST' });
            const d = await r.json();
            if (!r.ok) {
              if ((d.error || '').includes('Insufficient')) {
                if (confirm('Not enough credits. Buy credits?')) showCreditsModal();
              } else {
                alert(d.error || 'Purchase failed');
              }
              return;
            }
            alert('Story unlocked with credits!');
            await updateAuthUI();
            hasPurchasedComic = true;
            const stayed = await refetchOpenReaderPages(comicId);
            if (!stayed) await openReader(comicId);
            return;
          }
        } else if (priceCents > 0 && bal < priceCents) {
          const buyCredits = confirm(`Full story is $${(priceCents / 100).toFixed(2)}. Your credits: $${(bal / 100).toFixed(2)}.\n\nBuy credits first? (Cancel = pay with card if available)`);
          if (buyCredits) {
            showCreditsModal();
            return;
          }
        }

        const res = await fetch(`/api/comics/${comicId}/purchase`, { method: 'POST' });
        const data = await res.json();
        if (data.url) {
          window.location.href = data.url;
        } else if (data.success) {
          hasPurchasedComic = true;
          const stayed = await refetchOpenReaderPages(comicId);
          if (!stayed) await openReader(comicId);
        } else if (data.error) {
          alert(data.error);
        }
      } catch (e) {
        alert('Could not start purchase.');
      }
    }

    async function showCreditsModal() {
      if (typeof window.ensurePrivatePanels === 'function') window.ensurePrivatePanels();
      if (!currentUser) {
        showAuthModal();
        return;
      }
      const modal = document.getElementById('credits-modal');
      modal.classList.remove('hidden');
      try {
        const [balRes, pkgRes] = await Promise.all([
          fetch('/api/credits/balance'),
          fetch('/api/credits/packages'),
        ]);
        const bal = await balRes.json();
        const pkgs = await pkgRes.json();
        document.getElementById('credits-balance-display').textContent = bal.balance_dollars || '0.00';
        const bonusNote = document.getElementById('credits-bonus-note');
        if (bonusNote) bonusNote.textContent = pkgs.rule_text || '';
        const box = document.getElementById('credits-packages');
        box.innerHTML = (pkgs.packages || []).map(p => `
          <button type="button" class="w-full text-left px-4 py-3 bg-slate-950 border border-slate-700 hover:border-blue-600 rounded-2xl text-sm flex justify-between items-center gap-2" data-pkg="${p.cents}">
            <span>${p.label_detail || p.label}</span>
            <span class="text-blue-400 font-medium">Buy</span>
          </button>
        `).join('');
        box.querySelectorAll('[data-pkg]').forEach(btn => {
          btn.onclick = async () => {
            const cents = parseInt(btn.getAttribute('data-pkg'), 10);
            btn.disabled = true;
            try {
              const r = await fetch('/api/credits/topup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ package_cents: cents }),
              });
              const d = await r.json();
              if (d.url) {
                window.location.href = d.url;
              } else {
                alert(d.error || 'Could not start top-up');
                btn.disabled = false;
              }
            } catch (e) {
              alert('Could not start top-up');
              btn.disabled = false;
            }
          };
        });
      } catch (e) {
        alert('Could not load credits');
      }
    }

    function closeCreditsModal() {
      if (typeof window.ensurePrivatePanels === 'function') window.ensurePrivatePanels();
      const modal = document.getElementById('credits-modal');
      if (modal) modal.classList.add('hidden');
    }

    function appendEndingCard(container) {
      const card = document.createElement('div');
      card.className = 'mt-3 mx-auto w-full max-w-sm p-3 border border-slate-700 rounded-2xl bg-slate-950 flex flex-col gap-2';
      const primary = 'w-full py-2.5 rounded-2xl bg-white text-slate-900 text-sm font-medium';
      const secondary = 'w-full py-2.5 rounded-2xl border border-slate-600 hover:bg-slate-800 text-sm';

      function addButton(label, className, onClick) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.textContent = label;
        button.addEventListener('click', onClick);
        card.appendChild(button);
      }

      if (!readerFromEditor && readerComic && readerComic.next_comic && readerComic.next_comic.id) {
        const next = readerComic.next_comic;
        addButton('Next chapter', primary, async () => {
          closeReader();
          let openDirectly = false;
          try {
            const res = await fetch('/api/comics/' + next.id);
            const data = await res.json();
            const free = !data.price && !(Number(data.price_cents) > 0);
            openDirectly = !!(free || data.library_access || data.purchased);
          } catch (err) {
            openDirectly = false;
          }
          if (openDirectly) openReader(next.id);
          else showComicInfo(next.id);
        });
      }
      addButton('Read again', readerFromEditor ? primary : secondary, () => restartStory());
      if (!readerFromEditor) {
        addButton('Rate this story', secondary, async () => {
          const comicId = readerComic && readerComic.id;
          closeReader();
          if (!comicId) return;
          await showComicInfo(comicId);
          const stars = document.getElementById('info-star-buttons');
          const scroll = document.getElementById('comic-info-scroll');
          if (!stars || !scroll) return;
          scroll.scrollTop += stars.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
        });
        addButton('Find another story', secondary, () => {
          closeReader();
          showBrowse();
        });
      }
      container.appendChild(card);
    }

    function restartStory() {
      if (!readerComic) return;
      // Do not reset choicesMade here — the sample count is persistent per user/comic
      // (fetched on openReader and updated via /sample-choice). Restart just restarts the story view.
      pageHistory = [];
      let start = readerAllPages.find(p => p.is_start);
      if (!start) start = readerAllPages[0];
      if (start) renderReaderPage(start);
    }

    function closeReader() {
      document.getElementById('reader-modal').classList.add('hidden');
      pageHistory = [];
      hideReaderBackButton();
      if (window.PypChoiceReveal) {
        try { window.PypChoiceReveal.onReaderClosed(); } catch (e) {}
      }
      restorePreviousView();
    }

    // Init
    async function init() {
      applyStepBackLabel();
      if (typeof window.ensurePrivatePanels === 'function') window.ensurePrivatePanels();
      wireCheckInbox();
      initTailwind();
      await loadPublicConfig();
      
      const urlParams = new URLSearchParams(window.location.search);
      
      // Handle email verification token. Reset links also use ?token= and must keep it.
      const verifyToken = urlParams.get('token');
      const isResetLink = window.location.pathname.includes('/reset-password');
      if (verifyToken && !isResetLink) {
        try {
          const res = await fetch('/api/verify-email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: verifyToken })
          });
          const data = await res.json();
          window.history.replaceState({}, document.title, window.location.pathname);
          if (data.success) {
            await updateAuthUI();
            showVerifiedBanner();
          } else {
            showVerifyFailedBanner(data.error || 'Verification failed. The link may have expired.');
          }
        } catch (e) {
          window.history.replaceState({}, document.title, window.location.pathname);
          showVerifyFailedBanner('Verification failed. Please try again or request a new link.');
        }
      }

      // Handle password reset token from URL (separate from verify)
      if (urlParams.get('token') && window.location.pathname.includes('/reset-password')) {
        document.getElementById('auth-modal').classList.remove('hidden');
        document.getElementById('login-form').classList.add('hidden');
        document.getElementById('register-form').classList.add('hidden');
        document.getElementById('forgot-password-form').classList.add('hidden');
        document.getElementById('reset-password-form').classList.remove('hidden');
      }

      try {
        await updateAuthUI();
      } catch (e) { console.error('updateAuthUI failed', e); }
      document.getElementById('navbar').classList.remove('hidden');
      try {
        await loadGenres();
      } catch (e) { console.error('loadGenres failed', e); }

      // Credit top-up success (works without webhook via session_id)
      if (urlParams.get('credits') === 'success') {
        const sessionId = urlParams.get('session_id');
        if (sessionId && currentUser) {
          try {
            const r = await fetch('/api/credits/topup-complete', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ session_id: sessionId }),
            });
            const d = await r.json();
            if (r.ok) {
              alert(`Credits added! Balance: $${((d.balance || 0) / 100).toFixed(2)}`);
              await updateAuthUI();
            } else {
              alert(d.error || 'Could not confirm credit top-up. If you were charged, contact support.');
            }
          } catch (e) {
            alert('Could not confirm credit top-up.');
          }
        }
        window.history.replaceState({}, document.title, window.location.pathname);
      } else if (urlParams.get('credits') === 'cancel') {
        window.history.replaceState({}, document.title, window.location.pathname);
      }

      // Handle successful full-story purchase redirect. Checkout puts session_id
      // on the URL; access is granted only after Stripe confirms that session.
      const purchasedComic = urlParams.get('purchased');
      if (purchasedComic && currentUser) {
        const sessionId = urlParams.get('session_id');
        const clearPurchaseParams = () => {
          window.history.replaceState({}, document.title, window.location.pathname);
        };
        if (!sessionId) {
          clearPurchaseParams();
          alert('Could not confirm this purchase. If you were charged, contact support.');
        } else {
          fetch(`/api/comics/${purchasedComic}/purchase-complete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: sessionId })
          }).then(async (r) => {
            const d = await r.json().catch(() => ({}));
            clearPurchaseParams();
            if (!r.ok) {
              alert(d.error || 'Could not confirm this purchase. If you were charged, contact support.');
              return;
            }
            hasPurchasedComic = true;
            alert('Thank you! You can now read the full story.');
            refetchOpenReaderPages(purchasedComic);
          }).catch(() => {
            clearPurchaseParams();
            alert('Could not confirm this purchase. If you were charged, contact support.');
          });
        }
      }

      // Event delegation for browse comic cards (safer than per-card closures)
      const browseGrid = document.getElementById('comics-grid');
      if (browseGrid) {
        browseGrid.addEventListener('click', (e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          const card = e.target.closest('.comic-card');
          if (card && card.dataset.comicId) {
            e.preventDefault();
            showComicInfo(parseInt(card.dataset.comicId, 10));
          }
        });
      }

      // Event delegation for My Stories cards (prevents inline onclick / closure mixups)
      const myGrid = document.getElementById('my-comics-grid');
      if (myGrid) {
        myGrid.addEventListener('click', (e) => {
          const card = e.target.closest('.comic-card');
          if (!card || !card.dataset.comicId) return;
          const id = parseInt(card.dataset.comicId, 10);
          const actionBtn = e.target.closest('button[data-action]');
          if (actionBtn) {
            e.stopImmediatePropagation();
            if (actionBtn.dataset.action === 'edit') {
              editComic(id);
            } else if (actionBtn.dataset.action === 'read') {
              openReader(id);
            } else if (actionBtn.dataset.action === 'submit') {
              submitStoryForReview(id).finally(() => showMyComics());
            } else if (actionBtn.dataset.action === 'publish') {
              publishStoryNow(id).finally(() => showMyComics());
            } else if (actionBtn.dataset.action === 'unpublish') {
              unpublishStoryNow(id).finally(() => showMyComics());
            }
          } else {
            // click on card body -> edit
            editComic(id);
          }
        });
      }

      // Keyboard shortcuts
      document.addEventListener('keydown', (e) => {
        if (e.key === '/' && (document.activeElement.tagName === 'BODY' || document.activeElement.id === 'reader-scroll')) {
          e.preventDefault();
          showBrowse();
          const search = document.getElementById('search-input');
          if (search) {
            search.focus();
            search.select();
          }
        }
        if (e.key.toLowerCase() === '?' && document.getElementById('reader-modal').classList.contains('hidden') === false) {
          // quick restart in reader
          restartStory();
        }
      });

      // Stripe Connect return / refresh from onboarding
      const stripeConnect = urlParams.get('stripe_connect');
      if (stripeConnect === 'return' || stripeConnect === 'refresh') {
        window.history.replaceState({}, document.title, window.location.pathname);
        await updateAuthUI();
        if (stripeConnect === 'return') {
          alert(currentUser && currentUser.stripe_account_id
            ? 'Stripe account linked. You can receive creator payouts once onboarding is complete in Stripe.'
            : 'Returned from Stripe. If Connect is still incomplete, open Account and try Connect Stripe again.');
          if (currentUser) showAccount();
        } else if (currentUser) {
          alert('Stripe onboarding was interrupted. You can continue from Account → Connect Stripe.');
          showAccount();
        }
      }

      // Creator share links: /search/username → Browse filtered to their published works
      const pathParts = (window.location.pathname || '/').split('/').filter(Boolean);
      let deepCreator = null;
      if (pathParts[0] === 'search' && pathParts[1]) {
        try {
          deepCreator = decodeURIComponent(pathParts[1]);
        } catch (e) {
          deepCreator = pathParts[1];
        }
      }
      if (!deepCreator && urlParams.get('author')) {
        deepCreator = urlParams.get('author');
      }

      const clearAuthorBtn = document.getElementById('browse-author-clear');
      if (clearAuthorBtn) {
        clearAuthorBtn.addEventListener('click', () => clearAuthorFilter());
      }
      async function copyFromInput(inputId, statusId) {
        const input = document.getElementById(inputId);
        const status = document.getElementById(statusId);
        if (!input || !input.value) return;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(input.value);
          } else {
            input.select();
            document.execCommand('copy');
          }
          if (status) {
            status.classList.remove('hidden');
            setTimeout(() => status.classList.add('hidden'), 2000);
          }
        } catch (e) {
          input.select();
          alert('Copy failed — select the link and copy manually.');
        }
      }

      const copyShareBtn = document.getElementById('creator-share-copy');
      if (copyShareBtn) {
        copyShareBtn.addEventListener('click', () => copyFromInput('creator-share-url', 'creator-share-copy-status'));
      }
      const infoShareCopy = document.getElementById('info-share-copy');
      if (infoShareCopy) {
        infoShareCopy.addEventListener('click', () => copyFromInput('info-share-url', 'info-share-copy-status'));
      }

      // Deep link: /?comic=123 → open Story Details. /my-stories?comic= opens My Stories.
      const onMyStories = pathParts.length === 1 && pathParts[0] === 'my-stories';
      const deepComicRaw = (!onMyStories && urlParams.get('comic'))
        || (pathParts[0] === 'story' && pathParts[1] ? pathParts[1] : null);
      const deepComicId = deepComicRaw ? parseInt(deepComicRaw, 10) : NaN;

      // Show landing page by default (unless deep link or Stripe return)
      if (deepCreator) {
        showCreatorPublished(deepCreator);
      } else if (!stripeConnect) {
        showHome();
      } else if (!currentUser) {
        showHome();
      }

      if (onMyStories) {
        const linkedId = myStoriesComicId('/my-stories?comic=' + (urlParams.get('comic') || ''));
        if (!currentUser) {
          showAuthModal('login');
        } else {
          try {
            await openMyStoriesFromLink(linkedId);
          } catch (e) {
            console.error('My Stories link failed', e);
          }
        }
      } else if (Number.isFinite(deepComicId) && deepComicId > 0) {
        try {
          if (urlParams.get('start') === '1') {
            await openReader(deepComicId);
          } else {
            await showComicInfo(deepComicId);
          }
        } catch (e) {
          console.error('Deep link comic failed', e);
        }
      }
      guardSearchAgainstAutofill();
    }

    function showContactModal() {
      window.location.assign('/contact.html');
    }

    function closeContactModal() {
      const modal = document.getElementById('contact-modal');
      if (modal) modal.classList.add('hidden');
    }

    async function submitContactForm() {
      const name = (document.getElementById('contact-name')?.value || '').trim();
      const email = (document.getElementById('contact-email')?.value || '').trim();
      const message = (document.getElementById('contact-message')?.value || '').trim();
      const err = document.getElementById('contact-error');
      const ok = document.getElementById('contact-success');
      const btn = document.getElementById('contact-submit');
      if (err) { err.classList.add('hidden'); err.textContent = ''; }
      if (ok) { ok.classList.add('hidden'); ok.textContent = ''; }

      if (!name || name.length < 2) {
        if (err) { err.textContent = 'Please enter your name'; err.classList.remove('hidden'); }
        return;
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        if (err) { err.textContent = 'Please enter a valid email'; err.classList.remove('hidden'); }
        return;
      }
      if (message.length < 10) {
        if (err) { err.textContent = 'Please write a short message (at least 10 characters)'; err.classList.remove('hidden'); }
        return;
      }

      if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
      try {
        const r = await fetch('/api/contact', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ name, email, message }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) {
          if (err) {
            err.textContent = d.error || 'Could not send message';
            err.classList.remove('hidden');
          }
          return;
        }
        if (ok) {
          ok.textContent = d.message || 'Thanks! Your message was sent.';
          ok.classList.remove('hidden');
        }
        const form = document.getElementById('contact-form');
        if (form) form.reset();
        const count = document.getElementById('contact-msg-count');
        if (count) count.textContent = '0';
        // Brief success flash, then close
        setTimeout(() => closeContactModal(), 1200);
      } catch (e) {
        if (err) {
          err.textContent = 'Network error. Please try again.';
          err.classList.remove('hidden');
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Send message'; }
      }
    }

    function bindStaticControls() {
      var brand = document.getElementById('nav-brand');
      if (brand) brand.addEventListener('click', function () { showHome(); });
      var browse = document.getElementById('nav-browse');
      if (browse) browse.addEventListener('click', function () { showBrowse(); });
      var login = document.getElementById('nav-login');
      if (login) login.addEventListener('click', function () { showAuthModal('login'); });
      var signup = document.getElementById('nav-signup');
      if (signup) signup.addEventListener('click', function () { showAuthModal('register'); });
      var searchForm = document.getElementById('catalog-search-form');
      if (searchForm) searchForm.addEventListener('submit', function (event) { event.preventDefault(); });
      var searchInput = document.getElementById('search-input');
      if (searchInput) {
        searchInput.addEventListener('focus', function () { searchInput.removeAttribute('readonly'); });
        searchInput.addEventListener('input', debounceSearch);
      }
      var genre = document.getElementById('genre-filter');
      if (genre) genre.addEventListener('change', function () { loadComics(); });
      var sort = document.getElementById('sort-filter');
      if (sort) sort.addEventListener('change', function () { loadComics(); });
      var create = document.getElementById('new-story-btn');
      if (create) create.addEventListener('click', function () { showCreateComic(); });
      var readerPanel = document.getElementById('reader-modal-panel');
      if (readerPanel) readerPanel.addEventListener('click', function (event) { event.stopImmediatePropagation(); });
      var readerClose = document.getElementById('reader-close');
      if (readerClose) readerClose.addEventListener('click', function () { closeReader(); });
      var readerRestart = document.getElementById('reader-restart');
      if (readerRestart) readerRestart.addEventListener('click', function () { restartStory(); });
      var infoModal = document.getElementById('comic-info-modal');
      if (infoModal) {
        infoModal.addEventListener('click', function (event) {
          if (event.target.id === 'comic-info-modal') closeComicInfo();
        });
      }
      var infoPanel = document.getElementById('comic-info-panel');
      if (infoPanel) infoPanel.addEventListener('click', function (event) { event.stopImmediatePropagation(); });
      var infoClose = document.getElementById('comic-info-close');
      if (infoClose) infoClose.addEventListener('click', function () { closeComicInfo(); });
    }

    // Expose handlers used by inline onclick attributes
    window.previewComic = previewComic;
    window.showContactModal = showContactModal;
    window.closeContactModal = closeContactModal;
    window.submitContactForm = submitContactForm;
    window.closeCreateModal = closeCreateModal;
    window.openStoryBuilder = openStoryBuilder;
    window.showCreateComic = showCreateComic;
    window.editComic = editComic;
    window.showAuthModal = showAuthModal;
    window.closeAuthModal = closeAuthModal;
    window.switchAuthTab = switchAuthTab;
    window.login = login;
    window.register = register;
    window.logout = logout;
    window.showForgotPassword = showForgotPassword;
    window.startStripeConnect = startStripeConnect;
    window.resendFromLogin = resendFromLogin;
    window.resendVerification = resendVerification;
    window.showHome = showHome;
    window.showBrowse = showBrowse;
    window.showMyComics = showMyComics;
    window.showPurchased = showPurchased;
    window.showCreditsModal = showCreditsModal;
    window.closeCreditsModal = closeCreditsModal;
    window.showAccountModal = showAccountModal;
    window.showAdminReviews = showAdminReviews;

    // Boot
    bindStaticControls();
    window.onload = init;
  
