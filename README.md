# BTVJ

Cross-platform VJ software. Control UI on the main display, fullscreen
visuals on a second monitor, sound-reactive, MIDI-mappable, with
Syphon/Spout and NDI outputs.

v0.5 — projection mapping, all four phases: corner pinning with a
real GLSL homography warp, multiple surfaces, shape + luma + deck
masks (plus a Mask pedal in the chain), tape-deck mapping library,
and the quirky warp modes (worn-tape wobble, CRT curl, MIDI-mappable
warp, beat-warp), edge blending, test patterns, wireframe preview
and per-surface brightness/gamma. See "Projection mapping (v0.5)".
v0.4.2 — retargets the control UI to 1920×1080 as the primary size:
bigger preview, larger hit targets and type, and everything visible
at 1080p with no internal scrolling. 1280×720 still fits (bottom row
whole, internal panel scroll as in v0.4.1).
v0.4.1 — fixes the 16:9 fit at 1280×720 (the bottom row clipped in
v0.4) and restyles the hardware look to Brendan's reference photos:
Sony PVM CRT, Sony Betacam VTR, Realistic + Yamaha EM-150 II mixers,
a wood-sided Yamaha console, and a Boss pedal grid. Overdrive is
Tube Screamer green, Phaser is purple.
v0.4 — a Settings screen for configure-once things, a control UI
laid out to fit a 16:9 screen, properly skeuomorphic hardware
styling, and nine video FX pedals in the same pedalboard chain.
v0.3 — A/B mixing decks with a crossfader, scenes / cue list with
autopilot, tap BPM, video clips + live camera as deck sources, text
overlays, and recording the mix to WebM.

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

### Video FX pedals (v0.4)

Same chain, same UI — add / bypass / wet-dry / knobs / MIDI Learn /
persist, per deck, preview and output. Each carries a **VIDEO FX**
tag on its label so the board reads as two kinds of pedal in one
chain. All nine are GLSL in the same post pass.

| Pedal | What it does to the picture |
|---|---|
| VHS Tracking | Worn-tape tracking: per-row horizontal jitter, dropout bands that go to noise, and tape noise. Jitter / Dropout / Noise. |
| Chromatic Aberration | Pulls the red and blue channels apart horizontally. Amount. |
| Blur | Soft 9-tap box blur. Amount = radius in pixels. |
| Pixelate | Blocks the picture into chunky pixels. Block size. |
| Posterize | Flattens colours into a few flat levels. Levels. |
| Invert | Flips the colours (1 − colour). Amount; wet/dry gives a partial invert. |
| Vignette | Darkens the corners, like an old lens. Amount. |
| Scanlines / CRT | CRT scanlines, a touch of barrel curve and flicker. Scanlines / Curve / Flicker. |
| Hue / Saturation | Rotates the hue (YIQ matrix) and boosts or cuts saturation. Hue shift / Saturation. |

The chain still holds **max 8 pedals per deck** (the post shader has
8 uniform slots) — now there are 18 pedal types to choose from, 8
audio DSP + 10 video FX, in any order, mixed freely.

Each pedal has an enable/bypass toggle, a wet/dry mix slider, and its
knobs as sliders — all MIDI-learnable (targets `pedal:<id>:<param>`
and `pedal:<id>:wet`). Pedals reorder with ↑/↓ buttons, can be added
(max 8) and removed. The chain + knob values persist in `localStorage`
(`btvj.pedalboard`).

Per-pixel work runs on the GPU in the post pass; the only JS-side DSP
is the compressor's envelope follower on the audio levels. The delay
pedal's trails come from the feedback texture, not from JS.

## Retro styling (v0.2, skeuomorphic in v0.4)

The whole control UI is styled like late-80s / early-90s hardware —
a VCR + mixing desk — in `src/renderer/styles.css` only (plus class
hooks in `App.tsx`, no logic changes). v0.4 rewrote the theme
properly **skeuomorphic** (the v0.2 look was too flat): every control
is a physical object, built from CSS gradients and shadows only:

- **Materials:** brushed metal panels (fine vertical gradient lines),
  textured black plastic (crosshatch), rubberised fader caps with
  grip lines, glass over the VU meters and seven-seg displays
  (diagonal shine), metal screws in every panel corner.
- **Depth:** bevelled edges (light top, dark bottom), inset + drop
  shadows, highlights on top faces, buttons that sink when pressed.
- **Knobs:** round 3D dials with a ridged edge and a pointer line
  (the range slider stays underneath, so MIDI Learn is untouched).
