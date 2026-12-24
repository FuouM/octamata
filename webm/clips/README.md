# Octamata V3.8 · WebM clips

## Live player

The [live manifest](live/hd/index.json) maps each cue to its WebM and a frame in the [preview sheet](live/hd/preview.webp). Play can start with the previews. WebCodecs upgrades up to two clips at a time. The native decoder handles one at a time to limit memory use. Audio drives the clock while the player adapts its frame rate to rendering time. If a clip fails, the same cues continue to animate its preview. A worker cuts Jack and Elmo out of their shots before the score reaches them ([cutouts.ts](../../projects/octamata/video/cutouts.ts)), with the code that the exports use. On a computer, takes of up to 16 MB of RGBA stay ready as finished pictures.

Eight takes use the 1920×1080 Octagon source with the original sky and props. Frame numbers below are zero-based at 30000/1001 fps. The remaining five takes keep the original performance at the original clip size on WebCodecs browsers. Phones use smaller WebMs for the eight larger takes. The native VP9 fallback uses grouped frames.

| Take | Start | Frames | Desktop | Phone |
|---|---:|---:|---:|---:|
| Intro | 432 | 42 | 1280×720 | 768×432 |
| Word | 172 | 25 | 1600×900 | 896×504 |
| Reply | 1002 | 22 | 1600×900 | 896×504 |
| Line | 827 | 36 | 1600×900 | 896×504 |
| Kick | 943 | 12 | 640×360 | 384×216 |
| Percussion | 962 | 9 | 768×432 | 448×252 |
| Count | 1396 | 174 | 768×432 | 480×270 |
| Take | 1283 | 51 | 960×540 | 640×360 |

Run `python webm/refresh.py path/to/Octagon1080p.mp4` with FFmpeg installed to rebuild all playback variants. The earlier blue-screen version remains available via `webm/lead.py` and the [legacy manifest](live/index.json).

### Native VP9 fallback

If the browser cannot use WebCodecs for VP9, the live player reads [grouped WebMs](live/hd/native). Each packet contains nine or sixteen source exposures in row order. The score selects individual cells and still composites the scene live. This trades a larger download for fewer seeks. Run `python webm/pack.py` after replacing any shot to refresh these files and the playback manifest.

## Original editing clips

These 13 clips contain the original moving frames from the 34 JPEG sheets. Each clip uses the frame rate in the plate manifest. Only populated cells are encoded. The count runs for 174 frames. For the original offsets, sheet geometry and playback timing see index.json and the PVE score.

All clips are silent. The PVE project retains the original mix and frame sources for exact seeking. The complete 720p WebM includes the soundtrack and is available from [the player](https://mistermeangreen.github.io/octamata/watch.html).

| Clip | Pixels | Frames | FPS | Alpha |
|---|---:|---:|---:|---|
| [intro](intro.webm) | 1280 × 720 | 42 | 30000/1001 | No |
| [word](word.webm) | 1120 × 630 | 25 | 30000/1001 | No |
| [reply](reply.webm) | 1120 × 630 | 22 | 30000/1001 | No |
| [line](line.webm) | 1280 × 720 | 36 | 30000/1001 | No |
| [kick](kick.webm) | 480 × 270 | 12 | 30000/1001 | No |
| [perc](perc.webm) | 640 × 360 | 9 | 30000/1001 | No |
| [bass](bass.webm) | 640 × 360 | 8 | 30000/1001 | No |
| [wide](wide.webm) | 640 × 360 | 15 | 30000/1001 | No |
| [red](red.webm) | 640 × 360 | 12 | 30000/1001 | No |
| [hat](hat.webm) | 640 × 360 | 6 | 30000/1001 | No |
| [snare](snare.webm) | 320 × 180 | 12 | 14.996 | No |
| [take](take.webm) | 1280 × 720 | 51 | 30000/1001 | No |
| [count](count.webm) | 1152 × 648 | 174 | 30000/1001 | No |
