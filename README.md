# [VVMV] Octamata (GPT-6.3 Astra)

[Live WebGL](https://mistermeangreen.github.io/octamata/?project=octamata&playback=live) · [Source clips](webm/clips) · [Watch WebM](https://mistermeangreen.github.io/octamata/watch.html)

The live WebGL player starts with a preview of every shot and upgrades each take from WebM in the background. Audio keeps playing through scene changes and seeks. The renderer skips frames when it falls behind. Phones default to 960×540. [Live clip details](webm/clips/README.md) · [Watch WebM](https://mistermeangreen.github.io/octamata/watch.html) plays a 720p60 render of the same arrangement.

| Video | Live in your browser | Audio |
|---|---|---|
| Octamata · 八又 | [Play](https://mistermeangreen.github.io/octamata/?project=octamata) | [Shibamata Live project and WAV](https://mistermeangreen.github.io/octamata/pae/) |

[![Octamata · Part 14](projects/octamata/site/thumbnail.jpg)](https://mistermeangreen.github.io/octamata/?project=octamata)

## Shibamata relay · Part 14

- **Track** — 2gou, Shibamata (柴又). Jack Black and Elmo at 192 BPM, 22.5 seconds.
- **Picture** — MisterMeanGreen with GPT-6.3 Astra. V3.8 runs for 1,350 frames at 1080p60. The final sentence stays wide.
- **Architecture** — [One continuous TypeScript scene](projects/octamata/video/scenes/relay.ts) reads [sample-level cues](projects/octamata/video/assets/score.json) for the voices, drums, bass and shakers. [Treatment](projects/octamata/video/treatment.md) · [Making of](NOTES.md)
- **Tools** — [Probable Video Editor](https://github.com/FuouM/probable-video-editor) and [Lyric-Sync](https://github.com/FuouM/Lyric-Sync). See [setup and licenses](SETUP.md).

## Audio project

[Download the PAE session](https://mistermeangreen.github.io/octamata/pae/) or [download the 24-bit stereo WAV](https://github.com/MisterMeanGreen/octamata/raw/refs/heads/main/pae/Shibamata_Live.wav). The [unpacked project](pae/Shibamata_Live) includes audio.json and 28 WAV assets. From a clean checkout, run `python pae/pack.py` once to recreate `pae/Shibamata_Live.pae.zip` for Probable Audio Editor.

The [Live render](pae/Shibamata_Live.wav) and [V3.8 video master](projects/octamata/user_input/octamata_bgm.wav) are distinct mixes of the same 18 bars. The browser player uses the video master. The Live session supplies the edit timings.

## Web player

After [setup](SETUP.md), run `bun run site:build` and `bun run site:preview` from the root. Open [Octamata locally](http://localhost:4173/?project=octamata). Use Space for playback and the number keys to seek. Touch devices use native media audio and desktops use Web Audio.

After changing the project assets, run `bun run site:data octamata` before building. Run `bun run site:publish-files` to include the PAE downloads in the static build. Serve `out/site/` from the root of the gh-pages branch.

The engine licenses cover their respective code. Recordings, music and footage remain the property of their rights holders.