- **Faders:** a real rail/groove with a chunky rubber cap sitting in it.
- **LEDs:** glowing domes with a halo, not flat dots.
- **Pedals:** coloured metal stompbox enclosures with a folded edge,
  cream label plate, and a big round metal footswitch that depresses.
- **VCR deck:** front faceplate with a tape slot, display window with
  glass reflection, chunky transport keys, VHS OSD (`▶ PLAY`, `SP`,
  live tape counter) and a scanline overlay on the preview.
- Shader Library rows as VHS tape spines (amber/orange label edge).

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

## Settings screen + 16:9 layout (v0.4)

### Settings screen

⚙ **Settings** in the header opens a dedicated Settings screen;
**← Back to performance** (header or top of the screen) returns in
one click. Both views stay mounted, so the show never stops behind
Settings — the preview, output and audio keep running while you
change a setting, and changes take effect immediately.

What moved to Settings (and what stayed on the performance screen):

| Moved to Settings | Stayed on performance |
|---|---|
| Output display picker, Show/Hide output, Toggle fullscreen, output state | Preview + mix, deck thumbnails, crossfader |
| Syphon/Spout toggle, NDI start/stop + status | A/B decks, per-deck pedalboards |
| Mic on/off, audio input device, sensitivity, smoothing | Mixer parameters (vertical faders) |
| MIDI input device, last MIDI message, clear-all-mappings | Scenes / cue list, autopilot, tap BPM |
| Camera device selection | Text overlay text/position/size/show |
| Ghost Arcade library browser, installed-shader list + uninstall, shaders folder location | ● Record mix button (+ elapsed) |
| Recording format note (.webm, Save dialog) | VU meters + BEAT |

Settings persist: audio sensitivity/smoothing and the audio/camera
device choices are saved to `localStorage` and restored on launch.
Changing the audio input restarts the mic on the new device at once;
changing the camera takes effect the next time a camera deck starts
(a running deck keeps its camera until it restarts). MIDI mappings
are cleared all at once from Settings; individual bindings are still
cleared from the Learn buttons on the performance screen.

### 16:9 layout

The control window defaults to 1920×1080 (clamped to the display —
a 1280×720 screen gets a 1280×720 window) and the whole performance
view fits a 16:9 window without page scrolling, at 1920×1080 and at
1280×720. `.app` is `100vw × 100vh`; the performance view is a
12-column grid with rows `1fr / 0.5fr / 0.9fr` at 720p, and
`1fr / 0.42fr / 0.72fr` at 1080p (v0.4.2 — the preview is 640px
wide at 1080p, 320px at 720p, and the meters + Record sit in one
foot row at 1080p so nothing scrolls internally there):

```
header (fixed height)
┌───────────────────────┬───────────────────────────────┐
│ Preview + mix         │ Decks A/B (scrolls inside)    │
│ (rows 1-2, cols 1-5)  ├───────────────────────────────┤
│                       │ Scenes / cue list (scrolls)   │
├──────────┬────────────┼───────────────┬───────────────┤
│ Mixer    │ Tap BPM    │ Text overlay  │  (row 3)      │
└──────────┴────────────┴───────────────┴───────────────┘
```

Panels shrink and scroll internally (vertical faders clamp to the
row height) but never push the page taller than the viewport. Below
900 px wide the grid stacks vertically instead (small windows /
browser tabs). The Settings screen uses the same 100vh chassis: an
intro row, then library + sound, MIDI + camera, and output across
three equal rows, each panel scrolling internally.

### v0.4 limits

- The Settings screen is a view switch inside the control window,
  not a separate window — it covers the performance view while open
  (the visuals keep running behind it).
- Camera device changes need a camera-deck restart to take effect.
- The chain is still max 8 pedals per deck (post-shader uniform
  slots), now 18 types to choose from.

## Projection mapping (v0.5)

Keep it quirky, not a Resolume clone — the mapping is built out of
BTVJ's own hardware language (tapes, pedals, VHS, PVM) instead of a
CAD-style mapper.

### How the warp works

The mix is rendered into an offscreen texture, then each enabled
mapping surface draws that texture through a **homography** — a 3×3
matrix mapping the unit square onto the surface's four corners,
computed in `src/renderer/mapping.ts` (direct linear transform) and
inverted per fragment in the GLSL map pass (`visuals.ts`, `MAP_FRAG`;
GLSL ES 3.00 has `inverse(mat3)`). Masks, CRT curl, edge blend,
brightness/gamma and the test pattern all run in that same pass, per
surface. The preview and the output window run the identical path,
so what you pin is what the projector shows.

