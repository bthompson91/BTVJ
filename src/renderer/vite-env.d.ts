/// <reference types="vite/client" />

import type { BtvjApi } from '../preload/preload'

declare global {
  interface Window {
    btvj?: BtvjApi
  }
}

export {}
