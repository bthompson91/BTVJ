# BTVJ

Cross-platform VJ software. Control UI on the main display, fullscreen
visuals on a second monitor, sound-reactive, MIDI-mappable, with
Syphon/Spout and NDI outputs.

v0.3 — A/B mixing decks with a crossfader, scenes / cue list with
autopilot, tap BPM, video clips + live camera as deck sources, text
overlays, and recording the mix to WebM. All in the same retro
VHS-player / mixing-desk style as v0.2.

## Run it

```bash
npm install
npm run dev        # Vite dev server + Electron (control window)
```

Packaged builds (Windows `.exe`, macOS `.dmg`, Linux AppImage):

```bash
npm run build      # Vite renderer + Electron main/preload
npm run dist       # build + electron-builder for this OS
npm run dist:win   # Windows installer (run on Windows, or via CI)
npm run dist:mac   # macOS .dmg
npm run dist:linux # Linux AppImage
npm run typecheck  # tsc --noEmit
```

> `npm run dist` on one OS only builds that OS's installer. For all
> three, use the GitHub Actions release workflow (see Releases below).

## Releases

GitHub Actions builds and publishes installers automatically:

- **CI** (`.github/workflows/ci.yml`): on every push to `main` and on pull
  requests — `npm ci`, `npm run typecheck`, `npm run build`. No release.
- **Release** (`.github/workflows/release.yml`): on a push of a `v*` tag,
  or manually from the Actions tab (Run workflow, enter the tag). Builds
  on `macos-latest`, `windows-latest` and `ubuntu-latest` and uploads the
  installers to the GitHub Release for that tag.

To cut a release:

```bash
git tag v0.2.0
git push origin v0.2.0
```

Use the same version as `package.json` — the tag is the release name,
the version in `package.json` is what goes in the installer filenames.

| OS | Artefact | Notes |
|---|---|---|
| macOS | `BTVJ-<version>-arm64.dmg` | Apple Silicon build. **Unsigned** — Gatekeeper will warn; right-click → Open the first time. |
| Windows | `BTVJ Setup <version>.exe` | NSIS installer. **Unsigned** — Windows SmartScreen will warn. |
| Linux | `BTVJ-<version>.AppImage` | `chmod +x` and run. |

No code signing is set up — all three builds are unsigned, by design
for now.

The release workflow builds the `ndi-bridge` Rust helper first
(`cargo build --release`), so packaged apps include it. Locally,
`npm run dist` still works without the helper built — electron-builder
only warns that `crates/ndi-bridge/target/release` doesn't exist and
carries on, and the app reports "not built yet" if you toggle NDI.
To include it in a local build, build it first:

```bash
cargo build --release --manifest-path crates/ndi-bridge/Cargo.toml
```

## Architecture

```
BTVJ (Electron app)
├── Control window (primary display)     src/renderer/App.tsx
│   ├── Decks A/B: shader, video clip or live camera per deck, each
│   │   with its own pedal chain; crossfader + deck levels
│   ├── Preview: mix canvas + a thumbnail canvas per deck
│   ├── Scenes / cue list: save + fire looks, autopilot, MIDI notes
│   ├── Tap BPM: tap clock overrides mic beat; back to audio
│   ├── Text overlay (VHS OSD) + recording the mix to WebM
│   ├── Parameters: speed, hue, scale, brightness, strobe
│   ├── Shader Library panel: Ghost Arcade catalog, search/filter,
│   │   Install to the userData shaders folder
│   ├── Sound reactive: mic -> AnalyserNode -> bass/mid/treble/level/beat
│   └── MIDI: Web MIDI in, MIDI Learn (CC + note-on), saved to localStorage
├── Output window (external display)     same renderer, #output
│   └── Fullscreen, frameless, on the non-primary display if one exists,
│       else primary. Receives both decks + crossfader + overlay from
│       the control window every animation frame, relayed through the
│       main process. Opens clips/camera itself for its own render.
├── Main process                          src/main/main.ts
│   ├── screen.getAllDisplays() — picks external display, creates the
│   │   output window at its bounds, fullscreen.
│   ├── IPC: get-displays / show-output / hide-output /
│   │   toggle-output-fullscreen / visual-state relay.
│   ├── IPC: shaders-list / shaders-load / shaders-install /
│   │   shaders-uninstall / shaders-dir (see below).
│   ├── IPC: pick-video-file (dialog) / save-recording (dialog + write).
│   └── Spawns/manages the ndi-bridge helper (see below).
├── Visuals                               src/renderer/visuals.ts
│   ├── Built-in kaleidoscope plasma shader.
│   ├── ISF shaders: parsed by isf.ts, adapted to WebGL2 ES 3.00,
│   │   compiled at runtime (per-shader program cache, so two decks
│   │   can run two different ISF shaders). Rendered into a per-deck
│   │   scene texture.
│   ├── Video decks: the clip/camera frame is uploaded into the
│   │   deck's scene texture (cover-fit) every frame.
│   ├── Pedalboard post pass (GLSL): each deck's chain runs in order
│   │   on its own scene texture, with a ping-pong feedback texture
│   │   for the delay pedal.
│   └── Mix pass: crossfade between the two post-processed decks
│       (× deck levels) to the canvas.
└── ndi-bridge (Rust helper, separate process)  crates/ndi-bridge/
    └── Takes Syphon (Mac) / Spout (Windows) and pushes NDI over the
        network. Electron spawns it on demand and kills it on quit.
```

