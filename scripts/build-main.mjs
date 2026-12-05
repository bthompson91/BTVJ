// Bundle Electron main + preload with esbuild (no electron-vite needed).
// Output: dist/main/main.js, dist/main/ndiBridge.js, dist/preload/preload.js
import { build } from 'esbuild'

await build({
  entryPoints: ['src/main/main.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: 'dist/main/main.js',
  external: ['electron'],
  logLevel: 'info',
})

await build({
  entryPoints: ['src/preload/preload.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: 'dist/preload/preload.js',
  external: ['electron'],
  logLevel: 'info',
})
