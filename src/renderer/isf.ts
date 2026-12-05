// ISF (Interactive Shader Format) loader for BTVJ.
//
// An ISF shader is a GLSL fragment shader with a JSON header in a
// /*{ ... }*/ comment: strict JSON with CREDIT, DESCRIPTION, ISFVSN and
// INPUTS. Each input becomes a control and a uniform of the same name.
// Ghost Arcade's library (riskcapital/ghost-arcade, public/ISF/) is the
// source BTVJ's Shader Library browser reads at runtime — BTVJ never
// bundles those shaders; the user downloads them on demand.
//
// What BTVJ supports (v0.2):
//   - Generator shaders only (no image input). Shaders needing an
//     input image, or Shadertoy's mainImage(), are rejected with a reason.
//   - float / long / bool / color / point2D / event inputs. float is the
//     main path; long is a float with step 1; event is a button.
//   - Standard ISF uniforms: TIME, TIMEDELTA, RENDERSIZE, DATE,
//     FRAMEINDEX, PASSINDEX, isf_FragNormCoord.
//   - BTVJ audio uniforms: u_bass, u_mid, u_treble, u_beat, u_level.
//     Audio-reactive convention (documented in the README): a float input
//     named bass / mid / treble / beat / level, or starting with "audio",
//     is driven by the live audio analysis instead of its slider.
//     e.g. an input named "bass" gets the bass level (0..1) mapped onto
//     its min..max range every frame.
//
// Adaptation to WebGL2 (GLSL ES 3.00): ISF files are written ES 1.00
// style — no #version, gl_FragColor, #ifdef GL_ES precision blocks.
// The adapter adds the version header, declares every input as a
// uniform, defines isf_FragNormCoord from gl_FragCoord, and maps
// gl_FragColor -> an out variable. It never rewrites the shader's own
// math.

export type IsfInputType =
  | 'float'
  | 'long'
  | 'bool'
  | 'color'
  | 'point2D'
  | 'event'
  | 'audio'

export type IsfValue = number | boolean | number[]

export type IsfInput = {
  name: string
  type: IsfInputType
  label: string
  description?: string
  min?: number
  max?: number
  default: IsfValue
  step?: number
}

export type IsfShader = {
  /** File stem, e.g. "TrippyMandala" — the stable id. */
  id: string
  file: string
  name: string
  description: string
  credit: string
  categories: string[]
  inputs: IsfInput[]
  /** Original .fs source, header included. */
  source: string
  /** WebGL2-ready fragment source (ES 3.00). */
  adapted: string
  /** Inputs the shader declares that BTVJ cannot drive (skipped). */
  skipped: string[]
}

export type IsfParseResult =
  | { ok: true; shader: IsfShader }
  | { ok: false; error: string }