### Sound-reactive wiring

- **Bass** (20–150 Hz) → scale pulse + beat detection
- **Treble** (2–12 kHz) → hue shift
- **Overall level** → brightness
- Sensitivity + smoothing sliders in the Sound reactive panel.
- No mic / permission denied: the preview and output keep running
  with a gentle idle pulse instead of going black.

### MIDI

Web MIDI API. Pick an input, click **Learn** on a parameter, then move
a knob/fader — that CC is bound to the parameter and saved to
`localStorage` (`btvj.midiMap`). Moving the knob after that live-adjusts
the parameter. The last MIDI message received is shown in the MIDI panel.
MIDI Learn also works on ISF shader inputs (keyed `isf:<shaderId>:<input>`)
and on pedal knobs and wet/dry (keyed `pedal:<pedalId>:<param>`).
v0.3 adds note-on: hitting a pad/note fires scene targets
(`scene:<id>`, `scene:next`, `scene:prev`, `overlay:toggle`), stored
separately in `localStorage` (`btvj.midiNotes`). CCs can fire those
targets too (value > 0.5 counts as a hit), and the crossfader is
learnable as `crossfade`.

## Ghost Arcade shader library (v0.2)

The **Shader Library** panel in the control window browses the Ghost
Arcade library (100+ effects) live from the catalog at runtime:

- Catalog URL:
  `https://raw.githubusercontent.com/riskcapital/ghost-arcade/main/public/ISF/manifest.json`
  (316 shaders at last check). Shader files download from
  `https://raw.githubusercontent.com/riskcapital/ghost-arcade/main/public/ISF/<file>`.
- Search box + category filter, 60 entries at a time with Show more.
  Each entry shows name, credit, tags/category and an Install button.
  **The catalog provides no thumbnails**, so none are shown.
- **Install** downloads the `.fs` file (HTTPS only, 2 MB limit), validates
  it as an ISF shader, and writes it to the Electron userData folder:
  `<userData>/shaders/<name>.fs` — never into the repo. Installed shaders
  appear in the Shader panel selector and can be uninstalled from there.
- If the catalog can't be fetched (offline, GitHub down), the panel says
  so and offers a Retry button. Links out to
  https://ghostarcade.live/shaders and
  https://github.com/riskcapital/ghost-arcade.
- Installed shader input values persist in `localStorage`
  (`btvj.shaderValues`); the selected shader in `btvj.selectedShader`.

### ISF support and limits

An ISF shader is a GLSL fragment shader with a JSON header in a
`/*{ ... }*/` comment (strict JSON: `CREDIT`, `DESCRIPTION`, `ISFVSN`,
`INPUTS`). Each input becomes a control and a uniform of the same name.
`src/renderer/isf.ts` parses the header and adapts the shader for
WebGL2 ES 3.00: adds `#version 300 es` + precision, declares an
`out vec4`, maps `gl_FragColor` to it, declares `TIME`, `RENDERSIZE`,
`DATE`, `TIMEDELTA`, `FRAMEINDEX`, `PASSINDEX` and `isf_FragNormCoord`,
and strips any existing `#version` / precision / `#ifdef GL_ES` scaffolding.

