"""Rebuild Octamata V3's PVE cue sheet from the Live PAE session and RPP cuts.

Usage: python score_v3.py Shibamata_Live.pae.zip events.json score.json
All video frame numbers start at zero. Ends are exclusive. No plug-ins needed.
"""
import argparse
from collections import Counter
from itertools import pairwise
import json
import math
from pathlib import Path, PureWindowsPath
import re
from zipfile import ZipFile

HZ, FPS = 44100, 60
STEP = HZ // FPS
N = 992250
GON = 6.211043104
NUMERIC = "track t d off rate pitch gain pan abs item frame fadeIn fadeOut srcFrame originalDuration originalOff".split()


def require(condition, label):
    if not condition:
        raise ValueError(f"Unexpected source data at {label}")


def frame(sample):
    # 735 is odd. There are no exact half-frame ties on the PAE sample clock.
    return (sample + STEP // 2) // STEP


def build(pae, ref):
    require(pae["sampleRate"] == HZ and pae["endFrame"] == N, "session length")
    require(pae["tempo"][0]["bpm"] == ref["bpm"] == 192 and ref["duration"] == 22.5, "tempo")
    markers = {p["id"]: p["frame"] for p in pae["markers"]}
    require(markers == {"S": 55125, "E": 937125}, "S and E")
    strips = {s["id"]: s for s in pae["tracks"]}
    require(strips["t1"]["mute"] and strips["t2"]["mute"], "muted guides")
    require(len(pae["events"]) == 878 and len(ref["events"]) == 816 and len(ref["visualOnly"]) == 61, "selection")
    require(sum(p["track"] == "t1" for p in pae["events"]) == 1, "School guide")
    lanes = {}
    ids = set()
    counts = {}
    errors = []
    for lane in range(5, 21):
        key = f"t{lane}"
        live = sorted((x for x in pae["events"] if x["track"] == key), key=lambda x: x["atFrame"])
        cues = sorted((x for x in ref["events"] + ref["visualOnly"] if x["track"] == lane), key=lambda x: x["t"])
        require(len(live) == len(cues) > 0, key)
        result = lanes[lane] = []
        for i, (clip, cue) in enumerate(zip(live, cues)):
            tag = f"{key} event {i}"
            start = clip["atFrame"]
            stop = start + clip["lengthFrames"]
            require(type(start) is int and type(stop) is int and 0 <= start < stop <= N, tag)
            muted = bool(clip.get("muted") or strips[key].get("mute"))
            require(muted == (cue["gain"] == 0) and clip.get("pan", 0) == cue["pan"], tag + " mix")
            if not muted:
                require(abs(clip["gainDb"] - 20 * math.log10(cue["gain"])) < 1e-6, tag + " gain")
            require(abs(start - HZ * cue["t"]) <= .50001, tag + " start")
            require(abs(stop - HZ * (cue["t"] + cue["d"])) <= .50001, tag + " end")
            require(frame(start) == cue["frame"] and frame(stop) > frame(start), tag + " video clock")
            require(not result or result[-1]["sample"] < start, tag + " unison")
            require(clip["id"] not in ids and re.fullmatch(r"r\d+_\d+_\d+", clip["id"]), tag + " id")
            ids.add(clip["id"])
            origin = clip["provenance"]
            item, offset, rate, pitch = origin["ref"].split(" | ")
            require(item == f"RPP {cue['item']}" and origin["lane"] == lane, tag + " take")
            require(PureWindowsPath(origin["sample"]).name == PureWindowsPath(ref["sources"][cue["src"]]).name,
                    tag + " source")
            require(abs(float(offset.removesuffix("s")) - cue["off"]) < 1e-8, tag + " offset")
            require(abs(float(rate.removesuffix("x")) - cue["rate"]) < 1e-8, tag + " rate")
            require(abs(float(pitch.removesuffix(" st")) - cue["pitch"]) < 1e-8, tag + " pitch")

            # Whitelist only numeric take properties and short symbolic keys. No
            # source paths, file names, track labels, or raw provenance strings.
            row = {k: cue[k] for k in NUMERIC if k in cue}
            require(all(type(v) in (int, float) and math.isfinite(v) for v in row.values()), tag + " fields")
            for k in ("role", "src"):
                require(re.fullmatch("[a-zA-Z0-9_]+", cue[k]), tag + " role")
                row[k] = cue[k]
            row.update(id=clip["id"], i=i, sample=start, endSample=stop, t=start/HZ,
                       d=(stop-start)/HZ, frame=frame(start), endFrame=frame(stop), muted=muted,
                       flip=7 <= lane <= 17 and (bool(i % 2) != (lane in (13, 17))))
            result.append(row)
            errors.append(abs(frame(start)*STEP - start))
        counts[lane] = {"role": result[0]["role"], "items": len(result),
                        "muted": sum(x["muted"] for x in result)}

    # Each voice changes direction on its own attacks, even after a solo.
    chord = lanes[14] + lanes[15]
    for lane in [14,15]:
        for i,c in enumerate(lanes[lane]):
            c["flip"] = i%2 == 0
    midi = pae["guides"][0]["events"]
    guide = Counter((math.floor(n["beat"]["num"] * 60 * FPS / (n["beat"]["den"] * 192) + .5),
                     n["midi"]) for n in midi)
    require(guide == Counter((x["frame"], round(x["pitch"] + 79.8)) for x in chord), "MIDI chords")
    for left, right in [(12, 13), (16, 17)]:
        require([x["sample"] for x in lanes[left]] == [x["sample"] for x in lanes[right]], "doubled notes")
    snares = {x["sample"] for x in lanes[9]}
    for c in lanes[18]:
        c["flip"] = abs(c["off"] - GON) < 1e-8
        require(not c["flip"] or c["sample"] in snares, "gon and snare")
    gon = [c["frame"] for c in lanes[18] if c["flip"]]
    require(len(gon) == 12, "gon count")
    perc = lanes[8]
    require(all(a["endSample"] == b["sample"] for a, b in pairwise(perc)), "shaker continuity")
    rise = next(env for env in strips["t8"]["automation"] if env["target"] == "effects.rise.semitones")
    points = [[p["frame"], p["value"]] for p in rise["points"]]
    require(points == [[0, 0], [799313, 0], [937125, 7.92]], "rise automation")
    silent = sum(x["muted"] for x in counts.values())
    require(len(ids) == 877 and silent == 61, "cue count")
    return {
        "sampleRate": HZ, "fps": FPS, "samplesPerFrame": STEP, "endSample": N, "endFrame": frame(N),
        "markerSamples": markers, "bpm": 192, "tracks": lanes, "rise": points, "trackMap": counts,
        "audit": {"active": len(ids)-silent, "pictureOnly": silent, "chordGuideNotes": len(midi),
                  "gonFrames": gon, "maxOnsetErrorSamples": max(errors),
                  "shakerIntervalFrames": dict(Counter(b["frame"]-a["frame"] for a,b in pairwise(perc)))},
        "provenance": {"clock": "PAE Live audio.json in samples, rounded to the nearest 60 fps frame",
                       "takes": "REAPER events.json source offsets, pitch, rate, gain and fades",
                       "flip": "PVE direction per attack. Hold gon until the next answer."}
    }


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pae", type=Path)
    cli.add_argument("events", type=Path)
    cli.add_argument("score", type=Path)
    args = cli.parse_args()
    require(args.score.resolve() not in (args.pae.resolve(), args.events.resolve()), "output path")
    with ZipFile(args.pae) as z:
        session = json.loads(z.read("audio.json"))
    score = build(session, json.loads(args.events.read_text(encoding="utf8")))
    data = json.dumps(score, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    args.score.parent.mkdir(exist_ok=True, parents=True)
    args.score.write_text(data, encoding="utf8")
    print(json.dumps(score["audit"], indent=2))


if __name__ == "__main__":
    main()
