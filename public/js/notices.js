/**
 * Render an in-site notice as plain text nodes.
 */
(function (root) {
  var STORY_LINK = /^\/story\/([1-9]\d*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
  var MY_STORIES_LINK = /^\/my-stories\?comic=([1-9]\d*)$/;

  function isHttpsLink(value) {
    if (typeof value !== 'string' || !value.startsWith('https://') || /\s/.test(value)) return false;
    try {
      var url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && url.href.startsWith('https://');
    } catch (err) {
      return false;
    }
  }

  function isSystemPath(value) {
    if (typeof value !== 'string') return false;
    if (!value.startsWith('/') || value.startsWith('//')) return false;
    if (/[\s\\]/.test(value)) return false;
    if (value.indexOf('..') !== -1) return false;
    if (/%2e|%2f/i.test(value)) return false;
    if (value.indexOf('@') !== -1 || value.indexOf(':') !== -1 || value.indexOf('#') !== -1) return false;
    var story = value.match(STORY_LINK);
    if (story) return story[2].length <= 80;
    return MY_STORIES_LINK.test(value);
  }

  function systemLinkLabel(value) {
    if (MY_STORIES_LINK.test(value)) return 'Open in My Stories';
    if (STORY_LINK.test(value)) return 'View story';
    return '';
  }

  function renderNotice(notice, handlers) {
    var item = notice || {};
    var unread = !!item.unread;
    var article = document.createElement('article');
    article.className = 'border rounded-2xl p-3 ' + (unread ? 'border-blue-500' : 'border-slate-800');

    var title = document.createElement('h4');
    title.className = 'font-medium text-sm';
    title.textContent = item.title == null ? '' : String(item.title);
    article.appendChild(title);

    var body = document.createElement('p');
    body.className = 'text-sm text-slate-300 mt-1 whitespace-pre-wrap';
    body.textContent = item.body == null ? '' : String(item.body);
    article.appendChild(body);

    var systemHref = isSystemPath(item.link_url) ? item.link_url : '';
    var httpsHref = !systemHref && isHttpsLink(item.link_url) ? item.link_url : '';

    if (httpsHref) {
      var external = document.createElement('a');
      external.className = 'block text-xs text-blue-400 underline mt-1 break-all';
      external.textContent = httpsHref;
      external.href = httpsHref;
      external.rel = 'noopener noreferrer';
      external.target = '_blank';
      article.appendChild(external);
    } else if (systemHref) {
      var link = document.createElement('a');
      link.className = 'block text-xs text-blue-400 underline mt-1 break-all';
      link.textContent = systemLinkLabel(systemHref);
      link.href = systemHref;
      link.addEventListener('click', function (event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
        followSystemLink();
      });
      article.appendChild(link);
      article.addEventListener('click', function (event) {
        var target = event && event.target;
        if (target && typeof target.closest === 'function') {
          if (target.closest('button') || target.closest('a')) return;
        }
        followSystemLink();
      });
    }

    function followSystemLink() {
      var open = function () {
        if (handlers && typeof handlers.onOpen === 'function') handlers.onOpen(systemHref);
        else if (typeof window !== 'undefined' && window.location) window.location.assign(systemHref);
      };
      var pending = null;
      if (unread && handlers && typeof handlers.onRead === 'function') pending = handlers.onRead();
      if (pending && typeof pending.then === 'function') {
        pending.then(open, open);
        return;
      }
      open();
    }

    var when = document.createElement('p');
    when.className = 'text-xs text-slate-500 mt-1';
    when.textContent = item.created_at == null ? '' : String(item.created_at);
    article.appendChild(when);

    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'mt-2 text-xs px-3 py-1.5 border border-slate-700 rounded-xl';
    button.textContent = unread ? 'Mark read' : 'Dismiss';
    button.addEventListener('click', function (event) {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (!handlers) return;
      if (unread && typeof handlers.onRead === 'function') handlers.onRead();
      else if (typeof handlers.onDismiss === 'function') handlers.onDismiss();
    });
    article.appendChild(button);
    return article;
  }

  var api = {
    isHttpsLink: isHttpsLink,
    isSystemPath: isSystemPath,
    renderNotice: renderNotice,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PypNotices = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
