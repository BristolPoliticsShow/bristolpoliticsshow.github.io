#!/usr/bin/env python3
"""Generate portable interlude markers for the full-show recordings in audio.json.

The planning, grouping and indexing commands need only Python's standard library.
Only analysis imports INA/TensorFlow. Audio and model weights never enter git.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request

SCHEMA_VERSION = 1
DETECTOR_VERSION = "ina-smn-0.8.0-grouping-2"
CHUNK_SECONDS = 300
OVERLAP_SECONDS = 2
MIN_MUSIC_SECONDS = 45
MERGE_MUSIC_GAP = 12
INTERLUDE_GAP = 240
MIN_INTERLUDE_MUSIC = 90
EDGE_MUSIC_SECONDS = 60
EDGE_GAP_SECONDS = 60
ROOT = Path(__file__).resolve().parents[2]


def canonical_url(url):
    p = urllib.parse.urlsplit(url)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise ValueError("Expected an HTTP(S) recording URL")
    # The archive and mobile feeds sometimes differ only in HTTP versus HTTPS.
    return urllib.parse.urlunsplit(("https", p.netloc.lower(), p.path, p.query, ""))


def recording_id(url):
    return hashlib.sha256(canonical_url(url).encode()).hexdigest()[:24]


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)


def full_shows(catalogue):
    seen = set()
    for week in catalogue.get("weeks", []):
        for item in week.get("items", []):
            if not item.get("isFullShow"):
                continue
            url = canonical_url(item["url"])
            if url not in seen:
                seen.add(url)
                yield {"url": url, "title": week.get("date", "Full show")}


def pending_shows(catalogue, output, limit, url=None, force=False):
    shows = list(full_shows(catalogue))
    if url:
        url = canonical_url(url)
        shows = [s for s in shows if s["url"] == url]
        if not shows:
            raise ValueError("Recording URL is not a full show in the catalogue")
    pending = []
    for show in shows:
        path = output / (recording_id(show["url"]) + ".json")
        if path.exists() and not force:
            existing = load_json(path)
            if (existing.get("schemaVersion") == SCHEMA_VERSION
                    and existing.get("source", {}).get("url") == show["url"]
                    and existing.get("detector", {}).get("version") == DETECTOR_VERSION):
                continue
        pending.append(show)
    return pending[:limit]


def music_segments(segments, duration):
    """Merge fragmentation, then reject brief jingles and opening/closing themes."""
    merged = []
    for label, start, end in sorted(segments, key=lambda x: x[1]):
        start, end = max(0, float(start)), min(duration, float(end))
        if label != "music" or end <= start:
            continue
        if merged and start - merged[-1]["end"] <= MERGE_MUSIC_GAP:
            merged[-1]["end"] = max(end, merged[-1]["end"])
        else:
            merged.append({"start": start, "end": end})
    return [dict(start=round(s["start"], 2), end=round(s["end"], 2)) for s in merged
            if s["end"] - s["start"] >= MIN_MUSIC_SECONDS
            and s["start"] >= 300 and s["end"] <= duration - 180]


def detect_interludes(music):
    """Choose the strongest cluster, allowing announcements between songs.

    This is a music-led estimate, not semantic recognition of a sermon or an
    assertion that each passage is a distinct song. Never invent an earlier start.
    """
    groups = []
    for segment in music:
        if not groups or segment["start"] - groups[-1][-1]["end"] > INTERLUDE_GAP:
            groups.append([])
        groups[-1].append(segment)
    # A brief background-music fragment in an earlier interview/documentary
    # should not pull the start back across a long spoken section. Keep short
    # fragments when adjacent to other music, and retain substantial first
    # pieces even when followed by a spoken reading.
    for group in groups:
        while (len(group) > 1 and group[0]["end"] - group[0]["start"] < EDGE_MUSIC_SECONDS
               and group[1]["start"] - group[0]["end"] > EDGE_GAP_SECONDS):
            group.pop(0)
        while (len(group) > 1 and group[-1]["end"] - group[-1]["start"] < EDGE_MUSIC_SECONDS
               and group[-1]["start"] - group[-2]["end"] > EDGE_GAP_SECONDS):
            group.pop()
    candidates = [g for g in groups if sum(s["end"] - s["start"] for s in g) >= MIN_INTERLUDE_MUSIC]
    if not candidates:
        return []
    group = max(candidates, key=lambda g: sum(s["end"] - s["start"] for s in g))
    return [{"start": group[0]["start"], "end": group[-1]["end"],
             "startBasis": "first-music", "reviewed": False,
             "music": [{**s, "label": f"Music {i + 1}"} for i, s in enumerate(group)]}]


def validate_interludes(interludes, duration):
    previous_end = -1
    for interlude in interludes:
        start, end = interlude["start"], interlude["end"]
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                   for v in (start, end)) or not 0 <= start < end <= duration or start < previous_end:
            raise ValueError("Invalid or overlapping interlude bounds")
        previous_end = end
        previous_music_end = start
        for segment in interlude.get("music", []):
            a, b = segment["start"], segment["end"]
            if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                       for v in (a, b)) or not start <= a < b <= end or a < previous_music_end:
                raise ValueError("Invalid or overlapping music bounds")
            previous_music_end = b


def apply_override(data, overrides):
    override = overrides.get(data["source"]["url"])
    result = dict(data)
    result["interludes"] = data["detectedInterludes"]
    if override:
        if override.get("audioSha256") != data["source"]["sha256"]:
            raise ValueError("Correction does not match the recording's audio hash")
        corrected = override["interludes"]
        validate_interludes(corrected, data["source"]["duration"])
        result["interludes"] = [{**s, "reviewed": True, "startBasis": "reviewed"} for s in corrected]
        result["reviewNote"] = override.get("note", "")
    else:
        result.pop("reviewNote", None)
    return result


def rebuild_index(output, overrides):
    records = {}
    for path in sorted(output.glob("*.json")):
        if path.name == "index.json":
            continue
        data = load_json(path)
        if data.get("schemaVersion") != SCHEMA_VERSION:
            raise ValueError(f"Unsupported marker schema: {path}")
        data = apply_override(data, overrides)
        validate_interludes(data["interludes"], data["source"]["duration"])
        if path.stem != recording_id(data["source"]["url"]):
            raise ValueError(f"Marker filename does not match its recording: {path}")
        write_json(path, data)
        records[data["source"]["url"]] = {"file": path.name, "count": len(data["interludes"])}
    write_json(output / "index.json", {"schemaVersion": SCHEMA_VERSION, "recordings": records})


def regroup_existing(output, overrides):
    """Tune grouping without redownloading or reclassifying the same audio."""
    for path in sorted(output.glob("*.json")):
        if path.name == "index.json":
            continue
        data = load_json(path)
        detected = detect_interludes(data["musicSegments"])
        if (detected != data["detectedInterludes"]
                or data["detector"]["version"] != DETECTOR_VERSION):
            data["detectedInterludes"] = detected
            data["detector"]["version"] = DETECTOR_VERSION
            data["groupedAt"] = dt.datetime.now(dt.timezone.utc).isoformat()
            write_json(path, apply_override(data, overrides))
    rebuild_index(output, overrides)


def probe_duration(path):
    result = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                             "-of", "json", str(path)], check=True, capture_output=True, text=True, timeout=60)
    duration = float(json.loads(result.stdout)["format"]["duration"])
    if not math.isfinite(duration) or not 600 <= duration <= 6 * 3600:
        raise ValueError("Expected a full show between ten minutes and six hours")
    return duration


def download(url, target):
    req = urllib.request.Request(url, headers={"User-Agent": "BristolPoliticsShow-Interludes/1.0"})
    digest = hashlib.sha256()
    size = 0
    with urllib.request.urlopen(req, timeout=120) as response, target.open("wb") as fh:
        headers = {"etag": response.headers.get("ETag"), "lastModified": response.headers.get("Last-Modified")}
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > 600 * 1024 * 1024:
                raise ValueError("Recording exceeded the 600 MB download limit")
            fh.write(chunk)
            digest.update(chunk)
    return {"sha256": digest.hexdigest(), "bytes": size, **headers}


def analyse(show, output, segmenter, audio_file=None, segments_out=None):
    began = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="bps-interlude-") as temp:
        path = Path(audio_file) if audio_file else Path(temp) / "show.mp3"
        if audio_file:
            digest = hashlib.sha256()
            with path.open("rb") as fh:
                while chunk := fh.read(1024 * 1024):
                    digest.update(chunk)
            source = {"sha256": digest.hexdigest(), "bytes": path.stat().st_size}
        else:
            print("Downloading", show["url"], flush=True)
            source = download(show["url"], path)
        duration = probe_duration(path)
        segments = []
        for start in range(0, math.ceil(duration), CHUNK_SECONDS):
            # Overlap gives the CNN context at chunk boundaries; trim duplicate
            # predictions back to each chunk's owned interval.
            stop = min(start + CHUNK_SECONDS, duration)
            if stop - start < 1:
                break
            print(f"Analysing {start:.0f}–{stop:.0f} / {duration:.0f} seconds", flush=True)
            offset = max(0, start - OVERLAP_SECONDS)
            chunk_path = Path(temp) / "chunk.wav"
            # Seek before opening the compressed input. INA's own FFmpeg path
            # seeks after opening it, repeatedly decoding earlier audio in a
            # multi-hour file. A bounded PCM chunk keeps this approximately linear.
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(offset),
                            "-i", str(path), "-t", str(min(duration, stop + OVERLAP_SECONDS) - offset),
                            "-vn", "-ac", "1", "-ar", "16000", str(chunk_path)],
                           check=True, capture_output=True, timeout=120)
            raw = segmenter(str(chunk_path))
            for label, a, b in raw:
                a, b = max(start, offset + float(a)), min(stop, offset + float(b))
                if b > a:
                    segments.append([label, round(a, 2), round(b, 2)])
        if segments_out:
            write_json(segments_out, {"sourceUrl": show["url"], "duration": duration, "segments": segments})
        music = music_segments(segments, duration)
        interludes = detect_interludes(music)
        validate_interludes(interludes, duration)
        data = {"schemaVersion": SCHEMA_VERSION, "title": show["title"],
                "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
                "source": {"url": show["url"], "duration": round(duration, 3), **source},
                "detector": {"name": "inaSpeechSegmenter", "version": DETECTOR_VERSION,
                             "analysisSeconds": round(time.monotonic() - began, 1)},
                "musicSegments": music, "detectedInterludes": interludes, "interludes": interludes}
        write_json(output / (recording_id(show["url"]) + ".json"), data)
        print(json.dumps({"title": show["title"], "interludes": interludes,
                          "analysisSeconds": data["detector"]["analysisSeconds"]}), flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalogue", type=Path, default=ROOT / "audio.json")
    parser.add_argument("--output", type=Path, default=ROOT / "interludes")
    parser.add_argument("--overrides", type=Path, default=ROOT / "scripts/interludes/overrides.json")
    parser.add_argument("--limit", type=int, default=1, help="Maximum full shows per run (1–3)")
    parser.add_argument("--url", help="Select one full-show URL from the catalogue")
    parser.add_argument("--force", action="store_true", help="Reanalyse selected recordings")
    parser.add_argument("--plan", action="store_true", help="List pending shows without installing ML dependencies")
    parser.add_argument("--regroup", action="store_true", help="Rebuild groups from saved music classifications")
    parser.add_argument("--index-only", action="store_true", help="Apply corrections and rebuild index without analysis")
    parser.add_argument("--audio-file", type=Path, help="Use an already downloaded recording; requires --url")
    parser.add_argument("--segments-out", type=Path, help="Save raw classifications for inspection; requires --url")
    args = parser.parse_args(argv)
    if not 1 <= args.limit <= 3:
        parser.error("--limit must be between 1 and 3")
    if (args.audio_file or args.segments_out) and not args.url:
        parser.error("--audio-file and --segments-out require --url")
    overrides = load_json(args.overrides)
    if args.regroup:
        regroup_existing(args.output, overrides)
        return 0
    if args.index_only:
        rebuild_index(args.output, overrides)
        return 0
    pending = pending_shows(load_json(args.catalogue), args.output, args.limit, args.url, args.force)
    if args.plan:
        print(json.dumps(pending))
        return 0
    if pending:
        os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")
        os.environ.setdefault("CUDA_VISIBLE_DEVICES", "-1")
        # INA supplies the speech/music/noise model; speaker gender detection is
        # disabled. No cloud API, microphone or transcription is involved.
        from inaSpeechSegmenter import Segmenter
        segmenter = Segmenter(vad_engine="smn", detect_gender=False, batch_size=64)
        for show in pending:
            analyse(show, args.output, segmenter, args.audio_file, args.segments_out)
    rebuild_index(args.output, overrides)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Interlude analysis failed: {error}", file=sys.stderr)
        raise SystemExit(1)
