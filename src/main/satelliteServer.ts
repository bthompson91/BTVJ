// Satellite Screens server — BTVJ v0.8 (main process).
//
// A small built-in HTTP server on the LAN (default port 8931).
// LAN-only: it binds 0.0.0.0 so phones/tablets/laptops on the
// same local network can reach it, and nothing leaves the
// network — no cloud, no new paid service, no account.
//
// Endpoints:
//   GET /                 join page — lists the tiles + links
//   GET /satellite?tile=N satellite page — fullscreen tile N
//   GET /tile/N.mjpg      MJPEG multipart stream for tile N
//
// Transport is MJPEG (multipart/x-mixed-replace), not
// WebSocket: a plain <img> tag in a phone browser can play an
// MJPEG stream with zero client code and no dependency, and it
// auto-recovers by re-requesting the image — the satellite page
// just reloads the img on error. The renderer crops tiles from
// the mix canvas and pushes JPEGs here over IPC
// ('btvj:satellite-frame'); main holds the latest JPEG per tile
// and fans it out to that tile's connected clients.

import http from 'node:http'
import os from 'node:os'

export type SatelliteStatus = {
  running: boolean
  port: number
  lanIp: string
  tileCount: number
  /** Connected MJPEG clients per tile (tile number -> count). */
  clients: Record<number, number>
  totalClients: number
}

const BOUNDARY = 'btvjframe'

let server: http.Server | null = null
let listenPort = 8931
let tileCount = 4
/** Latest JPEG per tile (tile number -> bytes). */
const latestFrame = new Map<number, Buffer>()
/** Live MJPEG clients per tile (tile number -> responses). */
const clients = new Map<number, Set<http.ServerResponse>>()

/** First non-internal IPv4 address, or 127.0.0.1 if none. */
export function lanIp(): string {
  const ifaces = os.networkInterfaces()
  for (const addrs of Object.values(ifaces)) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address
    }
  }
  return '127.0.0.1'
}

export function satelliteStatus(): SatelliteStatus {
  const perTile: Record<number, number> = {}
  let total = 0
  for (const [tile, set] of clients) {
    perTile[tile] = set.size
    total += set.size
  }
  return {
    running: server !== null,
    port: listenPort,
    lanIp: lanIp(),
    tileCount,
    clients: perTile,
    totalClients: total,
  }
}

