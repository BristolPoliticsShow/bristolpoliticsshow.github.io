// Shows what's on the live stream on the Radio page. The title comes from the
// Cloudflare Worker (cloudflare-worker/download-proxy.js). The tidying rules
// match OnAir.parse in the app's radio_now_playing.dart: change both together.
(function () {
  'use strict';

  var ON_AIR_URL = 'https://holy-frost-886b.paxford.workers.dev/on-air';
  var EVERY = 30000;

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];
  // The show's old and new names, as they have appeared in the stream.
  var OUR_SHOW = /bcfm|\bbps\b|bristol[\s_-]*politics[\s_-]*show/i;
  // Notes the show's engineer sometimes sends in place of the title.
  var MESSAGE = /\b(delay(s|ed)?|late|soon|shortly|cancell?ed|postponed|problems?)\b/i;

  // "18 December" from NTBCFMPS-full-show-18Dec26. Only recordings have a date.
  function recordedOn(text) {
    var found = /(\d{1,2})([a-z]{3})(\d{2})(?!\d)/i.exec(text);
    if (!found) return null;
    var month = MONTHS.find(function (name) {
      return name.slice(0, 3).toLowerCase() === found[2].toLowerCase();
    });
    return month ? Number(found[1]) + ' ' + month : null;
  }

  // Turns the station's raw title into a line to show, or null when it says
  // nothing useful.
  function label(raw) {
    var text = String(raw == null ? '' : raw).trim();
    var isMessage = MESSAGE.test(text);
    if (OUR_SHOW.test(text) && !isMessage) {
      var date = recordedOn(text);
      return 'On now: Bristol Politics Show' + (date ? ' (repeat, ' + date + ')' : '');
    }
    text = text
      .replace(/^unknown\s*-\s*/i, '')
      .replace(/\s*\[\w+\]$/, '') // The server's track ID.
      .replace(/\?\d+$/, '') // therichieallenshow?168012...
      .replace(/\.(mp3|m4a|wav)$/i, '')
      .replace(/^\d{2}\.\d{2}\.\d{2}[.\s_-]*/, '')
      .replace(/^the[\s_-]*richie[\s_-]*allen[\s_-]*show$/i, 'The Richie Allen Show')
      .replace(/_/g, ' ')
      .trim();
    if (!text || text.toLowerCase() === 'unknown') return null;
    if (!isMessage) return 'On now: ' + text;
    return text === text.toUpperCase() ? text[0] + text.slice(1).toLowerCase() : text;
  }

  if (typeof module !== 'undefined') {
    module.exports = { label: label };
    return;
  }

  var line = document.getElementById('on-air');
  if (!line) return;
  var loading = false;
  var misses = 0;

  function show(text) {
    if (line.textContent !== (text || '')) line.textContent = text || '';
    line.hidden = !text;
  }

  function refresh() {
    if (loading || document.hidden) return;
    loading = true;
    var stop = new AbortController();
    var timer = setTimeout(function () { stop.abort(); }, 10000);
    fetch(ON_AIR_URL, { signal: stop.signal })
      .then(function (response) {
        if (!response.ok) throw new Error('Status ' + response.status);
        return response.json();
      })
      .then(function (data) {
        misses = 0;
        show(label(data.title));
      })
      .catch(function () {
        // Better to say nothing than to name a show that may have finished.
        if (++misses >= 3) show(null);
      })
      .finally(function () {
        clearTimeout(timer);
        loading = false;
      });
  }

  refresh();
  setInterval(refresh, EVERY);
  document.addEventListener('visibilitychange', refresh);
})();
