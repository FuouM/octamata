# Octamata V3.8 · WebM clips

## Live player

The [playback manifest](live/index.json) lists the WebM files and the time by which each take must be ready. The player fetches up to four clips at once and decodes one at a time. The audio mix and cue positions are unchanged.

Mortdani’s 1920×1080 blue-screen footage supplies Jack’s lead. The key retains the cloudy sky of each original shot. The score still controls the flips, zooms, syllables and cutouts. On browsers with planar WebCodecs output, the player keeps the HD shots in I420 and draws only the selected exposure to a canvas. Other browsers use smaller frame sheets.

| Take | First source frame (zero-based) | Frames | Desktop | Phone |
|---|---:|---:|---:|---:|
| [Intro](live/intro.webm) | 431 | 42 | 1280×720 | 768×432 |
| [Word](live/word.webm) | 171 | 25 | 1600×900 | 896×504 |
| [Reply](live/reply.webm) | 1001 | 22 | 1600×900 | 896×504 |
| [Line](live/line.webm) | 826 | 36 | 1600×900 | 896×504 |

To regenerate the four pairs, run `python webm/lead.py path/to/bluescreen.mp4` from the repository root with FFmpeg installed. The supplied source runs at 30000/1001 fps. Its frames start one exposure earlier than the plate offsets. Both inputs share a 30,000 tick clock during compositing.

### Native VP9 fallback

If the browser cannot use WebCodecs for VP9, the live player reads [grouped WebMs](live/native). Each packet contains nine or sixteen source exposures in row order. The score selects individual cells and still composites the scene live. This trades a larger download for fewer seeks. Run `python webm/pack.py` after replacing any shot to refresh these files and the playback manifest.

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
