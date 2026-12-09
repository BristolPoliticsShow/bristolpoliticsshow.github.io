const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const player = fs.readFileSync(path.join(__dirname, '../_includes/player.html'), 'utf8');
const extension = fs.readFileSync(path.join(__dirname, '../assets/js/interludes.js'), 'utf8');
const url = 'https://www.radio4all.net/files/show.mp3';
const other = 'https://www.radio4all.net/files/other.mp3';
const file = 'a'.repeat(24) + '.json';
const record = {
  schemaVersion: 1, source: { url, duration: 7200, sha256: 'b'.repeat(64) },
  interludes: [{ start: 1000, end: 1400, reviewed: false,
    music: [{ start: 1000, end: 1150 }, { start: 1200, end: 1400 }] }]
};
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; }
function setup(options = {}) {
  const dom = new JSDOM('<body>' + player.replace(/<script[\s\S]*?<\/script>/g, '') + '</body>',
    { url: 'https://site.test/episodes', runScripts: 'outside-only' });
  const w = dom.window, d = w.document;
  const audio = d.getElementById('bps-audio');
  let ready = 0, duration = NaN, paused = true;
  Object.defineProperties(audio, {
    readyState: { get: () => ready }, duration: { get: () => duration }, paused: { get: () => paused }
  });
  audio.play = () => { paused = false; audio.dispatchEvent(new w.Event('play')); return Promise.resolve(); };
  audio.pause = () => { paused = true; audio.dispatchEvent(new w.Event('pause')); };
  audio.load = () => { ready = 0; duration = NaN; audio.currentTime = 0; audio.dispatchEvent(new w.Event('loadstart')); };
  w.fetch = async resource => {
    if (options.unavailable) throw new Error('offline');
    if (resource.endsWith('index.json')) {
      if (options.index) await options.index;
      return { ok: true, json: async () => ({ schemaVersion: 1, recordings: { [url]: { file, count: options.empty ? 0 : 1 } } }) };
    }
    if (options.marker) await options.marker;
    return { ok: true, json: async () => { const data = JSON.parse(JSON.stringify(record)); if (options.empty) data.interludes = []; return data; } };
  };
  const script = player.match(/<script>([\s\S]*?)<\/script>/)[1];
  w.eval(script);
  w.eval(extension);
  return {
    w, d, audio, close: () => w.close(),
    metadata(value = 7200) { duration = value; ready = 1; audio.dispatchEvent(new w.Event('loadedmetadata')); },
    button(text) { return [...d.querySelectorAll('#bps-interludes button')].find(el => el.textContent.startsWith(text)); },
    async play(source = url) { w.bpsPlay(source, 'Full show'); await tick(); },
    async inline() { const target = d.createElement('div'); d.body.appendChild(target); w.bpsInterludeLink(url, 'Full show', target); await tick(); return target.querySelector('button'); }
  };
}

test('jump preserves pause state and the first return position across repeated jumps', async () => {
  const s = setup();
  try {
    await s.play(); s.metadata(); s.audio.pause(); s.audio.currentTime = 240;
    s.d.getElementById('bps-interlude-toggle').click();
    s.button('Interlude').click();
    assert.equal(s.audio.currentTime, 1000);
    assert.equal(s.audio.paused, true);
    assert.ok(s.button('Return to 4:00'));
    s.audio.currentTime = 1100;
    s.button('Interlude').click();
    assert.equal(s.audio.currentTime, 1000);
    assert.equal(s.audio.paused, true);
    assert.ok(s.button('Return to 4:00'));
    s.button('Return to').click();
    assert.equal(s.audio.currentTime, 240);
    assert.equal(s.button('Return to'), undefined);
  } finally { s.close(); }
});
test('an archive jump waits for metadata and never invents a return position on a new show', async () => {
  const s = setup();
  try {
    const go = await s.inline(); assert.ok(go); go.click();
    await tick();
    assert.equal(s.audio.currentTime, 0);
    s.metadata();
    assert.equal(s.audio.currentTime, 1000);
    assert.equal(s.button('Return to'), undefined);
    assert.equal(s.d.getElementById('bps-player').hidden, false);
  } finally { s.close(); }
});
test('a different edit disables interlude navigation without interrupting playback', async () => {
  const s = setup();
  try {
    const go = await s.inline(); go.click(); await tick(); s.metadata(6900);
    assert.equal(s.audio.currentTime, 0);
    assert.equal(s.audio.paused, false);
    assert.match(s.d.getElementById('bps-interludes').textContent, /different|this version/);
    assert.equal(s.button('Jump'), undefined);
  } finally { s.close(); }
});
test('slow marker responses cannot attach to a different recording or restore a stale jump', async () => {
  const wait = deferred(), s = setup({ marker: wait.promise });
  try {
    await s.play();
    await s.play(other); s.metadata(6000);
    wait.resolve(); await tick(); await tick();
    assert.equal(s.d.getElementById('bps-interludes').hidden, true);
    assert.equal(s.audio.currentTime, 0);
  } finally { s.close(); }
});
test('closing a source clears pending interlude seeks before a different source loads', async () => {
  const s = setup();
  try {
    const go = await s.inline(); go.click(); await tick();
    s.d.getElementById('bps-close').click();
    assert.equal(s.d.getElementById('bps-player').hidden, true);
    assert.equal(s.d.getElementById('bps-interludes').hidden, true);
    await s.play(other); s.metadata(6000);
    assert.equal(s.audio.currentTime, 0);
    assert.equal(s.button('Return to'), undefined);
  } finally { s.close(); }
});
test('marker outages leave ordinary playback available', async () => {
  const s = setup({ unavailable: true });
  try {
    await s.play(); s.metadata();
    assert.equal(s.audio.paused, false);
    assert.equal(s.d.getElementById('bps-interludes').hidden, true);
    assert.equal(await s.inline(), null);
  } finally { s.close(); }
});

