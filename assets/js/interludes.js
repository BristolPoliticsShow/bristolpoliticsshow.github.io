/* Portable marker reader and web-player controls. No audio analysis runs here. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.BPSInterludes = api; api.mount(root, document); }
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  function canonicalUrl(value) {
    try {
      var url = new URL(value);
      if (!/^https?:$/.test(url.protocol)) return null;
      url.protocol = 'https:';
      url.hash = '';
      return url.href;
    } catch (e) { return null; }
  }
  function number(value) { return typeof value === 'number' && Number.isFinite(value); }
  function format(seconds) {
    seconds = Math.max(0, Math.floor(seconds));
    var h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), s = seconds % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  }
  function validate(data, url) {
    if (!canonicalUrl(url) || !data || data.schemaVersion !== 1 || !data.source ||
        canonicalUrl(data.source.url) !== canonicalUrl(url) ||
        !number(data.source.duration) || data.source.duration <= 0 ||
        !/^[a-f0-9]{64}$/.test(data.source.sha256) ||
        !Array.isArray(data.interludes) || data.interludes.length > 10) return null;
    var previousEnd = -1;
    for (var entry of data.interludes) {
      if (!entry || !number(entry.start) || !number(entry.end) || entry.start < 0 ||
          entry.start >= entry.end || entry.end > data.source.duration || entry.start < previousEnd ||
          !Array.isArray(entry.music) || entry.music.length > 100) return null;
      previousEnd = entry.end;
      var musicEnd = entry.start;
      for (var part of entry.music) {
        if (!part || !number(part.start) || !number(part.end) || part.start < musicEnd ||
            part.start >= part.end || part.end > entry.end) return null;
        musicEnd = part.end;
      }
    }
    return data;
  }
  function durationMatches(record, duration) {
    return number(duration) && Math.abs(record.source.duration - duration) <= 2;
  }

  function mount(win, doc) {
    var audio = doc.getElementById('bps-audio');
    var host = doc.getElementById('bps-interludes');
    var toggle = doc.getElementById('bps-interlude-toggle');
    if (!audio || !host || !toggle) return;
    var indexPromise = null, records = new Map();
    var currentUrl = null, currentRecord = null, returnPoint = null, pending = null;
    var sourceRevision = 0, panelOpen = false;

    function resize() { win.dispatchEvent(new Event('bps-playerresize')); }
    function setExpanded(open) {
      panelOpen = Boolean(open && currentRecord);
      toggle.setAttribute('aria-expanded', String(panelOpen));
      host.hidden = !panelOpen;
      resize();
    }
    toggle.addEventListener('click', function () { setExpanded(!panelOpen); });
    host.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        event.preventDefault(); setExpanded(false); toggle.focus();
      }
    });
    function button(label, handler, action) {
      var el = doc.createElement('button');
      el.type = 'button'; el.className = 'bps-interlude-button'; el.textContent = label;
      if (action) el.dataset.interludeAction = action;
      el.addEventListener('click', handler);
      return el;
    }
    function fetchJson(url) {
      var controller = new AbortController();
      var timeout = setTimeout(function () { controller.abort(); }, 10000);
      return win.fetch(url, { signal: controller.signal, cache: 'no-cache' })
        .then(function (r) { if (!r.ok) throw new Error('Markers unavailable'); return r.json(); })
        .finally(function () { clearTimeout(timeout); });
    }
    function loadRecord(url) {
      url = canonicalUrl(url);
      if (!url) return Promise.resolve(null);
      if (records.has(url)) return records.get(url);
      if (!indexPromise) {
        indexPromise = fetchJson('/interludes/index.json').catch(function () {
          indexPromise = null; return null;
        });
      }
      var request = indexPromise.then(function (index) {
        var entry = index && index.schemaVersion === 1 && index.recordings && index.recordings[url];
        if (!entry || !/^[a-f0-9]{24}\.json$/.test(entry.file) || !Number.isInteger(entry.count) || entry.count < 0) return null;
        return fetchJson('/interludes/' + entry.file).then(function (data) { return validate(data, url); });
      }).catch(function () { return null; }).then(function (data) {
        if (!data) records.delete(url);  // transient fetch failures may be retried
        return data;
      });
      records.set(url, request);
      return request;
    }
    function actualUrl() { return canonicalUrl(audio.getAttribute('src')); }

    function applyPending() {
      if (!pending || actualUrl() !== pending.url || audio.readyState < 1) return;
      if (!durationMatches(pending.record, audio.duration)) {
        pending = null; render(); return;
      }
      audio.currentTime = pending.time;
      pending = null;
      audio.dispatchEvent(new Event('timeupdate'));
      render();
    }
    function jump(record, title, time, returning) {
      var url = canonicalUrl(record.source.url);
      var same = actualUrl() === url;
      if (same && audio.readyState >= 1 && !durationMatches(record, audio.duration)) return;
      if (!returning && same && !returnPoint && audio.readyState >= 1) {
        returnPoint = { url: url, time: audio.currentTime };
      }
      if (returning) returnPoint = null;
      pending = { url: url, time: time, record: record };
      if (!same) win.bpsPlay(record.source.url, title);
      applyPending();
      render();
    }
    function render() {
      var focusedAction = host.contains(doc.activeElement) && doc.activeElement.dataset.interludeAction;
      var oldDetails = host.querySelector('details');
      var musicOpen = oldDetails && oldDetails.open;
      host.replaceChildren();
      toggle.hidden = !currentRecord;
      setExpanded(panelOpen);
      if (!currentRecord) return;
      var loaded = audio.readyState >= 1;
      if (loaded && !durationMatches(currentRecord, audio.duration)) {
        var mismatch = doc.createElement('p'); mismatch.className = 'bps-interlude-note';
        mismatch.textContent = 'Interlude markers are unavailable for this version of the recording.';
        host.appendChild(mismatch); resize(); return;
      }
      var record = currentRecord;
      if (!record.interludes.length) {
        var empty = doc.createElement('p'); empty.className = 'bps-interlude-note';
        empty.textContent = 'No interlude detected in this recording.';
        host.appendChild(empty); resize(); return;
      }
      var title = doc.getElementById('bps-title').textContent;
      var row = doc.createElement('div'); row.className = 'bps-interlude-actions';
      record.interludes.forEach(function (entry, i) {
        var label = 'Interlude' + (record.interludes.length > 1 ? ' ' + (i + 1) : '') + ' · ' + format(entry.start);
        var go = button(label, function () { jump(record, title, entry.start); }, 'interlude-' + i);
        go.disabled = !loaded;
        row.appendChild(go);
      });
      if (returnPoint && returnPoint.url === currentUrl) {
        var back = button('Return to ' + format(returnPoint.time), function () { jump(record, title, returnPoint.time, true); }, 'return');
        back.classList.add('bps-interlude-return'); row.appendChild(back);
      }
      host.appendChild(row);
      var music = record.interludes.flatMap(function (entry) { return entry.music; });
      if (music.length) {
        var details = doc.createElement('details'); details.className = 'bps-interlude-music'; details.open = Boolean(musicOpen);
        var summary = doc.createElement('summary'); summary.textContent = 'Music passages (' + music.length + ')';
        details.appendChild(summary);
        var parts = doc.createElement('div'); parts.className = 'bps-interlude-actions';
        music.forEach(function (part, i) {
          var go = button('Music ' + (i + 1) + ' · ' + format(part.start), function () { jump(record, title, part.start); }, 'music-' + i);
          go.disabled = !loaded; parts.appendChild(go);
        });
        details.appendChild(parts); details.addEventListener('toggle', resize); host.appendChild(details);
      }
      var note = doc.createElement('p'); note.className = 'bps-interlude-note';
      note.textContent = record.interludes.every(function (s) { return s.reviewed === true; })
        ? 'Interlude markers checked by a listener.'
        : 'Automatically detected. Passages may include speech; the start and end may need adjustment.';
      host.appendChild(note);
      if (focusedAction) {
        var replacement = Array.from(host.querySelectorAll('button')).find(function (el) {
          return el.dataset.interludeAction === focusedAction;
        });
        (replacement || toggle).focus();
      }
      resize();
    }
    function sourceChanged() {
      var url = actualUrl();
      if (url === currentUrl) return;
      currentUrl = url; currentRecord = null; returnPoint = null; panelOpen = false;
      if (pending && pending.url !== url) pending = null;
      var revision = ++sourceRevision;
      render();
      if (!url) return;
      loadRecord(url).then(function (record) {
        if (revision !== sourceRevision || actualUrl() !== url) return;
        currentRecord = record; render(); applyPending();
      });
    }
    win.addEventListener('bps-sourcechange', sourceChanged);
    audio.addEventListener('loadstart', sourceChanged);
    audio.addEventListener('loadedmetadata', function () { sourceChanged(); render(); applyPending(); });
    audio.addEventListener('durationchange', render);
    if (win.ResizeObserver) new win.ResizeObserver(resize).observe(host);

    // Called by archive entries; remains absent for unanalysed shows or outages.
    win.bpsInterludeLink = function (url, title, parent) {
      loadRecord(url).then(function (record) {
        if (!record) return;
        if (!record.interludes.length) {
          var empty = doc.createElement('span'); empty.className = 'bps-interlude-empty';
          empty.textContent = 'No interlude detected'; parent.appendChild(empty); return;
        }
        var entry = record.interludes[0];
        var go = button('Interlude · ' + format(entry.start), function () { jump(record, title, entry.start); });
        go.setAttribute('aria-label', 'Jump to interlude at ' + format(entry.start) + ' in ' + title);
        parent.appendChild(go);
      });
    };
    sourceChanged();
  }
  return { canonicalUrl: canonicalUrl, validate: validate, durationMatches: durationMatches, format: format, mount: mount };
});
