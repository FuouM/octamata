# Octamata V3.8

**Shibamata relay · Part 14 · MisterMeanGreen**  
1920 × 1080 · 60 fps · 1,350 frames · 192 BPM · 22.5 seconds

Follow [SETUP.md](SETUP.md) to reopen the edit in PVE. The [timeline](projects/octamata/video/video.json) contains one continuous clip. Each instrument has its own timing in the [score](projects/octamata/video/assets/score.json). The [performance code](projects/octamata/video/scenes/relay.ts) combines these parts into a single picture and controls the placement, movement and flips. The song, timings and source frames are included.

## Following one gesture through the edit

At 15.94 seconds, watch the rim of the stop sign. As Jack counts, the center window shrinks into the prop and follows the hand. The tracked corners come from [sign.json](projects/octamata/video/assets/sign.json). Each point is measured on a 1280 × 720 canvas. Scaling the entire composition by 1.5 puts the rim and the inset in the same place in the 1080p export. At 21.25 seconds the other windows disappear and the actual sign returns for the last bar.

## Refreshing the footage

The HD pass replaces eight takes from the supplied `Octagon1080p.mp4`. The first four cover the opening and dialogue. Kick and percussion supply short accents. Count and take cover the moving sign and the handoff at the end. Five other takes keep their existing source frames because their performances differ. Matching the first exposure of each take lets the score keep the original flips, rests and zooms.

The [clip table](webm/clips/README.md) lists source offsets and desktop and phone dimensions. To regenerate the live assets, run `python webm/refresh.py path/to/Octagon1080p.mp4` from the repository root. The [manifest](webm/clips/live/hd/index.json) pairs each of the 424 exposures with a preview. The studio sheets are still available for editing.

## Playback and the 60 fps master