### Phase 1 — mapping core

- **Corner pinning:** ◈ **Map** in the header turns on Map mode — the
  preview shows the warp wireframe and draggable corner handles
  (TL/TR/BR/BL). Drag a handle, or select a corner and nudge with the
  arrow keys (Shift = coarse). Corner select is MIDI-learnable
  (`map:select:0..3` — hit a pad to pick a corner). Per display,
  saved in `localStorage` (`btvj.mapping`).
- **Multiple surfaces:** add as many quads as you need in Settings →
  Mapping. Each surface shows the mix or one deck raw, so one output
  can hit two walls / a ceiling. Surfaces draw in order, so later
  ones can overlap earlier ones.
- **Test patterns:** grid, checkerboard or crosshair, drawn in source
  space so the pattern warps with the quad — line the corners up
  against the grid instead of guessing.
- **Presets:** flat, keystone (projector left / right / above /
  below), trapezoid, and PVM (inset corners + barrel curl).
- **Map toggle on the performance screen:** the ◈ Map button tweaks
  corners mid-show without leaving the decks; full setup lives in
  Settings → Mapping.

### Phase 2 — masks

- **Shape masks per surface:** rectangle, ellipse, or polygon (click
  on the preview in Map mode to add points, up to 8), each with
  feather / soft edge and invert. The polygon shows as a dashed
  outline on the wireframe.
- **Mask as a pedal:** a **Mask** pedal (video FX, type 18) lives in
  the pedalboard chain — rect or ellipse, feather, size, invert —
  with bypass, wet/dry, knobs and MIDI Learn like any other pedal.
  Polygon masks live on a mapping surface, not in a pedal (the post
  shader has no polygon uniforms).
- **Alpha / luma masks:** a surface's mask source can be its own
  picture's luminance (luma key, threshold + softness) or another
  deck's live picture as the mask — move the deck and the mask moves.
- **Mask library:** the whole mapping (corners + masks + blend) is
  saved with each scene, so a venue's mapping comes back with the
  look.

### Phase 3 — quirky

- **Worn tape:** a surface's Wobble slider drifts and jumps the quad
  like a bad VHS — on purpose. It reuses the same tracking idea as
  the VHS Tracking pedal.
- **CRT corner curl:** per-surface Curl is barrel distortion, the
  same curve as the Scanlines / CRT pedal — map onto a curved
  PVM-style screen.
- **Tape-deck mapping:** save the whole mapping as a 📼 tape (name +
  spine colour) in Settings → Mapping or from the Map bar, and slot
  it back in later. Tapes persist in `localStorage` (`btvj.mapTapes`).
- **MIDI-mappable warp:** Learn a knob as `map:warp` and it pulls
  the selected corner live, along its diagonal from the quad's
  centre — the mapping itself becomes a performance move.
- **Beat-warp:** corners breathe on the beat (tap or mic beat),
  subtle at 0.2, wild at 1. Also MIDI-learnable (`map:beatwarp`),
  as is wobble (`map:wobble`).

### Phase 4 — polish

- **Edge blending:** per-surface left / right / top / bottom fade
  widths — overlap two projectors and the seam fades to black.
- **Wireframe preview:** the Map-mode overlay shows every enabled
  surface's quad, its name, its corner handles and its mask polygon
  over the live mix.
- **Per-surface brightness / gamma** in Settings → Mapping.

### v0.5 limits, stated honestly

- Real projector / second-monitor mapping is **unverified in the
  sandbox** — the warp, masks and test patterns are verified only
  headlessly (typecheck, build, Electron smoke launch, screenshots).
  Corner dragging, MIDI warp and the tape library are code-checked
  only; try them on a real projector.
- The wireframe is drawn over the *preview* canvas, which is a
  small PVM — fine for pinning, but the real check is the test
  pattern on the wall.
- The Mask pedal is rect/ellipse only; polygon is surface-level.
- Luma/deck masks key on luminance only (no chroma key).
- Mapping state is per machine (`localStorage`); there is no
  export/import of tapes yet — a tape lives in the browser profile
  that saved it.

## v0.4.2 — 1920×1080 as the primary size

v0.4.1 proved the fit at 1280×720 but only by shrinking the preview
(320px at 720p, 480px at 1080p) and letting the VU meters + Record
scroll below the fold. v0.4.2 stops compromising the 1080p layout
for the 720p one:

- The control window now defaults to 1920×1080, clamped to the
  display size on launch (`main.ts`: `min(1920, workArea.width)` ×
  `min(1080, workArea.height)`), so a 1280×720 screen gets a
  1280×720 window instead of a 1920×1080 window overflowing it.
