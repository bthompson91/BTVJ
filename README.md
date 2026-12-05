# BTVJ

Cross-platform VJ software. Control UI on the main display, fullscreen
visuals on a second monitor, sound-reactive, MIDI-mappable, with
Syphon/Spout and NDI outputs.

v0.1 — working starter. Not a show-ready VJ app yet: see
[What works / what is stubbed](#what-works--what-is-stubbed).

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
│   ├── Sound reactive: mic -> AnalyserNode -> bass/mid/treble/level/beat
│   └── MIDI: Web MIDI in, MIDI Learn, CC -> parameter, saved to localStorage
├── Output window (external display)     same renderer, #output
│   └── Fullscreen, frameless, on the non-primary display if one exists,
│       else primary. Receives params + audio levels from the control
│       window every animation frame, relayed through the main process.
├── Main process                          src/main/main.ts
│   ├── screen.getAllDisplays() — picks external display, creates the
│   │   output window at its bounds, fullscreen.
│   ├── IPC: get-displays / show-output / hide-output /
│   │   toggle-output-fullscreen / visual-state relay.
│   └── Spawns/manages the ndi-bridge helper (see below).
├── Visuals                               src/renderer/visuals.ts
│   └── One raw WebGL2 fragment shader (kaleidoscope plasma).
│       Swap/add shaders here — this is the visual engine.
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

## What works / what is stubbed

| Feature | v0.1 status |
|---|---|
| Control window + live parameter sliders | Works |
| Preview canvas (GLSL visual) | Works |
| Output window fullscreen on 2nd display, display picker, show/hide/fullscreen toggle | Works (needs 2 displays to see the external pick; falls back to primary) |
| Mic sound-reactive (bass/mid/treble/level/beat) + meters | Works (needs mic permission) |
| MIDI input list, MIDI Learn, CC → parameter, saved mappings, last-message display | Works (needs a MIDI device; Web MIDI) |
| Syphon (Mac) / Spout (Windows) output | **Stub.** Toggle is recorded, does nothing yet. Real output will use `@napolab/texture-bridge` (Electron 40+ shared textures). |
| NDI output | **Stub.** `crates/ndi-bridge` is a Rust program that parses `--syphon-source` / `--ndi-name`, prints a TODO and parks. Electron will spawn it if the binary exists (`cargo build --release -p ndi-bridge`), otherwise it reports “not built yet”. Real sending needs the NDI SDK / `grafton-ndi` plus a Syphon/Spout client. |
| NDI on Linux | SDK send/receive works (x86_64 + ARM64, Ubuntu 20.04+), but there is no official NDI Tools pack, no Syphon/Spout, and discovery needs Avahi. The Linux helper will need raw frames from Electron instead of Syphon/Spout. |
| Full NDI bandwidth | ~100–150 Mbps at 1080p60 — too big for 100M receivers such as CB1 Dicaffeine players. Use 720p30, or NDI-HX (HX send needs the NDI Advanced SDK licence). |

## Project layout

```
btvj/
├── package.json            # scripts, electron-builder config (win/mac/linux)
├── vite.config.ts          # renderer build -> dist/renderer
├── scripts/
│   ├── build-main.mjs      # esbuild: main + preload -> dist/main, dist/preload
│   └── dev.mjs             # Vite dev server + Electron
├── src/
│   ├── main/main.ts        # windows, displays, IPC, NDI spawn stub
│   ├── main/ndiBridge.ts   # find/spawn/kill the ndi-bridge binary
│   ├── preload/preload.ts  # contextBridge: window.btvj
│   └── renderer/           # React control UI + output view
│       ├── App.tsx         # control + output views, wiring
│       ├── visuals.ts      # WebGL2 GLSL shader
│       ├── audio.ts        # mic AnalyserNode hook
│       └── midi.ts         # Web MIDI + MIDI Learn hook
└── crates/ndi-bridge/      # Rust helper stub (Cargo.toml, src/main.rs)
```
