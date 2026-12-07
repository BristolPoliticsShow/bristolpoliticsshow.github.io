"""Check the real CPU model's runtime without downloading a show or storing audio."""
import math
from pathlib import Path
import subprocess
import tempfile

from inaSpeechSegmenter import Segmenter

with tempfile.TemporaryDirectory(prefix="bps-model-check-") as temp:
    path = Path(temp) / "noise.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anoisesrc=d=2:r=16000:seed=1",
                    "-ac", "1", str(path)], check=True, timeout=30)
    results = Segmenter(vad_engine="smn", detect_gender=False, batch_size=64)(str(path))
    assert results and all(label in ("speech", "music", "noise", "noEnergy")
                           and math.isfinite(float(start)) and 0 <= start < end <= 2.1
                           for label, start, end in results), results
    print("CPU model inference passed:", results)