const HEADER_RE = /\/\*\s*\{([\s\S]*?)\}\s*\*\//
const VOID_MAIN_RE = /void\s+main\s*\(/
const IMAGE_RE = /inputImage|uniform\s+sampler2D|sampler2D\s+\w+\s*;/i
const MAINIMAGE_RE = /void\s+mainImage\s*\(/

const AUDIO_NAMES: Record<string, 'bass' | 'mid' | 'treble' | 'beat' | 'level'> = {
  bass: 'bass',
  mid: 'mid',
  treble: 'treble',
  beat: 'beat',
  level: 'level',
  audiolevel: 'level',
  audiobass: 'bass',
  audiomid: 'mid',
  audiotreble: 'treble',
  audiobeat: 'beat',
}

export function displayNameForFile(file: string): string {
  const stem = file.replace(/\.fs$/i, '')
  return stem
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function normalizeInput(raw: unknown): { input: IsfInput | null; skipped?: string } {
  if (!raw || typeof raw !== 'object') return { input: null, skipped: 'malformed input' }
  const r = raw as Record<string, unknown>
  const name = typeof r.NAME === 'string' ? r.NAME.trim() : ''
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return { input: null, skipped: `bad input name ${JSON.stringify(name)}` }
  }
  const typeRaw = typeof r.TYPE === 'string' ? r.TYPE.toLowerCase() : 'float'
  const label =
    typeof r.LABEL === 'string' && r.LABEL ? r.LABEL : name
  const description = typeof r.DESCRIPTION === 'string' ? r.DESCRIPTION : undefined

  if (typeRaw === 'image') return { input: null, skipped: `${name} (image input)` }
  if (typeRaw === 'audio' || typeRaw === 'audiofft') {
    // Audio inputs are float inputs driven by the live analysis.
    return {
      input: {
        name, type: 'audio', label, description,
        min: num(r.MIN, 0), max: num(r.MAX, 1),
        default: num(r.DEFAULT, 0),
      },
    }
  }
  if (typeRaw === 'float' || typeRaw === 'long') {
    return {
      input: {
        name, type: typeRaw, label, description,
        min: num(r.MIN, 0), max: num(r.MAX, 1),
        default: num(r.DEFAULT, num(r.MIN, 0)),
        step: typeRaw === 'long' ? 1 : undefined,
      },
    }
  }
  if (typeRaw === 'bool') {
    return {
      input: {
        name, type: 'bool', label, description,
        default: typeof r.DEFAULT === 'boolean' ? r.DEFAULT : false,
      },
    }
  }
  if (typeRaw === 'event') {
    return { input: { name, type: 'event', label, description, default: 0 } }
  }
  if (typeRaw === 'color') {
    const d = Array.isArray(r.DEFAULT) ? (r.DEFAULT as unknown[]) : [1, 1, 1, 1]
    const vals = d.slice(0, 4).map((v) => num(v, 1))
    while (vals.length < 3) vals.push(1)
    return { input: { name, type: 'color', label, description, default: vals } }
  }
  if (typeRaw === 'point2d') {
    const d = Array.isArray(r.DEFAULT) ? (r.DEFAULT as unknown[]) : [0.5, 0.5]
    return {
      input: {
        name, type: 'point2D', label, description,
        min: 0, max: 1,
        default: [num(d[0], 0.5), num(d[1], 0.5)],
      },
    }
  }
  return { input: null, skipped: `${name} (type ${typeRaw} not supported)` }
}

export function parseIsf(source: string, file = 'shader.fs'): IsfParseResult {
  const headerMatch = source.match(HEADER_RE)
  if (!headerMatch) {
    return { ok: false, error: 'No ISF header found (expected a /*{ ... }*/ JSON block).' }
  }
  let header: Record<string, unknown>
  try {
    header = JSON.parse(`{${headerMatch[1]}}`) as Record<string, unknown>
  } catch (err) {
    return { ok: false, error: `ISF header is not strict JSON: ${err instanceof Error ? err.message : err}` }
  }
  const body = source.slice(headerMatch.index! + headerMatch[0].length)
  if (!VOID_MAIN_RE.test(body)) {
    return { ok: false, error: 'No void main() found — Shadertoy mainImage() shaders are not supported.' }
  }
  if (MAINIMAGE_RE.test(body)) {
    return { ok: false, error: 'Shadertoy mainImage() is not supported — the shader needs void main().' }
  }
  if (IMAGE_RE.test(body)) {
    return { ok: false, error: 'This shader needs an image input (sampler2D / inputImage). BTVJ v0.2 only runs generator shaders.' }
  }

  const inputs: IsfInput[] = []
  const skipped: string[] = []
  const rawInputs = Array.isArray(header.INPUTS) ? header.INPUTS : []
  for (const raw of rawInputs) {
    const { input, skipped: why } = normalizeInput(raw)
    if (input) inputs.push(input)
    else if (why) skipped.push(why)
  }

  const shader: IsfShader = {
    id: file.replace(/\.fs$/i, ''),
    file,
    name: displayNameForFile(file),
    description: typeof header.DESCRIPTION === 'string' ? header.DESCRIPTION : '',
    credit: typeof header.CREDIT === 'string' ? header.CREDIT : '',
    categories: Array.isArray(header.CATEGORIES)
      ? (header.CATEGORIES as unknown[]).filter((c): c is string => typeof c === 'string')
      : [],
    inputs,
    source,
    adapted: '',
    skipped,
  }
  shader.adapted = adaptIsfToWebGL2(shader, body)
  return { ok: true, shader }
}

function adaptIsfToWebGL2(shader: IsfShader, body: string): string {
  let src = body
  // Drop any #version the file already has, and the ES-1.00 precision
  // scaffolding (we add our own below). Keep the code inside
  // #ifdef GL_ES blocks — it is usually just a precision line.
  src = src.replace(/^\s*#version[^\n]*$/gm, '')
  src = src.replace(/^\s*#(if|el|end).*$/gm, (line) =>
    /#ifdef\s+GL_ES/.test(line) || /#endif/.test(line) ? '' : line,
  )
  src = src.replace(/^\s*precision\s+[^;]+;\s*$/gm, '')
  // Remove any uniform declarations the file makes for standard
  // uniforms or for its inputs — BTVJ declares them all up front.
  const standard = ['TIME', 'TIMEDELTA', 'RENDERSIZE', 'DATE', 'FRAMEINDEX', 'PASSINDEX']
  const names = [...standard, ...shader.inputs.map((i) => i.name)]
  for (const name of names) {
    src = src.replace(
      new RegExp(`^\\s*uniform\\s+\\w+\\s+${name}\\s*(\\[[^\\]]*\\])?\\s*;\\s*$`, 'gm'),
      '',
    )
  }
  // gl_FragColor -> out variable, texture2D -> texture (ES 3.00).
  src = src.replace(/\bgl_FragColor\b/g, 'btvj_out')

  const inputDecls = shader.inputs
    .map((i) => {
      switch (i.type) {
        case 'float':
        case 'long':
        case 'audio':
          return `uniform float ${i.name};`
        case 'bool':
          return `uniform bool ${i.name};`
        case 'color':
          return `uniform vec${(i.default as number[]).length >= 4 ? 4 : 3} ${i.name};`
        case 'point2D':
          return `uniform vec2 ${i.name};`
        case 'event':
          return `uniform float ${i.name};`
      }
    })
    .join('\n')

  return `#version 300 es
precision highp float;
precision highp int;
out vec4 btvj_out;
#define texture2D texture
#define isf_FragNormCoord (gl_FragCoord.xy / RENDERSIZE)
uniform float TIME;
uniform float TIMEDELTA;
uniform vec2 RENDERSIZE;
uniform vec4 DATE;
uniform float FRAMEINDEX;
uniform float PASSINDEX;
uniform float u_bass;
uniform float u_mid;
uniform float u_treble;
uniform float u_beat;
uniform float u_level;
${inputDecls}

${src}
`
}

/** Value for an input this frame. Audio-named float inputs are driven
 *  by the live analysis (mapped onto the input's min..max); everything
 *  else uses the stored slider value, falling back to its default. */
export function isfInputValue(
  input: IsfInput,
  stored: IsfValue | undefined,
  audio: { bass: number; mid: number; treble: number; beat: number; level: number },
): IsfValue {
  // Audio-named inputs are always driven by the live analysis — the
  // slider for such an input is hidden in the UI (see App.tsx), so
  // there is no stored value fighting the audio.
  if (input.type === 'audio' || input.type === 'float' || input.type === 'long') {
    const band = AUDIO_NAMES[input.name.toLowerCase()]
    if (band) {
      const min = input.min ?? 0
      const max = input.max ?? 1
      return min + audio[band] * (max - min)
    }
  }
  if (stored === undefined) return input.default
  return stored
}

/** True when an input is driven by live audio instead of a slider. */
export function isAudioDriven(input: IsfInput): boolean {
  return (
    input.type === 'audio' ||
    ((input.type === 'float' || input.type === 'long') &&
      input.name.toLowerCase() in AUDIO_NAMES)
  )
}

/** Defaults for a shader's inputs (header defaults). */
export function isfDefaults(shader: IsfShader): Record<string, IsfValue> {
  const out: Record<string, IsfValue> = {}
  for (const i of shader.inputs) out[i.name] = i.default
  return out
}
