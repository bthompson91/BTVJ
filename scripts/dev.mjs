// Dev: build main/preload first (Electron loads dist/main/main.js),
// then start Vite, wait for it, then launch Electron against it.
// No `concurrently` dependency — plain node child_process.
import { spawn, execSync } from 'node:child_process'

execSync('node scripts/build-main.mjs', { stdio: 'inherit' })

const vite = spawn('npx', ['vite'], { stdio: 'inherit', shell: true })

const waitForVite = async () => {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch('http://localhost:5173/')
      if (res.ok) return true
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}

const up = await waitForVite()
if (!up) {
  console.error('Vite dev server did not come up on :5173')
  vite.kill()
  process.exit(1)
}

const electron = spawn(
  'npx',
  ['electron', '.'],
  {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, VITE_DEV_SERVER_URL: 'http://localhost:5173' },
  },
)

electron.on('exit', (code) => {
  vite.kill()
  process.exit(code ?? 0)
})
process.on('SIGINT', () => {
  vite.kill()
  electron.kill()
})
