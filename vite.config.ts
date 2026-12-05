import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Renderer only. The Electron main/preload are bundled separately
// by scripts/build-main.mjs (esbuild) so the renderer stays a plain
// Vite + React app that can also be previewed in a browser.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
  },
})
