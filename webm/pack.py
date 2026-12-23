"""Pack VP9 contact sheets for native WebM browsers without a VP9 VideoDecoder."""
import json
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parent / "clips"
dest = root / "live/native"
dest.mkdir(exist_ok=True)
manifest = root / "live/index.json"
entries = json.loads(manifest.read_text())
for name, clip in entries.items():
    width = dict(intro=576, word=640, reply=640, line=640, count=320, take=480,
                 kick=160, snare=160, red=160, wide=256).get(name, 192)
    height = width * 9 // 16
    # Each packet holds consecutive exposures in row order. The last has padding.
    cols, rows = (3, 3) if width > 480 else (4, 4)
    file = dest / (name + ".webm")
    subprocess.run([
        "ffmpeg", "-loglevel", "error", "-y", "-filter_threads", "2", "-threads", "2",
        "-i", root / clip["file"], "-an", "-vf",
        f"scale={width}:{height}:flags=lanczos,setsar=1,tile={cols}x{rows}:nb_frames={cols*rows}",
        "-pix_fmt", "yuv420p", "-c:v", "libvpx-vp9", "-g", "1", "-auto-alt-ref", "0",
        "-deadline", "realtime", "-cpu-used", "5", "-row-mt", "1", "-threads", "3",
        "-crf", "25", "-b:v", "0", file,
    ], check=True)
    clip["native"] = dict(file=file.relative_to(root).as_posix(), width=width, height=height,
                          cols=cols, rows=rows)
    print(name, file.stat().st_size, flush=True)
manifest.write_text(json.dumps(entries, separators=(",", ":")) + "\n")
