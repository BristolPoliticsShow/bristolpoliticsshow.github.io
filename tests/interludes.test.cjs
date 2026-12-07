const { test } = require('node:test');
const assert = require('node:assert/strict');
const markers = require('../assets/js/interludes.js');
const url = 'https://example.test/show.mp3';
function record() {
  return { schemaVersion: 1, source: { url, duration: 7200, sha256: 'a'.repeat(64) },
    interludes: [{ start: 1000, end: 1400, music: [{ start: 1000, end: 1200 }, { start: 1250, end: 1400 }] }] };
}
test('matches the recording URL, source hash format and exact duration', () => {
  assert.ok(markers.validate(record(), url));
  assert.ok(markers.validate(record(), url.replace('https:', 'http:') + '#t=10'));
  assert.equal(markers.validate(record(), 'https://example.test/other.mp3'), null);
  assert.equal(markers.durationMatches(record(), 7201), true);
  assert.equal(markers.durationMatches(record(), 7300), false);
  assert.equal(markers.durationMatches(record(), NaN), false);
});
test('rejects malformed, out-of-bounds, non-numeric and overlapping markers', () => {
  for (const value of [-1, null, NaN, '1000', true, 1500]) {
    const data = record(); data.interludes[0].start = value;
    assert.equal(markers.validate(data, url), null);
  }
  const data = record(); data.interludes[0].music[1].start = 1100;
  assert.equal(markers.validate(data, url), null);
  const other = record(); other.source.sha256 = '<script>';
  assert.equal(markers.validate(other, url), null);
});
test('formats hour-long recordings and rejects non-media URL schemes', () => {
  assert.equal(markers.format(5534), '1:32:14');
  assert.equal(markers.format(59.9), '0:59');
  assert.equal(markers.canonicalUrl('javascript:alert(1)'), null);
});
