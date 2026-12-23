"""Rebuild the four live singer WebMs with FFmpeg and the 1080p blue-screen source."""
import argparse
import json
import subprocess
from pathlib import Path

CLIPS = Path(__file__).resolve().parent / "clips"
RATE = "30000/1001"


def encode(inputs, frames, dst, crf):
    subprocess.run([
        "ffmpeg", "-y", "-loglevel", "error", *inputs,
        "-an", "-frames:v", str(frames), "-r", RATE, "-c:v", "libvpx-vp9",
        "-pix_fmt", "yuv420p", "-row-mt", "1", "-threads", "3", "-deadline", "realtime",
        "-cpu-used", "5", "-crf", str(crf), "-b:v", "0", "-g", "12", "-auto-alt-ref", "0", dst
    ], check=True)


def rebuild(source, key, clip, live):
    original = CLIPS / clip["file"]
    desktop = CLIPS / live["file"]
    phone = CLIPS / live["mobile"]["file"]
    w, h = live["width"], live["height"]
    # All four blue-screen takes start one exposure earlier than the plates.
    # Seek just before that sample. Put both streams on identical integer ticks
    # before overlay so WebM millisecond rounding cannot shift a mouth shape.
    start = clip["plate"]["start"] - 1
    seek = (start - 0.15) * 1001 / 30000
    sync = "format=yuv420p,setsar=1,settb=1/30000,setpts=N*1001"
    layers = (
        f"[0:v]scale={w}:{h}:in_color_matrix=bt709:out_color_matrix=bt601:flags=lanczos,"
        f"{sync},chromakey=0x0c23ea:0.19:0.06[fg];"
        f"[1:v]scale={w}:{h}:flags=lanczos,{sync}[bg];"
        "[bg][fg]overlay=shortest=1:format=yuv420"
    )
    print(f"{key} starts at source frame {start}")
    encode(["-filter_complex_threads", "2", "-ss", str(seek), "-i", source,
            "-i", original, "-filter_complex", layers], clip["frames"], desktop, 21)
    mobile = live["mobile"]
    scale = f"scale={mobile['width']}:{mobile['height']}:flags=lanczos,setsar=1"
    encode(["-i", desktop, "-vf", scale], clip["frames"], phone, 22)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Mortdani 1920×1080 blue-screen MP4")
    args = parser.parse_args()
    originals = json.loads((CLIPS / "index.json").read_text())
    manifest = json.loads((CLIPS / "live/index.json").read_text())
    for name in ("intro", "word", "reply", "line"):
        rebuild(args.source, name, originals[name], manifest[name])