Supported input types: `float`, `long`, `bool`, `color`, `point2D`,
`event` (a Trigger button), and `audio` (driven by the live audio
analysis instead of a slider — a float input named `bass`/`mid`/
`treble`/`beat`/`level`, or starting with `audio`, is treated this way).

Limits (v0.2):

- **Generator shaders only.** Shaders needing an image input
  (`sampler2D`, `inputImage`) are rejected — BTVJ has no video/image
  input yet.
- **No Shadertoy.** A shader must have `void main()`; `mainImage()`
  shaders are rejected.
- **No multi-pass ISF.** Only the single fragment shader runs; `PASSES`
  are ignored.
- If a shader fails to compile, the error is shown in the Shader panel
  and BTVJ falls back to the built-in kaleidoscope — never a black screen.

### Licensing note

Ghost Arcade shaders are **AGPL-3.0 unless otherwise noted**; community
submissions are MIT/CC0. Credit is shown per shader. **BTVJ does not
bundle any Ghost Arcade shaders** — they are downloaded by the user on
demand into their own userData folder, so the BTVJ repo stays clear of
AGPL-bundled code. No `.fs` files are committed (`.gitignore` blocks
`*.fs`).

## Pedalboard (v0.2)

The visual signal runs through a chain of built-in guitar-pedal
emulations — VHS yellow RCA → pedal → TV. **No real VST/AU access**;
these are built-in emulations, by design.

Signal path: shader output (built-in or ISF) → scene texture →
pedalboard post pass (GLSL, on the GPU, in chain order) → canvas.
The chain applies identically to the preview and the output window,
and to the built-in shader and installed ISF shaders.

| Pedal | What it does to the picture |
|---|---|
| Distortion | Hard tanh soft-clip on colour. Drive = clip amount, Tone blends toward luminance. |
| Overdrive | Gentler tanh clip — warmer and quieter than distortion. |
| Bitcrusher | Quantises colour levels and holds pixels in blocks (sample-rate hold). Bits + Hold grid. |
| Delay | Feedback trails — the picture echoes into itself, from the previous post-processed frame (ping-pong feedback texture). |
| Chorus | Two detuned copies shimmering against the original (LFO-modulated offsets). |
| Flanger | Very short LFO-modulated delay with feedback — jet-plane sweep. |
| Phaser | LFO-swept phase copies + sinusoidal notch washing over the picture. |
| Compressor | Tames loud peaks: brightness compression curve on the picture (GLSL) **and** an envelope follower on the audio levels in JS (threshold / ratio / attack / release), so the compressor also calms the sound-reactive envelopes feeding every shader. |

Each pedal has an enable/bypass toggle, a wet/dry mix slider, and its
knobs as sliders — all MIDI-learnable (targets `pedal:<id>:<param>`
and `pedal:<id>:wet`). Pedals reorder with ↑/↓ buttons, can be added
(max 8) and removed. The chain + knob values persist in `localStorage`
(`btvj.pedalboard`).

Per-pixel work runs on the GPU in the post pass; the only JS-side DSP
is the compressor's envelope follower on the audio levels. The delay
pedal's trails come from the feedback texture, not from JS.

## Retro styling (v0.2)

The whole control UI is styled like late-80s / early-90s hardware —
a VCR + mixing desk — in `src/renderer/styles.css` only (plus class
hooks in `App.tsx`, no logic changes):

- Deck header with blinking REC, SP and HI-FI LEDs; preview wrapped
  as a VCR deck with a VHS OSD (`▶ PLAY`, `SP`, live tape counter)
  and a subtle scanline overlay.
- Parameters panel as mixer channel strips with vertical faders and
  amber seven-segment readouts.
- Bass/mid/treble/level meters as segmented VU bars (green → amber →
  red) with a glowing red BEAT LED.
- Pedalboard as coloured metal stompboxes: cream label strip, round
  footswitch bypass, red LED when engaged, round CSS dial knobs.
- Shader Library rows as VHS tape spines (amber/orange label edge).
- Output buttons as transport keys (▶ show / ■ hide / ⛶ fullscreen).

No webfonts, images or new dependencies — monospace stack only, CSS only.

## A/B decks, scenes, tempo, video, overlays, recording (v0.3)

### Decks + crossfader

Two decks, A and B. Each deck has its own source and its own pedal
chain; the global mixer parameters (speed/hue/scale/brightness/
strobe) are shared. The **crossfader** (0 = A only, 1 = B only, in
the Preview panel, MIDI-learnable as `crossfade`) blends them, and
each deck has its own level slider. The preview shows the mix large
plus a thumbnail of each deck.