- At 1080p (`min-height: 900px` in `styles.css`) the grid rows are
  `1fr / 0.42fr / 0.72fr` (~455 / ~191 / ~330px), the header, panels,
  buttons (44px), selects and type are all scaled up, and the
  preview deck is 640px wide (360px canvas) — using the full preview
  column instead of the v0.4.1 cap.
- The VU meters + Record now sit side by side in one foot row
  (`.preview-foot`, `display: contents` at 720p so they stack as
  before), and the crossfader's "A only / Mixed" status line is
  hidden at 1080p (the value readout says it), so the whole Preview
  panel fits rows 1–2 with no internal scrolling. Mixer faders grow
  to `clamp(90px, 12vh, 130px)` to fill row 3.
- No restyle: the v0.4.1 skeuomorphic look (PVM bezel, Betacam
  header, cream VU meters, wood trim, Boss pedals; TS9 green
  Overdrive, purple Phaser) is unchanged.

Verified with real headless Electron screenshots, read back: a new
`btvj-shot-1080.sh` (Xvfb at 1920×1080) shows the full layout at
1080p — big preview, VU meters + Record Mix in frame, Decks with
pedalboard + deck level, Scenes with autopilot, all five mixer
strips, TAP + BPM, overlay controls — no internal scrolling
anywhere. The 1280×720 script was re-run too: the window now clamps
to the display, and the bottom row is still fully visible as in
v0.4.1. That supersedes the v0.4.1 note below that "no second
screenshot tool exists for that size" — the 1080p tool exists now.

## v0.4.1 — 16:9 clipping fix + reference-hardware restyle

### The clipping fix

v0.4's bottom row (Parameters mixer / Tap BPM / Text Overlay)
clipped off the bottom of a 1280×720 window — verified by a
headless Electron screenshot. The grid rows were `1fr / 0.75fr /
0.6fr`, giving row 3 ~157px, but a mixer strip (label + fader +
value + Learn button) needs ~215px. v0.4.1 uses `1fr / 0.5fr /
0.9fr` (~230px for row 3 at 720p, ~365px at 1080p), tightens the
header, panel padding, fader heights and Learn buttons, and caps
the preview screen (320px wide at 720p, 480px at 1080p) so rows
1–2 fit. Verified with the same headless Electron screenshot at
1280×720: the whole bottom row is visible, including every mixer
Learn button. The 1920×1080 fit is by the same grid arithmetic —
no second screenshot tool exists for that size.

One trade-off at 720p: the Preview column holds the screen, deck
thumbs, crossfader, VU meters and Record — too much for rows 1–2
even with the cap — so the VU meters + Record row sit one short
internal scroll below the fold inside the Preview panel (the panel
scrolls; the window does not). At 1080p they fit. The Decks and
Scenes panels also scroll internally at 720p, as in v0.4.

### Reference hardware (Brendan's photos, 6 Dec 2026)

No image assets — the look is still pure CSS gradients/shadows:

| Photo | Where it lands in BTVJ |
|---|---|
| Sony PVM CRT monitor | Preview panel: light-grey metal bezel, recessed curved-glass screen, small knobs underneath |
| Sony Betacam VTR deck | Header: silver faceplate, tape slot, red LED version display; crossfader thumb is a round black jog dial with a red index line |
| Realistic stereo mixing console | Mixer: black textured panel, cream VU meter faces, white/silver fader caps |
| Yamaha EM-150 II | Mixer/Tap: black leatherette, gold headings, cream + red knobs, graphic-EQ style sliders |
| Large wood-sided Yamaha console | Wood-grain side trim on the Mixer and Decks panels, coloured knob caps, red master fader caps |
| Boss pedals grid | Pedalboard: one solid colour per pedal, black treadle footswitch, white knobs, label strip |

Pedal colours: Overdrive is Tube Screamer **green**, Phaser is
**purple** (Brendan, 6 Dec). To keep every pedal distinct, the
clashes were reassigned: Bitcrusher (was purple) is now silver,
Chromatic Aberration (was purple) is now cyan, Hue/Saturation
(was purple) is now bright yellow. Posterize (teal-green) and
Scanlines (near-black green) are shade-distinct from the vivid
Overdrive green and are unchanged.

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
| Pedalboard (18 pedals: 8 audio DSP + 10 video FX, reorder, bypass, wet/dry, MIDI Learn) | Works. GLSL post pass + JS compressor envelope. Per deck, max 8 in the chain. |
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
