# Reopen Octamata V3.8

Unpack this revision into its own folder. Use a short writable folder when unpacking on Windows. Keep Lyric-Sync in the repository root.

## First run

Install Bun 1.5.0, Git, a WebGL2-capable Chrome and FFmpeg with ffprobe, libx264 and AAC on PATH. The first install needs network access for dependencies from the npm registry and public GitHub projects. The prepared song already includes its audio analysis and timing. You can skip model downloads.

On Windows with an NVIDIA card, the reviewed render used Direct3D 11. In PowerShell set this for the session before launching PVE.

```powershell
$env:PVE_ANGLE = 'd3d11'
```

Run the following from the unpacked folder in PowerShell or a POSIX shell. The link command registers this Lyric-Sync build with Bun under the name lyricsync. If you have another project linked under that name, use a separate Bun installation directory.

```sh
cd Lyric-Sync
bun install --frozen-lockfile
cd packages/lyricsync
bun run build
bun link
cd ../../..
bun install --frozen-lockfile
bun run pve doctor --encoder x264
bun run pve check -p octamata
bun run pve outline -p octamata
```

If Chrome discovery fails, set the PVE_CHROME environment variable to the browser executable and repeat the doctor command.

## Edit and preview

From the root, run the following commands. Open [the local studio](http://localhost:5173/?project=octamata) in Chrome. Press Space to play. If Vite selects another port, use that port in the link. Press Ctrl+C in the terminal to stop the preview.

```sh
cd app
bun x --bun vite
```

Open projects/octamata/video/video.json for the cut list. Edit TypeScript in video/scenes and replace media under video/assets. The song timing is stored in generated and user_input relative to the project folder. The drawing API is described in docs/ENGINE.md.

## Render

From the repository root, check the frames around the first “gon” and preview the rest of the arrangement. Allow several GB for intermediate segments.

```sh
bun run pve still -p octamata 1.55 1.5667 6.5 11.25 12.25 16.1 17.25 18.5 20.15 20.5 22.2 --sheet proof-v31.png
bun run pve render -p octamata --name v31 --workers 2 --segment-codec x264 --encoder x264 --quality 16 --preset fast
bun run pve verify-export -p octamata --input projects/octamata/out/render/v31/octamata-v31.mp4
```

The movie is in `projects/octamata/out/render/v31/`. Pick another `--name` for a new revision and change the verification path to match.

## Source versions

- [Probable Video Editor](https://github.com/FuouM/probable-video-editor/tree/dda34e2027cbe79fa3967d8f151c25567a3507ed) includes its MIT license in LICENSE.
- [Lyric-Sync](https://github.com/FuouM/Lyric-Sync/tree/43057bdbc81e20911530f9a65ab221410a555038) includes its Apache 2.0 license in Lyric-Sync/LICENSE.
- The source selection keeps the runtime and lockfiles. It omits other songs, development tests, model data, source files for unused variable fonts, caches and installed dependencies. For a new song requiring vocal alignment, use the full upstream Lyric-Sync distribution. Third-party licenses apply to their respective components.