A deck's source is one of:

- **Shader** — the built-in kaleidoscope or an installed ISF shader,
  with its inputs as sliders (as in v0.2).
- **Video clip** — pick a local video file (Electron file dialog;
  `.mp4` / `.mov` / `.webm` / `.mkv` / `.avi` / `.m4v`). It loops,
  muted, and runs through the deck's pedals. The output window loads
  the same file path and its clock is nudged towards the control
  window's every ~30 frames, so the two stay roughly in sync.
- **Live camera** — `getUserMedia` video into the deck, also through
  its pedals.

Signal path per deck: source → scene texture → that deck's pedal
post pass → mix pass (crossfade × deck levels) → canvas. Identical
in the preview and the output window.

### Scenes / cue list

A **scene** saves the full look: both decks (source, shader, clip,
pedals), the global parameters, the crossfader position, the ISF
input values and the text overlay. Save the current look with a
name, fire scenes from the list, or step Prev / Next. Scenes persist
in `localStorage` (`btvj.scenes`).

MIDI: each scene has a **Learn** button — hit a pad/note (or move a
knob) to bind it. Prev / Next are learnable the same way
(`scene:prev`, `scene:next`). Notes are stored separately
(`btvj.midiNotes`); a CC over 0.5 also counts as a hit.

### Autopilot

When on, BTVJ advances to the next scene automatically every N bars
(1/2/4/8/16, default 4) at the tap BPM. With no BPM set it uses
4 seconds per bar as a fallback. Off by default.

### Tap BPM

Tap the **TAP** button on the beat — the BPM is the median of the
last few tap intervals. While the tap clock is on, the shader's beat
pulse follows your taps instead of the mic beat detection. **Back
to audio** returns to mic beat detection. No Ableton Link (not
approved for v0.3).

### Text overlays

One overlay line in VHS OSD style over the output and the preview:
editable text, five positions (corners + centre), size slider,
show/hide toggle. The toggle is MIDI-learnable (`overlay:toggle` —
pad/note or CC).

### Recording

**Record mix** captures the preview canvas — the identical mix to
the output window — with `MediaRecorder` and saves a **.webm** file
(VP9/VP8) via a Save dialog in the Electron app (or a download in a
browser tab). A REC indicator + elapsed time show while recording.

Limits, stated honestly:

- **WebM only, not MP4** — Chromium's MediaRecorder has no MP4
  encoder. Convert with ffmpeg afterwards if you need MP4.
- **The whole take is held in memory until you stop**, then written
  in one go — keep takes reasonable.
