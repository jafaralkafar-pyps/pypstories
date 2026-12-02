/**
 * Tiny markdown for story descriptions.
 * Escapes HTML first, then allows bold, italic, paragraphs, and single line breaks.
 */
(function (root) {
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function applyInline(escaped) {
    return escaped
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');
  }

  function stripMarkdown(text) {
    var source = String(text == null ? '' : text).replace(/\r\n/g, '\n');
    return source
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2')
      .replace(/(^|[^_])_([^_\n]+)_/g, '$1$2');
  }

  function render(text) {
    var source = String(text == null ? '' : text).replace(/\r\n/g, '\n');
    var html = applyInline(escapeHtml(source));
    return html.split(/\n{2,}/).map(function (part) {
      return part.replace(/\n/g, '<br>');
    }).join('<br><br>');
  }

  var api = { escapeHtml: escapeHtml, render: render, stripMarkdown: stripMarkdown };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PypMarkdown = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