test('an analysed show with no interlude displays that result without a jump control', async () => {
  const s = setup({ empty: true });
  try {
    assert.equal(await s.inline(), null);
    assert.match(s.d.body.textContent, /No interlude detected/);
    await s.play(); s.metadata();
    assert.equal(s.audio.paused, false);
    assert.match(s.d.getElementById('bps-interludes').textContent, /No interlude detected/);
    assert.equal(s.button('Jump'), undefined);
  } finally { s.close(); }
});

test('Interlude opens a quiet panel without seeking or changing playback', async () => {
  const s = setup();
  try {
    const toggle = s.d.getElementById('bps-interlude-toggle');
    const panel = s.d.getElementById('bps-interludes');
    assert.equal(toggle.hidden, true);
    await s.play(); s.metadata(); s.audio.pause(); s.audio.currentTime = 240;
    assert.equal(toggle.hidden, false);
    assert.equal(panel.hidden, true);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    toggle.click();
    assert.equal(panel.hidden, false);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(panel.querySelector('details'), null);
    assert.equal(panel.querySelector('p'), null);
    assert.equal(panel.querySelectorAll('button').length, 1);
    assert.equal(s.audio.currentTime, 240);
    assert.equal(s.audio.paused, true);
    s.metadata();
    assert.equal(panel.hidden, false);
    toggle.click();
    assert.equal(panel.hidden, true);
    s.metadata();
    assert.equal(panel.hidden, true);
  } finally { s.close(); }
});

test('keyboard focus survives jumps and Escape closes the panel', async () => {
  const s = setup();
  try {
    await s.play(); s.metadata(); s.audio.currentTime = 240;
    const toggle = s.d.getElementById('bps-interlude-toggle');
    const panel = s.d.getElementById('bps-interludes');
    toggle.click();
    s.button('Interlude').focus(); s.button('Interlude').click();
    assert.equal(s.d.activeElement, s.button('Interlude'));
    s.button('Return to').focus(); s.button('Return to').click();
    assert.equal(s.d.activeElement, toggle);
    s.button('Interlude').focus();
    s.d.activeElement.dispatchEvent(new s.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(panel.hidden, true);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(s.d.activeElement, toggle);
    assert.equal(s.audio.currentTime, 240);
  } finally { s.close(); }
});

test('changing or closing a recording clears the open panel', async () => {
  const s = setup();
  try {
    await s.play(); s.metadata();
    const toggle = s.d.getElementById('bps-interlude-toggle');
    const panel = s.d.getElementById('bps-interludes');
    toggle.click();
    await s.play(other); s.metadata(6000);
    assert.equal(toggle.hidden, true);
    assert.equal(panel.hidden, true);
    await s.play(); s.metadata();
    assert.equal(toggle.hidden, false);
    assert.equal(panel.hidden, true);
    toggle.click();
    s.d.getElementById('bps-close').click();
    assert.equal(toggle.hidden, true);
    assert.equal(panel.hidden, true);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  } finally { s.close(); }
});