The [live player](https://mistermeangreen.github.io/octamata/?project=octamata&playback=live) can draw every cue from a small preview sheet while the WebMs arrive. If the renderer falls behind, it skips draws and uses the audio position for the next picture. A seek to 18 seconds is a useful test. The sign should follow the hand even on previews. As the sharper takes arrive, the player rebuilds the affected cutouts and halftone portraits. WebCodecs can decode two takes concurrently. Native VP9 decodes one grouped clip at a time to reduce memory pressure.

The 1080p60 MP4 draws all 1,350 frames directly from the updated scene with the V3.8 stereo master. The [video-only WebM](https://mistermeangreen.github.io/octamata/watch.html) uses 720p60. Both run for 22.5 seconds. The separate [Shibamata Live session](pae/Shibamata_Live) supplies edit timing and has its own mix.

## The cut

Listen for the snare on the last syllable of “octagon.” Jack turns on “gon” and breaks through the top of the frame against expanding red and cream octagons. Inside the moving sign the rings use one scale factor for both axes and clip to the rim. He holds that look until the answer. The conversation keeps Jack and Elmo on their original sides, including when the camera moves in for the last word. The first three sentences zoom in on Jack at the end. The last one holds the wide shot of Jack and Elmo. Track 19 keeps the picture going through the gaps in track 18 without firing a new accent.

Each instrument stays visible from its first attack until the stop at 21.25 seconds. A short hit plays the source at its recorded speed, then holds the last frame in the same direction while the picture settles. The next note restarts the sample. The shaker enters later at 11.25 seconds and plays without gaps.

- The opening shout takes the center. The slide answers from both sides. The background uses four portraits taken from the Jack footage, printed in halftone against turning rays and octagons. From 6.25 to 11.25 seconds the diagonal rows of portraits from V2 travel in opposite directions. The background portraits sway gently with the blue section’s rhythm and brighten slightly on the snare.
- The two high voices sit on the upper corners. Their 155 notes share 80 attacks. The left portrait follows 75 notes and the right follows 80. The left holds its sampled pose on lower-only notes. At 10.00 and 11.25 seconds it mirrors that held pose on the lower voice’s attack, keeping the pair moving together through the phrase. The score preserves the independent audio events. This visual accent lives in the chord drawing code in relay.ts. The doubled backing voices come in from the left and the snare answers on the right.
- The bass plays in the middle of the bottom row, between the two Elmos. The kicks face in opposite directions, and the hi-hat flips above the lead while its frame stays centered.
- The two shakers turn in opposite directions inside their windows. Each hit switches the footage horizontally. The angle keeps moving between hits. The 7.92-semitone rise lifts both windows during the count.
- Jack’s hand leads the eye around the eight sides of the sign. The lead shrinks into the prop, the other players move out of its way and the same “gon” accent plays inside it. Jack’s turn toward the camera takes the lead back out. The last bar gives the real stop sign back to Elmo and Jack.

For a quick timing check, follow the hi-hat from frame 84 to frame 103. Its four-frame hit ends at frame 88 and the picture stays up through frame 102. Bring the audio back for the first shaker entry, then listen for the snare under each “gon.”

The editing references were [CH FR on flipping by note and animating the contents of a frame](https://resample.works/posts/abnormal-techniques/), [ミルタンク on showing multiple musical parts](https://note.com/mil_tank/n/n154b179c2819) and [MMaker on using REAPER positions for video timing](https://www.youtube.com/watch?v=R1wyYDSB7nU).

## Sound and picture

The [master](projects/octamata/user_input/octamata_bgm.wav) is the unmodified 44.1 kHz, 24-bit stereo WAV. The export uses an AAC encode of that mix. Keep both the pickup and the last bar. The selected 18 bars run from 283.750 to 306.250 seconds in REAPER. The local S and E markers are at 1.250 and 21.250 seconds.

[events.json](projects/octamata/video/assets/events.json) contains 816 audible REAPER items, including the backing track, and 61 zero-gain items. The timing for each cut includes the source offset, rate, pitch and duration.

| REAPER track | Part |
| --- | --- |
| 5–6 | Opening shout and slide |
| 7–10 | Closed hi-hat, percussion, snare and kick |
| 11–13 | Bass and Elmo's doubled voice |
| 14–17 | Chords and wide backing voices |
| 18 | Jack and Elmo's 108 sentence edits |
| 19 | Muted picture cues |
| 20 | Backing music |

The [original Shibamata](https://www.youtube.com/watch?v=FIw-HUP7XK0) and three supplied reference videos informed the arrangement. The project uses the supplied clips for its source footage.

## Rebuilding the picture score from PAE

You can edit and render the picture without installing PAE. The score records PAE clip starts and ends in samples, and stores a separate `flip` decision for each attack. At 44,100 Hz and 60 fps, one video frame lasts 735 samples. Round each onset to the nearest frame and keep the end frame exclusive for audio timing. The picture can hold through a rest while waiting for the next attack. Frames start at zero.

To check the first “gon,” step from frame 93 to 94. The vocal on track 18 shares that onset with the snare on track 9. The `audit.gonFrames` list gives all twelve occurrences. Check the shaker against track 8. Its attacks are four, five or six frames apart, so a fixed frame interval will drift.

To regenerate the score, run `python pae/pack.py` once from the repository root and run this command there with Python 3.10 or newer.

```sh
python tools/score_v3.py pae/Shibamata_Live.pae.zip projects/octamata/video/assets/events.json work/score.json
```

Compare `work/score.json` with the included score before replacing it. The [converter](tools/score_v3.py) expects the supplied session and its corresponding REAPER picture cues.

## Editing the source frames

The [source sheets](projects/octamata/video/assets) contain preselected frames. [plates.json](projects/octamata/video/assets/plates.json) gives the trim and dimensions of each selection. Letterbox removal on the standard-definition footage is baked into these JPEGs. [sign.json](projects/octamata/video/assets/sign.json) stores the tracked position, size and angle of the sign in 1280 × 720 coordinates.

The optional commands below rebuild the original REAPER item list and the underlying frame sheets. Preserve the V3.8 timing and motion files when changing footage. Use Python 3, Node.js 20 or newer and FFmpeg with ffprobe on PATH. Extract shibamata.7z so that the REAPER project is at `src/shibamata/shibamata.rpp` relative to this README. Run these from the unpacked folder and inspect the rebuilt sheets in `work/rebuilt` before swapping them into the project.

```sh
python tools/timing_export.py
node tools/plates.mjs src work/rebuilt work/events.json
```
