const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { label } = require('../assets/js/on-air.js');

const workerSource = fs.readFileSync(
  path.join(__dirname, '../cloudflare-worker/download-proxy.js'), 'utf8');
const loadWorker = async () => (await import(
  'data:text/javascript;base64,' + Buffer.from(workerSource).toString('base64'))).default;

test('titles read the same as in the app', () => {
  for (const [raw, shown] of [
    ['NTBCFMPS-full-show-18Dec26', 'On now: Bristol Politics Show (repeat, 18 December)'],
    ['NTBCFMPS-full-show27Nov26', 'On now: Bristol Politics Show (repeat, 27 November)'],
    ['Not The BCfm Politics Show', 'On now: Bristol Politics Show'],
    ['26.11.30.Trip Hop Radio', 'On now: Trip Hop Radio'],
    ['Massive Attack - Teardrop.mp3', 'On now: Massive Attack - Teardrop'],
    ['therichieallenshow?1680121758480', 'On now: The Richie Allen Show'],
    ['BCfm Politics Show delayed, back soon', 'BCfm Politics Show delayed, back soon'],
    ['Unknown - UNSPECIFIED DELAY [5bHW]', 'Unspecified delay'],
    ['Unknown', null], ['', null], [null, null],
  ]) assert.equal(label(raw), shown, String(raw));
});

test('the helper reports the feed listeners hear, and still guards downloads', async (t) => {
  const worker = await loadWorker();
  const realFetch = global.fetch;
  t.after(() => { global.fetch = realFetch; });
  const ask = (url) => worker.fetch(new Request('https://helper.example' + url));
  const live = { listenurl: 'http://x/live', stream_start: 'now', title: 'Live title' };
  const holding = { listenurl: 'http://x/autodj', stream_start: 'now', title: 'Holding title' };
  const station = (source) => {
    global.fetch = async () => Response.json({ icestats: { source } });
  };

  station([holding, live]);
  const response = await ask('/on-air');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(await response.json(), { title: 'Live title' });
  station([holding, { listenurl: 'http://x/live' }]);
  assert.deepEqual(await (await ask('/on-air')).json(), { title: 'Holding title' });
  station(live); // Icecast sends a lone feed without a list.
  assert.deepEqual(await (await ask('/on-air')).json(), { title: 'Live title' });

  global.fetch = async () => new Response('', { status: 503 });
  assert.equal((await ask('/on-air')).status, 502);

  assert.equal((await ask('/?url=https://example.com/a.mp3')).status, 400);
  global.fetch = async () => new Response('audio');
  const download = await ask('/?url=https://www.radio4all.net/files/a.mp3&name=show.mp3');
  assert.match(download.headers.get('Content-Disposition'), /^attachment; filename="show.mp3"/);
});
