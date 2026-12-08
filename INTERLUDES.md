# Interlude markers

The website can jump to an interlude, individual music passages, and the listener's
previous position. The mobile app is unchanged. Markers are data files shared by
any future mobile implementation; no model is downloaded to the browser or phone.

## Run locally

Python 3.11 and FFmpeg (`ffmpeg` and `ffprobe`) are required for analysis.

```sh
python3.11 -m venv /tmp/bps-interludes
/tmp/bps-interludes/bin/pip install -r scripts/interludes/requirements.txt
/tmp/bps-interludes/bin/pip install --no-deps inaSpeechSegmenter==0.8.0
/tmp/bps-interludes/bin/python scripts/interludes/analyse.py --plan
/tmp/bps-interludes/bin/python scripts/interludes/analyse.py --limit 1
```

INA is installed separately to avoid its optional CUDA/ONNX GPU packages. The
speech/music/noise path uses TensorFlow on the CPU, not those packages. INA's
roughly 3.2 MB speech/music/noise model downloads from its GitHub release on first
use. INA created the model; its runtime is TensorFlow. No audio is sent to Google
or any inference API. Gender analysis is disabled.

Analysis downloads at most 600 MB per show to a temporary directory, deletes it
on completion, and processes five-minute chunks with overlapping context. It
merges brief interruptions within music, filters opening/closing themes and short
jingles, and selects the cluster with the most sustained music, allowing up to
four minutes between passages. An isolated edge fragment under one minute,
separated from the next music by over a minute of speech, is dropped to reduce
false starts caused by music-backed clips. A single substantial passage can qualify. This
is a heuristic to validate on these programmes, not guaranteed chapter detection.
A music passage is not necessarily a distinct song.

The automatic start is the first detected music in that cluster. A preceding
spoken introduction is not automatically recognised or included. Spoken readings
between music passages can remain inside the interlude. Mixed church recordings
may also be classified as music even while someone is speaking, so passage markers
are approximate. Changes of speaker or room acoustics are not used to infer boundaries,
because the programme already contains many interview recordings. The player
labels automatic results as estimates; reviewed corrections can adjust them.

## Review actual results

On Past Shows, analysed recordings have an **Interlude · time** button. Playing
one makes a muted **Interlude** button available beside Share in the shared player
header. It opens the interlude and expandable **Music passages** controls above
the playback controls; the panel stays closed until requested. Press Interlude
again or Escape from inside the panel to close it. **Return to time** remembers the position before the first jump in
that recording; changing or closing the recording clears it. Playback stays
paused if an already loaded recording was paused. Browser playback policies may
require another press of Play when opening a different recording.

To inspect classifications without committing large intermediate files:

```sh
/tmp/bps-interludes/bin/python scripts/interludes/analyse.py \
  --url 'FULL_SHOW_URL_FROM_AUDIO_JSON' --force \
  --segments-out /tmp/show-segments.json
```

`--audio-file /path/to/show.mp3` can reuse a local copy with `--url`. The file must
be the exact recording at that URL. Use `--force` to reanalyse replaced recordings
or after changing grouping parameters; bump `DETECTOR_VERSION` when changing the
algorithm so future planning notices older results. `--regroup` can instead
reapply grouping to saved `musicSegments` without another download or model run.

## Initial archive checks

Five complete recordings were analysed locally with the CPU model. All markers
remain automatic estimates, with no manual overrides:

| Recording (2026) | Detected interlude | Observation |
| --- | --- | --- |
| 4 December | 3:09:06–3:19:22 | Music starts after the interview; presenter returns afterwards. |
| 27 November | 2:22:31–2:38:02 | Three detected passages, with short spoken interruptions. |
| 20 November | 2:25:21–2:40:24 | A short music-backed clip before the break was excluded by the edge-fragment rule. A spoken introduction before the music is outside the automatic boundary. |
| 28 August | None | No qualifying music passages beyond the opening/closing exclusions, matching the listener's negative example. |
| 7 August | 1:56:24–2:12:50 | The church reading after the first piece falls inside the overall break, but the model includes that speech within its first music passage. |

Boundary excerpts were checked with a local speech transcription model as a
cross-check, not as part of the production detector. These are sample checks,
not a measured accuracy rate. Optimised local analysis took about three minutes
per four-hour recording, excluding installation, model loading and downloads;
GitHub runner timing may differ.

## Correct an interlude (including a sermon)

Edit `scripts/interludes/overrides.json`, keyed by the exact canonical source URL:

```json
{
  "https://www.radio4all.net/files/example/full-show.mp3": {
    "audioSha256": "COPY_THE_64_CHARACTER_HASH_FROM_THE_MARKER_FILE",
    "note": "Included the spoken introduction before the songs",
    "interludes": [{
      "start": 5000,
      "end": 6200,
      "music": [{"start": 5300, "end": 5500, "label": "Music 1"}]
    }]
  }
}
```

All times are seconds from the beginning of that recording. Then run:

```sh
python3 scripts/interludes/analyse.py --index-only
```

Corrections are accepted only for the exact audio SHA-256, with valid, ordered
bounds. They are marked reviewed and never change the original detected result.
Deleting the correction restores the automatic result on the next index rebuild.
An empty `interludes` array suppresses a false positive while retaining the record
that the show has been analysed.

## Data contract

`/interludes/index.json` has `schemaVersion: 1` and a `recordings` map keyed by
HTTPS recording URL. Each entry supplies a marker filename and interlude count.
Files are named with the first 24 hex characters of SHA-256 of the canonical URL.
Only the scheme and fragment are normalised; different paths/queries are distinct.

Each marker file includes `source.url`, `source.sha256`, byte size and duration,
detector version, `musicSegments`, the original `detectedInterludes` and effective
`interludes`. Each interlude has `start`, `end`, `startBasis`, `reviewed` and `music`
passages. The index and per-recording files stay small and contain no audio.

The browser rejects malformed ranges, URL mismatches and duration differences
above two seconds. It cannot verify the entire remote MP3 hash without downloading
it. A replacement with the same URL and duration therefore needs forced reanalysis;
local mobile files could additionally be checked against `source.sha256` later.
Analysed shows with an empty result say **No interlude detected**, with no jump
button. Unanalysed shows and unavailable marker files leave ordinary playback
available without suggesting that no interlude exists.

## GitHub Actions

`Interlude markers` checks Python and JavaScript tests on pull requests. After
merging, its daily schedule analyses at most one unprocessed recording, newest
first, gradually filling the archive. A manual run can select one URL, force
reanalysis or process up to three missing shows. It uses standard Ubuntu runners,
with a 60-minute job timeout. No large audio/model artifacts or caches are uploaded.
The existing content-update and mobile notification workflows are independent.

On main, the workflow commits marker data, rebases over concurrent content updates,
and explicitly requests a Pages rebuild (`pages: write`). This is necessary because
commits made with `GITHUB_TOKEN` do not themselves trigger legacy Pages builds.
Runs on other branches never push marker data to main or request a Pages rebuild.

Standard hosted runners in public repositories are currently free; see
[GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
The script is portable to another host if that pricing changes. Existing marker
files remain usable without further analysis.

## Checks

```sh
python3 -m unittest discover -s scripts/interludes -p 'test_*.py'
npm ci --ignore-scripts
npm test
python3 scripts/interludes/analyse.py --index-only
```
