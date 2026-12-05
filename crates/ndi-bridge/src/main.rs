//! BTVJ ndi-bridge — v0.1 STUB.
//!
//! Intended job: connect to a Syphon (macOS) / Spout (Windows) source
//! published by the Electron app, read each frame, and send it out as
//! an NDI source over the network so other machines / OBS / vMix /
//! NDI players can pick it up.
//!
//! TODO to make it real:
//!   1. Add `grafton-ndi` (Rust bindings for the NDI 6 SDK) and create
//!      an NDI sender with the --ndi-name.
//!   2. Add a Syphon client (macOS, IOSurface/Metal) / Spout client
//!      (Windows, DXGI shared texture) for --syphon-source.
//!      On Linux there is no Syphon/Spout — the helper will instead
//!      take raw frames from Electron over a socket / shared memory.
//!   3. Download each GPU texture to CPU, convert to BGRA/UYVY, and
//!      hand it to the NDI sender every frame.
//!   4. Full NDI at 1080p60 is ~100-150 Mbps: too big for 100M
//!      receivers (e.g. CB1 Dicaffeine players). Send 720p30, or use
//!      NDI-HX — HX send needs the NDI Advanced SDK licence.
//!
//! This stub parses the same CLI the Electron app will pass, prints
//! exactly what is missing, and then parks (heartbeat every 10 s)
//! so Electron's spawn/kill lifecycle can be exercised end to end.
//! It compiles with plain `cargo build` — no NDI SDK required.

use std::env;
use std::process::exit;
use std::thread;
use std::time::Duration;

fn usage() -> ! {
    eprintln!("Usage: ndi-bridge --syphon-source <name> --ndi-name <name> [--width <px>] [--height <px>] [--fps <n>]");
    exit(2);
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut syphon_source = String::from("BTVJ");
    let mut ndi_name = String::from("BTVJ");
    let mut width = 1920u32;
    let mut height = 1080u32;
    let mut fps = 60u32;

    let mut i = 0;
    while i < args.len() {
        let flag = args[i].as_str();
        let val = args.get(i + 1).cloned().unwrap_or_else(|| usage());
        match flag {
            "--syphon-source" | "--spout-source" => syphon_source = val,
            "--ndi-name" => ndi_name = val,
            "--width" => width = val.parse().unwrap_or_else(|_| usage()),
            "--height" => height = val.parse().unwrap_or_else(|_| usage()),
            "--fps" => fps = val.parse().unwrap_or_else(|_| usage()),
            _ => usage(),
        }
        i += 2;
    }

    println!("[ndi-bridge] BTVJ ndi-bridge v0.1 (STUB)");
    println!("[ndi-bridge] source={syphon_source} ndi-name={ndi_name} {width}x{height}@{fps}");
    println!("[ndi-bridge] TODO: NDI SDK / grafton-ndi not wired in yet — no frames are being sent.");
    println!("[ndi-bridge] TODO: Syphon/Spout client not wired in yet — no frames are being received.");
    println!("[ndi-bridge] Parking as a placeholder so Electron can spawn/kill me. Ctrl-C / SIGTERM to stop.");

    loop {
        thread::sleep(Duration::from_secs(10));
        println!("[ndi-bridge] heartbeat (stub — still not sending)");
    }
}
