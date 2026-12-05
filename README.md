# BTVJ

Cross-platform VJ software. Control UI on the main display, fullscreen
visuals on a second monitor, sound-reactive, MIDI-mappable, with
Syphon/Spout and NDI outputs.

v0.2 — in-app Ghost Arcade shader library with direct install, an ISF
loader so installed shaders actually run, and a pedalboard DSP chain
that runs the visual signal through guitar-pedal emulations.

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
> three, use GitHub Actions with `macos-latest`, `windows-latest` and
> `ubuntu-latest` runners (not set up yet in v0.1).

## Architecture

```
BTVJ (Electron app)
├── Control window (primary display)     src/renderer/App.tsx
│   ├── Parameters: speed, hue, scale, brightness, strobe
│   ├── Preview canvas (same GLSL shader as the output)
│   ├── Shader panel: built-in or an installed ISF shader, with its
│   │   inputs as sliders (MIDI-learnable)
│   ├── Shader Library panel: Ghost Arcade catalog, search/filter,
│   │   Install to the userData shaders folder
│   ├── Pedalboard: reorderable chain of pedal emulations
│   ├── Sound reactive: mic -> AnalyserNode -> bass/mid/treble/level/beat
│   └── MIDI: Web MIDI in, MIDI Learn, CC -> parameter, saved to localStorage
├── Output window (external display)     same renderer, #output
│   └── Fullscreen, frameless, on the non-primary display if one exists,
│       else primary. Receives params + audio levels + the active shader
│       + the pedal chain from the control window every animation frame,
│       relayed through the main process.
├── Main process                          src/main/main.ts
│   ├── screen.getAllDisplays() — picks external display, creates the
│   │   output window at its bounds, fullscreen.
│   ├── IPC: get-displays / show-output / hide-output /
│   │   toggle-output-fullscreen / visual-state relay.
│   ├── IPC: shaders-list / shaders-load / shaders-install /
│   │   shaders-uninstall / shaders-dir (see below).
│   └── Spawns/manages the ndi-bridge helper (see below).
├── Visuals                               src/renderer/visuals.ts
│   ├── Built-in kaleidoscope plasma shader.
│   ├── ISF shaders: parsed by isf.ts, adapted to WebGL2 ES 3.00,
│   │   compiled at runtime. Rendered into a scene texture.
│   └── Pedalboard post pass (GLSL): the chain runs in order on the
│       scene texture, with a ping-pong feedback texture for the
│       delay pedal, then a copy pass draws it to the canvas.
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
| Pedalboard (8 pedals, reorder, bypass, wet/dry, MIDI Learn) | Works. GLSL post pass + JS compressor envelope. |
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
│       ├── App.tsx         # control + output views, wiring, pedalboard UI
│       ├── visuals.ts      # WebGL2 shaders + pedalboard post pass
│       ├── isf.ts          # ISF parser + WebGL2 ES 3.00 adapter
│       ├── pedals.ts       # pedal defs, knobs, JS compressor envelope
│       ├── shaderLibrary.ts# Ghost Arcade catalog fetch
│       ├── audio.ts        # mic AnalyserNode hook
│       └── midi.ts         # Web MIDI + MIDI Learn hook
└── crates/ndi-bridge/      # Rust helper stub (Cargo.toml, src/main.rs)
```
