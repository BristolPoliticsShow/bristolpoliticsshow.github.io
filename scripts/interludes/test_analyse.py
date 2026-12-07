import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import contextlib
import io

spec = importlib.util.spec_from_file_location('analyse', Path(__file__).with_name('analyse.py'))
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)
URL = 'https://www.radio4all.net/files/test-full-show.mp3'


class GroupingTests(unittest.TestCase):
    def test_clusters_announcements_and_ignores_opening_closing_jingles(self):
        raw = [('music', 0, 120), ('music', 1000, 1140), ('speech', 1140, 1180),
               ('music', 1180, 1350), ('music', 1400, 1600), ('music', 2000, 2010),
               ('music', 7100, 7200)]
        music = a.music_segments(raw, 7200)
        result = a.detect_interludes(music)
        self.assertEqual(len(result), 1)
        self.assertEqual((result[0]['start'], result[0]['end']), (1000, 1600))
        self.assertEqual(len(result[0]['music']), 3)
        self.assertEqual(result[0]['startBasis'], 'first-music')
        self.assertFalse(result[0]['reviewed'])

    def test_one_song_is_enough_and_no_music_does_not_invent_interlude(self):
        self.assertEqual(a.detect_interludes([{'start': 1000, 'end': 1250}])[0]['start'], 1000)
        self.assertEqual(a.detect_interludes([]), [])
        self.assertEqual(a.detect_interludes([{'start': 1000, 'end': 1060}]), [])

    def test_chunk_fragments_merge_before_duration_filter(self):
        result = a.music_segments([('music', 580, 600), ('music', 600, 620),
                                   ('speech', 620, 625), ('music', 625, 660)], 7200)
        self.assertEqual(result, [{'start': 580, 'end': 660}])

    def test_long_interview_does_not_join_distant_music(self):
        music = [{'start': 1000, 'end': 1120}, {'start': 2400, 'end': 2580}, {'start': 2600, 'end': 2800}]
        self.assertEqual(a.detect_interludes(music)[0]['start'], 2400)

    def test_short_music_backed_clip_does_not_drag_start_across_long_speech(self):
        music = [{'start': 8489.22, 'end': 8535.72}, {'start': 8721.94, 'end': 9624.8}]
        self.assertEqual(a.detect_interludes(music)[0]['start'], 8721.94)

    def test_spoken_reading_after_first_substantial_piece_stays_inside_interlude(self):
        music = [{'start': 1000, 'end': 1200}, {'start': 1400, 'end': 1700}]
        result = a.detect_interludes(music)[0]
        self.assertEqual((result['start'], result['end']), (1000, 1700))
        self.assertEqual(len(result['music']), 2)
        self.assertEqual(result['music'][1]['start'] - result['music'][0]['end'], 200)

    def test_sermon_is_not_silently_included(self):
        music = a.music_segments([('speech', 700, 1000), ('music', 1000, 1240)], 7200)
        self.assertEqual(a.detect_interludes(music)[0]['start'], 1000)


class PublicationTests(unittest.TestCase):
    def record(self):
        entries = a.detect_interludes([{'start': 1000, 'end': 1250}])
        return {'schemaVersion': 1, 'source': {'url': URL, 'duration': 7200, 'sha256': 'a' * 64},
                'detector': {'version': a.DETECTOR_VERSION},
                'detectedInterludes': entries, 'interludes': copy.deepcopy(entries)}

    def test_url_identity_and_catalogue_deduplication(self):
        self.assertEqual(a.recording_id(URL), a.recording_id(URL.replace('https:', 'http:') + '#play'))
        catalogue = {'weeks': [{'date': 'Friday', 'items': [{'url': URL, 'isFullShow': True},
                       {'url': URL, 'isFullShow': True}, {'url': 'https://test/clip.mp3', 'isFullShow': False}]}]}
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            self.assertEqual(len(a.pending_shows(catalogue, output, 3)), 1)
            a.write_json(output / (a.recording_id(URL) + '.json'), self.record())
            self.assertEqual(a.pending_shows(catalogue, output, 3), [])
            self.assertEqual(len(a.pending_shows(catalogue, output, 3, force=True)), 1)

    def test_reviewed_sermon_boundary_requires_exact_recording_hash(self):
        data = self.record()
        corrected = [{'start': 700, 'end': 1250, 'music': data['interludes'][0]['music']}]
        override = {URL: {'audioSha256': 'a' * 64, 'interludes': corrected}}
        result = a.apply_override(data, override)
        self.assertEqual(result['interludes'][0]['start'], 700)
        self.assertTrue(result['interludes'][0]['reviewed'])
        self.assertEqual(data['detectedInterludes'][0]['start'], 1000)
        override[URL]['audioSha256'] = 'b' * 64
        with self.assertRaises(ValueError):
            a.apply_override(data, override)

    def test_invalid_or_overlapping_ranges_rejected(self):
        for start, end in [(float('nan'), 1200), (-1, 1200), (1000, 900), (1000, 7201), (True, 1200)]:
            with self.subTest(start=start, end=end), self.assertRaises(ValueError):
                a.validate_interludes([{'start': start, 'end': end}], 7200)
        with self.assertRaises(ValueError):
            a.validate_interludes([{'start': 700, 'end': 1250, 'music': [
                {'start': 1000, 'end': 1200}, {'start': 1100, 'end': 1250}]}], 7200)

    def test_chunk_timestamps_keep_the_original_recording_offset(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            audio = root / 'audio.mp3'
            audio.write_bytes(b'local test recording')
            commands = []
            def fake_run(command, **kwargs):
                commands.append(command)
            def segmenter(path):
                return [('music', 0, 304)]
            with patch.object(a, 'probe_duration', return_value=900), \
                    patch.object(a.subprocess, 'run', side_effect=fake_run), \
                    contextlib.redirect_stdout(io.StringIO()):
                a.analyse({'url': URL, 'title': 'Test'}, root / 'markers', segmenter,
                          audio_file=audio, segments_out=root / 'segments.json')
            self.assertEqual(a.load_json(root / 'segments.json')['segments'],
                             [['music', 0, 300], ['music', 300, 600], ['music', 600, 900]])
            self.assertEqual([cmd[cmd.index('-ss') + 1] for cmd in commands], ['0', '298', '598'])
            self.assertTrue(all(cmd.index('-ss') < cmd.index('-i') for cmd in commands))

    def test_index_rebuild_is_idempotent_and_removing_override_restores_detection(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            path = output / (a.recording_id(URL) + '.json')
            a.write_json(path, self.record())
            override = {URL: {'audioSha256': 'a' * 64, 'interludes': [{'start': 700, 'end': 1250, 'music': []}]}}
            a.rebuild_index(output, override)
            self.assertEqual(a.load_json(path)['interludes'][0]['start'], 700)
            a.rebuild_index(output, {})
            self.assertEqual(a.load_json(path)['interludes'][0]['start'], 1000)
            before = path.read_bytes()
            a.rebuild_index(output, {})
            self.assertEqual(path.read_bytes(), before)
            index = a.load_json(output / 'index.json')
            self.assertEqual(index['recordings'][URL], {'file': path.name, 'count': 1})


if __name__ == '__main__':
    unittest.main()
