// Ghost Arcade shader library browser — runtime catalog only.
//
// The catalog is fetched live from the Ghost Arcade repo on GitHub
// every time the panel opens. Nothing from it is bundled in BTVJ:
// no .fs files, no thumbnails, no manifest copy in the repo.
//
// Catalog source (verified 2026-12-05 — returns JSON, version 2):
//   https://raw.githubusercontent.com/riskcapital/ghost-arcade/main/public/ISF/manifest.json
// Each entry is { file, tier, category, tags, defaults, featured }.
// The manifest carries NO description, credit or thumbnail — those
// live in each .fs file's ISF header, so the browser shows the file
// name / category / tags from the manifest, and the description and
// credit only after install (parsed from the downloaded header).
// Download URL for one shader:
//   https://raw.githubusercontent.com/riskcapital/ghost-arcade/main/public/ISF/<file>

export const GHOST_ARCADE_CATALOG_URL =
  'https://raw.githubusercontent.com/riskcapital/ghost-arcade/main/public/ISF/manifest.json'
export const GHOST_ARCADE_RAW_BASE =
  'https://raw.githubusercontent.com/riskcapital/ghost-arcade/main/public/ISF/'
export const GHOST_ARCADE_SHADERS_PAGE = 'https://ghostarcade.live/shaders'
export const GHOST_ARCADE_REPO = 'https://github.com/riskcapital/ghost-arcade'

export type CatalogEntry = {
  file: string
  id: string
  name: string
  category: string
  tags: string[]
  defaults: Record<string, number>
  featured: boolean
  downloadUrl: string
}

export type CatalogResult =
  | { ok: true; entries: CatalogEntry[]; count: number }
  | { ok: false; error: string }

function displayName(file: string): string {
  const stem = file.replace(/\.fs$/i, '')
  return stem
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

export async function fetchCatalog(timeoutMs = 15000): Promise<CatalogResult> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(GHOST_ARCADE_CATALOG_URL, { signal: ctrl.signal })
    if (!res.ok) {
      return { ok: false, error: `Ghost Arcade catalog returned HTTP ${res.status}.` }
    }
    const json = (await res.json()) as {
      version?: number
      shaders?: unknown[]
    }
    if (!Array.isArray(json.shaders)) {
      return { ok: false, error: 'Catalog did not contain a shaders list.' }
    }
    const entries: CatalogEntry[] = []
    for (const raw of json.shaders) {
      if (!raw || typeof raw !== 'object') continue
      const r = raw as Record<string, unknown>
      if (typeof r.file !== 'string' || !/\.fs$/i.test(r.file)) continue
      // Sanity: file must be a plain filename, no paths.
      if (/[/\\]/.test(r.file) || r.file.includes('..')) continue
      entries.push({
        file: r.file,
        id: r.file.replace(/\.fs$/i, ''),
        name: displayName(r.file),
        category: typeof r.category === 'string' ? r.category : 'Uncategorised',
        tags: Array.isArray(r.tags)
          ? (r.tags as unknown[]).filter((t): t is string => typeof t === 'string')
          : [],
        defaults:
          r.defaults && typeof r.defaults === 'object'
            ? (r.defaults as Record<string, number>)
            : {},
        featured: r.featured === true,
        downloadUrl: GHOST_ARCADE_RAW_BASE + encodeURIComponent(r.file),
      })
    }
    if (entries.length === 0) {
      return { ok: false, error: 'Catalog was empty.' }
    }
    return { ok: true, entries, count: entries.length }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, error: 'Catalog fetch timed out — check your internet connection.' }
    }
    return {
      ok: false,
      error: `Could not reach the Ghost Arcade catalog (${err instanceof Error ? err.message : 'network error'}).`,
    }
  } finally {
    clearTimeout(timer)
  }
}