- Recording the preview canvas (not the output window's canvas) is
  deliberate: it is the same mix, and it works even with no second
  display attached.

### v0.3 limits

- **Video clips** play from the file path, so moving/renaming the
  file breaks a saved deck or scene until you re-pick it. In a plain
  browser tab a clip is an object URL and only works in the control
  window (there is no output window there).
- **Live camera is opened twice** — once by the control window and
  once by the output window. Most systems allow that; if yours does
  not, the output deck stays black on camera and the control preview
  keeps working. Use a clip or a shader for that deck instead.
- **Clip sync is approximate**: the output window nudges its clip
  towards the control clock when it has drifted more than ~0.5 s.
  It is not frame-accurate.
- **Scenes do not store the clip file's contents**, only its path.
- **No Ableton Link, no Art-Net/DMX out, no phone remote** — none of
  those were approved for v0.3.

## What works / what is stubbed

| Feature | v0.2 status |
|---|---|
| Control window + live parameter sliders | Works |
| Preview canvas (GLSL visual) | Works |
| Output window fullscreen on 2nd display, display picker, show/hide/fullscreen toggle | Works (needs 2 displays to see the external pick; falls back to primary) |
| Mic sound-reactive (bass/mid/treble/level/beat) + meters | Works (needs mic permission) |
| MIDI input list, MIDI Learn, CC → parameter, saved mappings, last-message display | Works (needs a MIDI device; Web MIDI). Learn also covers ISF inputs and pedal knobs/wet. |
| Ghost Arcade library browser + Install | Works (needs network to fetch the catalog; offline shows a retry). Catalog provides no thumbnails. |
| ISF loader (float/bool/color/point2D/event/audio inputs) | Works. Verified against real Ghost Arcade shaders (see below). Generator shaders only; no image inputs, no Shadertoy, no multi-pass. |
| Pedalboard (8 pedals, reorder, bypass, wet/dry, MIDI Learn) | Works. GLSL post pass + JS compressor envelope. Now per deck. |
| A/B decks + crossfader (MIDI-learnable) | Works. Two shader/clip/camera decks, per-deck pedals, mix preview + thumbnails. |
| Scenes / cue list + autopilot | Works. Save/fire/prev/next, MIDI note + CC learn, autopilot every N bars at tap BPM. |
| Tap BPM | Works. Median of last taps; overrides mic beat; back to audio. No Ableton Link. |
| Video clips + live camera | Works in code; clip/camera need real files and a real camera to verify (see below). |
| Text overlay | Works. One OSD line, 5 positions, size, MIDI toggle. |
| Recording (WebM) | Works in code; the Save-dialog round trip is not verified in the sandbox (see below). |
| Syphon (Mac) / Spout (Windows) output | **Stub.** Toggle is recorded, does nothing yet. Real output will use `@napolab/texture-bridge` (Electron 40+ shared textures). |
| NDI output | **Stub.** `crates/ndi-bridge` is a Rust program that parses `--syphon-source` / `--ndi-name`, prints a TODO and parks. Electron will spawn it if the binary exists (`cargo build --release -p ndi-bridge`), otherwise it reports “not built yet”. Real sending needs the NDI SDK / `grafton-ndi` plus a Syphon/Spout client. |
| NDI on Linux | SDK send/receive works (x86_64 + ARM64, Ubuntu 20.04+), but there is no official NDI Tools pack, no Syphon/Spout, and discovery needs Avahi. The Linux helper will need raw frames from Electron instead of Syphon/Spout. |
| Full NDI bandwidth | ~100–150 Mbps at 1080p60 — too big for 100M receivers such as CB1 Dicaffeine players. Use 720p30, or NDI-HX (HX send needs the NDI Advanced SDK licence). |

### ISF verification (v0.2, 5 Dec 2026)

Parser + real WebGL2 compile tested under Electron (SwiftShader) with
two real Ghost Arcade shaders downloaded to `/tmp` (not the repo):

- **TrippyMandala.fs** — parsed (4 float inputs: zoom_speed,
  color_speed, chaos_factor, symmetry), compiled and rendered.
- **StarDrift.fs** — parsed (3 float inputs: speed, density,
  brightness), compiled and rendered.
- Both also rendered with **all 8 pedals enabled**, and the built-in
  shader rendered with all 8 pedals (2 frames each, exercising the
  delay feedback texture).
- Negative tests: no-header file, Shadertoy `mainImage()` shader, and
  image-input shader are all rejected by the parser.

## Project layout

```
btvj/
├── package.json            # scripts, electron-builder config (win/mac/linux)
├── vite.config.ts          # renderer build -> dist/renderer
├── scripts/
│   ├── build-main.mjs      # esbuild: main + preload -> dist/main, dist/preload
│   └── dev.mjs             # Vite dev server + Electron
├── src/
│   ├── main/main.ts        # windows, displays, IPC, NDI spawn stub, shader IPC
│   ├── main/ndiBridge.ts   # find/spawn/kill the ndi-bridge binary
│   ├── preload/preload.ts  # contextBridge: window.btvj
│   └── renderer/           # React control UI + output view
│       ├── App.tsx         # control + output views, decks, scenes, wiring
│       ├── visuals.ts      # WebGL2 shaders, video decks, pedal post, mix pass
│       ├── isf.ts          # ISF parser + WebGL2 ES 3.00 adapter
│       ├── pedals.ts       # pedal defs, knobs, JS compressor envelope
│       ├── decks.ts        # deck configs, scenes, overlay, persistence
│       ├── tempo.ts        # tap BPM clock
│       ├── video.ts        # clip/camera video elements per deck
│       ├── recording.ts    # MediaRecorder mix capture -> .webm
│       ├── shaderLibrary.ts# Ghost Arcade catalog fetch
│       ├── audio.ts        # mic AnalyserNode hook
│       └── midi.ts         # Web MIDI + MIDI Learn (CC + note-on) hook
└── crates/ndi-bridge/      # Rust helper stub (Cargo.toml, src/main.rs)
```
