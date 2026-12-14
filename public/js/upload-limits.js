/**
 * Shared image-upload rules. The server config wins when it is present.
 */
(function (root) {
  var FALLBACK = {
    formats: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
    max_mb: 25,
    max_files: 25,
    max_batch_mb: 100,
    max_page_images: 40,
  };
  var EXT_TYPES = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
  };

  function normalize(uploads) {
    var source = uploads || {};
    var formats = Array.isArray(source.formats) && source.formats.length
      ? source.formats.map(function (item) { return String(item); })
      : FALLBACK.formats.slice();
    return {
      formats: formats,
      max_mb: Number(source.max_mb) || FALLBACK.max_mb,
      max_files: Number(source.max_files) || FALLBACK.max_files,
      max_batch_mb: Number(source.max_batch_mb) || FALLBACK.max_batch_mb,
      max_page_images: Number(source.max_page_images) || FALLBACK.max_page_images,
    };
  }

  function acceptValue(limits) {
    return normalize(limits).formats.join(',');
  }

  function eachHint(limits) {
    var rules = normalize(limits);
    return 'JPEG, PNG, WebP or GIF · up to ' + rules.max_mb + ' MB each';
  }

  function batchHint(limits) {
    var rules = normalize(limits);
    return 'JPEG, PNG, WebP or GIF · up to ' + rules.max_files + ' images, ' + rules.max_batch_mb + ' MB total per batch';
  }

  function fileProblem(file, limits) {
    var rules = normalize(limits);
    var name = file && file.name ? String(file.name) : 'That file';
    var match = name.toLowerCase().match(/\.([a-z0-9]+)$/);
    var fromExt = match ? EXT_TYPES[match[1]] : '';
    var type = String(file && file.type || '').toLowerCase();
    if (type === 'image/jpg') type = 'image/jpeg';
    if (!fromExt || rules.formats.indexOf(fromExt) === -1 || (type && type !== fromExt)) {
      return name + ' is not a JPEG, PNG, WebP, or GIF image.';
    }
    if (Number(file.size) > rules.max_mb * 1024 * 1024) {
      return name + ' is over ' + rules.max_mb + ' MB.';
    }
    return '';
  }

  function selectFiles(existing, incoming, limits, options) {
    var rules = normalize(limits);
    var mode = options && options.mode === 'one' ? 'one' : 'each';
    var accepted = [];
    var messages = [];
    var count = (existing || []).length;
    var bytes = 0;
    (existing || []).forEach(function (file) { bytes += Number(file.size) || 0; });
    var maxBatch = rules.max_batch_mb * 1024 * 1024;
    var pageLimit = rules.max_page_images;
    var stoppedForCount = false;
    if (mode === 'one' && count + (incoming || []).length > pageLimit) {
      return {
        accepted: [],
        messages: ['A page can have at most ' + pageLimit + ' images. Remove some or start a new page.'],
      };
    }
    (incoming || []).forEach(function (file) {
      if (stoppedForCount) return;
      var problem = fileProblem(file, rules);
      if (problem) {
        messages.push(problem);
        return;
      }
      if (mode === 'one') {
        accepted.push(file);
        count += 1;
        return;
      }
      if (count + 1 > rules.max_files) {
        messages.push('Up to ' + rules.max_files + ' images per batch.');
        stoppedForCount = true;
        return;
      }
      if (bytes + (Number(file.size) || 0) > maxBatch) {
        messages.push((file.name || 'That file') + ' would put this batch over ' + rules.max_batch_mb + ' MB.');
        return;
      }
      accepted.push(file);
      count += 1;
      bytes += Number(file.size) || 0;
    });
    return { accepted: accepted, messages: messages };
  }

  var api = {
    FALLBACK: FALLBACK,
    normalize: normalize,
    acceptValue: acceptValue,
    eachHint: eachHint,
    batchHint: batchHint,
    fileProblem: fileProblem,
    selectFiles: selectFiles,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PypUploads = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