/** Called by the renderer over IPC with each freshly encoded tile JPEG. */
export function satelliteFrame(tile: number, data: Buffer) {
  const n = Math.floor(tile)
  if (!Number.isFinite(n) || n < 1 || n > 64) return
  if (!data || data.length === 0) return
  latestFrame.set(n, data)
  const set = clients.get(n)
  if (!set || set.size === 0) return
  const header = Buffer.from(
    `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${data.length}\r\n\r\n`,
  )
  const tail = Buffer.from('\r\n')
  for (const res of [...set]) {
    try {
      res.write(header)
      res.write(data)
      res.write(tail)
    } catch {
      // Client went away mid-write; the close handler drops it.
    }
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

function joinPageHtml(): string {
  const ip = lanIp()
  const tiles = Array.from({ length: tileCount }, (_, i) => i + 1)
  const links = tiles
    .map(
      (n) =>
        `<li><a href="/satellite?tile=${n}">Tile ${n}</a> <span class="dim">— http://${escapeHtml(ip)}:${listenPort}/satellite?tile=${n}</span></li>`,
    )
    .join('\n')
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BTVJ — Satellite Screens</title>
<style>body{background:#111;color:#eee;font-family:system-ui,sans-serif;margin:0;padding:24px}h1{font-size:22px}a{color:#ffb000}li{margin:10px 0;font-size:18px}.dim{color:#888;font-size:14px}.note{color:#888;font-size:14px;max-width:560px;line-height:1.5}</style>
</head><body>
<h1>BTVJ — Satellite Screens</h1>
<p class="note">Pick a tile on each spare phone, tablet or laptop on this Wi-Fi network. Each device shows just its slice of the BTVJ canvas, fullscreen. Arrange the screens in the same grid and they become one big display.</p>
<ul>${links}</ul>
<p class="note">LAN-only — this server never leaves your local network. Tiles lag the main output by a few hundred ms over Wi-Fi; that is normal, not a fault.</p>
</body></html>`
}

function satellitePageHtml(tile: number): string {
  // Plain HTML/JS, no framework, no dependencies — has to work in
  // iOS Safari and Android Chrome with no install. The tile image
  // is an MJPEG stream in a plain <img>; on error it retries after
  // ~1 s (cache-buster so the browser really re-requests). Tap
  // anywhere cycles to the next tile. Tile number + connection
  // state show briefly, then fade out after ~3 s.
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>BTVJ Satellite — Tile ${tile}</title>
<style>
html,body{margin:0;padding:0;background:#000;height:100%;overflow:hidden;touch-action:none;-webkit-user-select:none;user-select:none}
#tile{position:fixed;inset:0;width:100vw;height:100vh;object-fit:fill;display:block;background:#000}
#chrome{position:fixed;left:0;right:0;top:0;text-align:center;color:#fff;font-family:system-ui,sans-serif;font-size:20px;padding:14px 10px;background:linear-gradient(rgba(0,0,0,.7),rgba(0,0,0,0));opacity:0;transition:opacity .6s;pointer-events:none}
#chrome.show{opacity:1}
#chrome .sub{font-size:13px;color:#ccc;margin-top:4px}
</style>
</head><body>
<img id="tile" alt="BTVJ satellite tile ${tile}">
<div id="chrome"><div id="title">Tile ${tile}</div><div class="sub" id="state">Connecting…</div><div class="sub">Tap to change tile · Satellite Screens (LAN-only)</div></div>
<script>
(function(){
  var tile = ${tile};
  var total = ${tileCount};
  var img = document.getElementById('tile');
  var chrome = document.getElementById('chrome');
  var title = document.getElementById('title');
  var state = document.getElementById('state');
  var hideTimer = null;
  var retryTimer = null;
  function showChrome(){
    chrome.classList.add('show');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function(){ chrome.classList.remove('show'); }, 3000);
  }
  function setTile(n){
    tile = ((n - 1 + total) % total) + 1;
    title.textContent = 'Tile ' + tile;
    document.title = 'BTVJ Satellite — Tile ' + tile;
    state.textContent = 'Connecting…';
    showChrome();
    load();
  }
  function load(){
    clearTimeout(retryTimer);
    img.src = '/tile/' + tile + '.mjpg?r=' + Date.now();
  }
  img.onload = function(){
    // First frame of the MJPEG stream arrived.
    state.textContent = 'Live — tile ' + tile + ' of ' + total;
  };
  img.onerror = function(){
    state.textContent = 'Connection dropped — retrying…';
    showChrome();
    retryTimer = setTimeout(load, 1000);
  };
  document.addEventListener('click', function(){ setTile(tile + 1); });
  showChrome();
  load();
})();
</script>
</body></html>`
}

function handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  if (url.pathname === '/') {
    const body = joinPageHtml()
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
    res.end(body)
    return
  }
  if (url.pathname === '/satellite') {
    const n = Math.floor(Number(url.searchParams.get('tile') ?? '1'))
    const tile = Number.isFinite(n) && n >= 1 && n <= Math.max(1, tileCount) ? n : 1
    const body = satellitePageHtml(tile)
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
    res.end(body)
    return
  }
  const mjpg = /^\/tile\/(\d+)\.mjpg$/.exec(url.pathname)
  if (mjpg) {
    const tile = Number(mjpg[1])
    if (tile < 1 || tile > Math.max(1, tileCount)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('No such tile')
      return
    }
    let set = clients.get(tile)
    if (!set) {
      set = new Set()
      clients.set(tile, set)
    }
    set.add(res)
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Connection: 'close',
    })
    // Send the latest frame straight away so the phone is not
    // staring at black until the next encode tick.
    const frame = latestFrame.get(tile)
    if (frame) {
      try {
        res.write(Buffer.from(`--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`))
        res.write(frame)
        res.write(Buffer.from('\r\n'))
      } catch {
        /* client already gone */
      }
    }
    req.on('close', () => {
      set!.delete(res)
      if (set!.size === 0) clients.delete(tile)
    })
    return
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' })
  res.end('Not found')
}

/**
 * Start (or reconfigure) the server. If it is already running on
 * the same port, just update the tile count; a different port
 * restarts it. Resolves with the live status, rejects if the
 * port is already in use by something else.
 */
export function startSatelliteServer(port: number, tiles: number): Promise<SatelliteStatus> {
  const p = Math.min(65535, Math.max(1024, Math.floor(port) || 8931))
  const t = Math.min(64, Math.max(1, Math.floor(tiles) || 4))
  if (server && p === listenPort) {
    tileCount = t
    return Promise.resolve(satelliteStatus())
  }
  return new Promise((resolve, reject) => {
    if (server) stopSatelliteServer()
    tileCount = t
    listenPort = p
    const srv = http.createServer(handleRequest)
    srv.on('error', (err) => {
      if (server === srv) server = null
      reject(err)
    })
    srv.listen(p, '0.0.0.0', () => {
      server = srv
      resolve(satelliteStatus())
    })
  })
}

export function stopSatelliteServer(): SatelliteStatus {
  if (server) {
    try {
      server.close()
    } catch {
      /* already closed */
    }
    server = null
  }
  for (const set of clients.values()) {
    for (const res of [...set]) {
      try {
        res.end()
      } catch {
        /* gone */
      }
    }
  }
  clients.clear()
  latestFrame.clear()
  return satelliteStatus()
}
