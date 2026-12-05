import type { AudioLevels, Params } from './types'
import {
  PEDAL_TYPE_ID,
  pedalKnobValues,
  type PedalInstance,
} from './pedals'
import {
  isfInputValue,
  type IsfShader,
  type IsfValue,
} from './isf'

// Raw WebGL2 fullscreen-quad GLSL visuals. No Three.js dependency.
//
// Signal path (v0.2):
//   shader (built-in kaleidoscope, or an installed ISF shader)
//     -> rendered into a scene texture (offscreen FBO)
//     -> pedalboard post pass (GLSL, GPU): the chain runs in order on
//        that texture, with a ping-pong feedback texture so the delay
//        pedal can trail into previous frames
//     -> copy pass to the canvas
// Pedals therefore apply identically to the built-in shader and to
// installed ISF shaders, and identically in the preview and the
// output window (both windows run the same renderer + the same chain,
// which the control window sends over in VisualState).
// A failed ISF compile throws and leaves the current program
// untouched, so the caller can fall back to built-in instead of
// black-screening.
const VERT = `#version 300 es
layout(location=0) in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`

const FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform float u_time;
uniform float u_speed;
uniform float u_hue;
uniform float u_scale;
uniform float u_brightness;
uniform float u_strobe;
uniform float u_bass;
uniform float u_mid;
uniform float u_treble;
uniform float u_beat;
uniform vec2 u_res;

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float t = u_time * u_speed;

  // Bass pumps the zoom, beat pushes a ring out.
  float zoom = u_scale * (1.0 + u_bass * 0.45 + u_beat * 0.25);
  vec2 p = uv * zoom;
  float r = length(p);
  float a = atan(p.y, p.x);

  // Kaleidoscope fold, driven a little by the mids.
  float seg = 6.0 + floor(u_mid * 4.0);
  a = mod(a, 6.2831853 / seg) - 3.14159265 / seg;
  p = vec2(cos(a), sin(a)) * r;

  float v = sin(p.x * 4.0 + t)
          + sin(p.y * 4.0 - t * 1.3)
          + sin((p.x + p.y) * 3.0 + t * 0.7)
          + sin(r * 9.0 - t * 2.0 + u_beat * 4.0);
  v = v * 0.25 + 0.5;

  float hue = fract(u_hue + v * 0.35 + u_treble * 0.25 + r * 0.08);
  vec3 col = hsv2rgb(vec3(hue, 0.85, v));
  col *= u_brightness * (0.55 + u_beat * 0.45);

  // Strobe: hard white flash gated by a fast square wave.
  float flash = step(0.5, fract(t * 6.0)) * u_strobe;
  col = mix(col, vec3(1.0), flash * 0.85);

  // Vignette so the edges don't blow out on a projector.
  col *= 1.0 - 0.45 * smoothstep(0.4, 1.1, r);
  outColor = vec4(col, 1.0);
}
`

// Pedalboard post pass. One program, up to 8 pedal slots; the chain
// (type / on / wet / p0..p3 per slot) arrives as uniform arrays, so
// reordering or retweaking a pedal never recompiles the shader.
// Pedal type ids: 1 distortion, 2 overdrive, 3 bitcrusher, 4 delay,
// 5 chorus, 6 flanger, 7 phaser, 8 compressor (see pedals.ts).
const POST_FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 outColor;
uniform sampler2D u_scene;
uniform sampler2D u_feedback;
uniform float u_time;
uniform vec2 u_res;
uniform float u_bass;
uniform float u_mid;
uniform float u_treble;
uniform float u_beat;
uniform float u_level;
uniform int u_pedalType[8];
uniform float u_pedalOn[8];
uniform float u_pedalWet[8];
uniform float u_pedalP0[8];
uniform float u_pedalP1[8];
uniform float u_pedalP2[8];
uniform float u_pedalP3[8];

const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);

vec4 applyPedal(int type, vec4 col, vec2 uv, float p0, float p1, float p2, float p3) {
  if (type == 1) {
    // distortion: tanh soft-clip, tone blends toward luminance
    vec3 d = tanh(col.rgb * p0);
    d = d / max(tanh(p0), 0.001);
    float l = dot(d, LUM);
    return vec4(mix(vec3(l), d, p1), col.a);
  }
  if (type == 2) {
    // overdrive: gentler clip, keeps some of the original
    vec3 d = tanh(col.rgb * p0 * 0.6);
    return vec4(mix(col.rgb, d, 0.85), col.a);
  }
  if (type == 3) {
    // bitcrusher: quantised UV (sample-rate hold) + quantised colour
    vec2 uvq = floor(uv * p1) / p1;
    vec4 c = texture(u_scene, uvq);
    float levels = pow(2.0, p0);
    c.rgb = floor(c.rgb * levels) / levels;
    return c;
  }
  if (type == 4) {
    // delay: feedback trails from the previous post-processed frame
    vec2 uv2 = uv + vec2(sin(u_time * 2.0 + p1 * 6.2831) * 0.01 * p1, 0.0);
    vec4 echo = texture(u_feedback, uv2);
    return mix(col, echo, p0 * 0.85);
  }
  if (type == 5) {
    // chorus: two detuned copies, LFO-modulated offsets
    float o = p1 * 0.02 * sin(u_time * p0 * 6.2831);
    vec4 a = texture(u_scene, uv + vec2(o, 0.0));
    vec4 b = texture(u_scene, uv - vec2(o * 0.7, 0.0));
    return (a + b + col) / 3.0;
  }
  if (type == 6) {
    // flanger: very short modulated delay + feedback
    float o = 0.001 + p1 * 0.008 * (0.5 + 0.5 * sin(u_time * p0 * 6.2831));
    vec4 d = texture(u_scene, uv + vec2(o, 0.0));
    return col * 0.6 + d * (0.4 + p2 * 0.4);
  }
  if (type == 7) {
    // phaser: LFO-swept phase copies + sinusoidal notch
    float ph = sin(u_time * p0 * 6.2831 + uv.x * p2 * 3.14159);
    vec4 d = texture(u_scene, uv + vec2(ph * 0.01 * p1, 0.0));
    return vec4(d.rgb * (0.65 + 0.35 * ph), col.a);
  }
  if (type == 8) {
    // compressor: brightness compression curve on luminance
    // (the audio-side envelope follower runs in JS — see App.tsx)
    float l = dot(col.rgb, LUM);
    float over = max(0.0, l - p0);
    float comp = over * (1.0 - 1.0 / max(p1, 1.0));
    float gain = clamp((l - comp) / max(l, 0.001), 0.0, 1.5);
    return vec4(col.rgb * gain, col.a);
  }
  return col;
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec4 col = texture(u_scene, uv);
  for (int i = 0; i < 8; i++) {
    if (u_pedalOn[i] < 0.5 || u_pedalWet[i] <= 0.0 || u_pedalType[i] == 0) continue;
    vec4 eff = applyPedal(u_pedalType[i], col, uv, u_pedalP0[i], u_pedalP1[i], u_pedalP2[i], u_pedalP3[i]);
    col = mix(col, eff, u_pedalWet[i]);
  }
  outColor = col;
}
`

const COPY_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D u_tex;
uniform vec2 u_res;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  outColor = texture(u_tex, uv);
}
`

const BUILTIN_UNIFORMS = [
  'u_time', 'u_speed', 'u_hue', 'u_scale', 'u_brightness', 'u_strobe',
  'u_bass', 'u_mid', 'u_treble', 'u_beat', 'u_res',
]

const POST_UNIFORMS = [
  'u_scene', 'u_feedback', 'u_time', 'u_res',
  'u_bass', 'u_mid', 'u_treble', 'u_beat', 'u_level',
  'u_pedalType', 'u_pedalOn', 'u_pedalWet',
  'u_pedalP0', 'u_pedalP1', 'u_pedalP2', 'u_pedalP3',
]

export class VisualRenderer {
  private gl: WebGL2RenderingContext
  private builtinProg: WebGLProgram
  private isfProg: WebGLProgram | null = null
  private postProg: WebGLProgram
  private copyProg: WebGLProgram
  private prog: WebGLProgram
  private u: Record<string, WebGLUniformLocation | null> = {}
  private postU: Record<string, WebGLUniformLocation | null> = {}
  private copyU: Record<string, WebGLUniformLocation | null> = {}
  private mode: 'builtin' | 'isf' = 'builtin'
  private isfId: string | null = null
  private lastTime = 0
  private frameIndex = 0
  private pedals: PedalInstance[] = []

  // Offscreen targets: scene (shader output) + ping-pong feedback.
  private targetW = 0
  private targetH = 0
  private sceneTex: WebGLTexture | null = null
  private sceneFbo: WebGLFramebuffer | null = null
  private fbTex: (WebGLTexture | null)[] = [null, null]
  private fbFbo: (WebGLFramebuffer | null)[] = [null, null]
  private fbWrite = 0

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false })
    if (!gl) throw new Error('WebGL2 not available')
    this.gl = gl

    this.builtinProg = this.link(VERT, FRAG)
    this.postProg = this.link(VERT, POST_FRAG)
    this.copyProg = this.link(VERT, COPY_FRAG)
    this.prog = this.builtinProg
    this.useProgram(this.builtinProg, BUILTIN_UNIFORMS)

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    )
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  }

  get currentShaderId(): string {
    return this.mode === 'isf' ? this.isfId ?? 'builtin' : 'builtin'
  }

  /** Pedal chain for the post pass (order matters). */
  setPedals(chain: PedalInstance[]) {
    this.pedals = chain.slice(0, 8)
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s) ?? 'unknown shader error'
      gl.deleteShader(s)
      throw new Error(`Shader compile failed: ${log}`)
    }
    return s
  }

  private link(vertSrc: string, fragSrc: string): WebGLProgram {
    const gl = this.gl
    const vs = this.compile(gl.VERTEX_SHADER, vertSrc)
    const fs = this.compile(gl.FRAGMENT_SHADER, fragSrc)
    const prog = gl.createProgram()!
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) ?? 'unknown link error'
      gl.deleteProgram(prog)
      throw new Error(`Shader link failed: ${log}`)
    }
    return prog
  }

  private useProgram(prog: WebGLProgram, uniformNames: string[]) {
    const gl = this.gl
    this.prog = prog
    this.u = {}
    for (const name of uniformNames) {
      this.u[name] = gl.getUniformLocation(prog, name)
    }
  }

  /** Switch back to the built-in kaleidoscope shader. */
  setBuiltin() {
    if (this.mode === 'builtin') return
    this.mode = 'builtin'
    this.isfId = null
    this.useProgram(this.builtinProg, BUILTIN_UNIFORMS)
  }

  /**
   * Compile and switch to an installed ISF shader. Throws with the
   * compiler log on failure and leaves the current program running,
   * so the caller can fall back to built-in.
   */
  setIsf(shader: IsfShader) {
    if (this.mode === 'isf' && this.isfId === shader.id) return
    const prog = this.link(VERT, shader.adapted)
    const names = [
      'TIME', 'TIMEDELTA', 'RENDERSIZE', 'DATE', 'FRAMEINDEX', 'PASSINDEX',
      'u_bass', 'u_mid', 'u_treble', 'u_beat', 'u_level',
      ...shader.inputs.map((i) => i.name),
    ]
    if (this.isfProg) this.gl.deleteProgram(this.isfProg)
    this.isfProg = prog
    this.mode = 'isf'
    this.isfId = shader.id
    this.useProgram(prog, names)
  }

  private makeTexture(w: number, h: number): WebGLTexture {
    const gl = this.gl
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return tex
  }

  private makeFbo(tex: WebGLTexture): WebGLFramebuffer {
    const gl = this.gl
    const fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return fbo
  }

  private ensureTargets(w: number, h: number) {
    if (w === this.targetW && h === this.targetH && this.sceneFbo) return
    const gl = this.gl
    for (const tex of [this.sceneTex, ...this.fbTex]) if (tex) gl.deleteTexture(tex)
    for (const fbo of [this.sceneFbo, ...this.fbFbo]) if (fbo) gl.deleteFramebuffer(fbo)
    this.targetW = w
    this.targetH = h
    this.sceneTex = this.makeTexture(w, h)
    this.sceneFbo = this.makeFbo(this.sceneTex)
    this.fbTex = [this.makeTexture(w, h), this.makeTexture(w, h)]
    this.fbFbo = [this.makeFbo(this.fbTex[0]!), this.makeFbo(this.fbTex[1]!)]
    // Start the feedback textures black so the delay pedal has
    // nothing stale to trail on the first frames.
    for (const fbo of this.fbFbo) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  private sizeCanvas(): { w: number; h: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.max(2, Math.floor(this.canvas.clientWidth * dpr))
    const h = Math.max(2, Math.floor(this.canvas.clientHeight * dpr))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    this.ensureTargets(w, h)
    return { w, h }
  }

  private drawBuiltin(params: Params, audio: AudioLevels, time: number, w: number, h: number) {
    const gl = this.gl
    if (this.mode !== 'builtin') this.setBuiltin()
    gl.useProgram(this.prog)
    gl.uniform1f(this.u.u_time, time)
    gl.uniform1f(this.u.u_speed, params.speed)
    gl.uniform1f(this.u.u_hue, params.hue)
    gl.uniform1f(this.u.u_scale, params.scale)
    gl.uniform1f(this.u.u_brightness, params.brightness)
    gl.uniform1f(this.u.u_strobe, params.strobe)
    gl.uniform1f(this.u.u_bass, audio.bass)
    gl.uniform1f(this.u.u_mid, audio.mid)
    gl.uniform1f(this.u.u_treble, audio.treble)
    gl.uniform1f(this.u.u_beat, audio.beat)
    gl.uniform2f(this.u.u_res, w, h)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  private drawIsf(
    shader: IsfShader,
    values: Record<string, IsfValue>,
    audio: AudioLevels,
    time: number,
    w: number,
    h: number,
  ) {
    const gl = this.gl
    if (this.mode !== 'isf' || this.isfId !== shader.id) {
      this.setIsf(shader) // throws on compile failure; caller falls back
    }
    const timeDelta = Math.max(0, time - this.lastTime)
    this.lastTime = time
    this.frameIndex += 1
    const now = new Date()
    const date = [
      now.getFullYear(),
      now.getMonth() + 1,
      now.getDate(),
      now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds(),
    ]

    gl.useProgram(this.prog)
    gl.uniform1f(this.u.TIME, time)
    gl.uniform1f(this.u.TIMEDELTA, timeDelta)
    gl.uniform2f(this.u.RENDERSIZE, w, h)
    gl.uniform4f(this.u.DATE, date[0], date[1], date[2], date[3])
    gl.uniform1f(this.u.FRAMEINDEX, this.frameIndex)
    gl.uniform1f(this.u.PASSINDEX, 0)
    gl.uniform1f(this.u.u_bass, audio.bass)
    gl.uniform1f(this.u.u_mid, audio.mid)
    gl.uniform1f(this.u.u_treble, audio.treble)
    gl.uniform1f(this.u.u_beat, audio.beat)
    gl.uniform1f(this.u.u_level, audio.level)

    for (const input of shader.inputs) {
      const loc = this.u[input.name]
      if (!loc) continue
      const v = isfInputValue(input, values[input.name], audio)
      switch (input.type) {
        case 'float':
        case 'long':
        case 'audio':
        case 'event':
          gl.uniform1f(loc, typeof v === 'number' ? v : 0)
          break
        case 'bool':
          gl.uniform1i(loc, v === true ? 1 : 0)
          break
        case 'color': {
          const c = Array.isArray(v) ? v : [1, 1, 1, 1]
          if (c.length >= 4) gl.uniform4f(loc, c[0], c[1], c[2], c[3])
          else gl.uniform3f(loc, c[0], c[1], c[2])
          break
        }
        case 'point2D': {
          const p = Array.isArray(v) ? v : [0.5, 0.5]
          gl.uniform2f(loc, p[0], p[1])
          break
        }
      }
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  /** Pedalboard post pass: scene texture -> pedals -> feedback FBO. */
  private runPost(audio: AudioLevels, time: number, w: number, h: number) {
    const gl = this.gl
    const read = this.fbWrite === 0 ? 1 : 0
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbFbo[this.fbWrite])
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.postProg)
    if (!this.postU.u_scene) {
      for (const name of POST_UNIFORMS) {
        // Array uniforms must be queried as name[0].
        const query = name.startsWith('u_pedal') ? `${name}[0]` : name
        this.postU[name] = gl.getUniformLocation(this.postProg, query)
      }
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex)
    gl.uniform1i(this.postU.u_scene, 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.fbTex[read])
    gl.uniform1i(this.postU.u_feedback, 1)
    gl.uniform1f(this.postU.u_time, time)
    gl.uniform2f(this.postU.u_res, w, h)
    gl.uniform1f(this.postU.u_bass, audio.bass)
    gl.uniform1f(this.postU.u_mid, audio.mid)
    gl.uniform1f(this.postU.u_treble, audio.treble)
    gl.uniform1f(this.postU.u_beat, audio.beat)
    gl.uniform1f(this.postU.u_level, audio.level)

    const type = new Int32Array(8)
    const on = new Float32Array(8)
    const wet = new Float32Array(8)
    const p0 = new Float32Array(8)
    const p1 = new Float32Array(8)
    const p2 = new Float32Array(8)
    const p3 = new Float32Array(8)
    this.pedals.forEach((pedal, i) => {
      if (i >= 8) return
      const [a, b, c, d] = pedalKnobValues(pedal)
      type[i] = PEDAL_TYPE_ID[pedal.type]
      on[i] = pedal.enabled ? 1 : 0
      wet[i] = pedal.wet
      p0[i] = a
      p1[i] = b
      p2[i] = c
      p3[i] = d
    })
    gl.uniform1iv(this.postU.u_pedalType, type)
    gl.uniform1fv(this.postU.u_pedalOn, on)
    gl.uniform1fv(this.postU.u_pedalWet, wet)
    gl.uniform1fv(this.postU.u_pedalP0, p0)
    gl.uniform1fv(this.postU.u_pedalP1, p1)
    gl.uniform1fv(this.postU.u_pedalP2, p2)
    gl.uniform1fv(this.postU.u_pedalP3, p3)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    // Copy the post-processed frame to the screen.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.copyProg)
    if (!this.copyU.u_tex) {
      this.copyU.u_tex = gl.getUniformLocation(this.copyProg, 'u_tex')
      this.copyU.u_res = gl.getUniformLocation(this.copyProg, 'u_res')
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.fbTex[this.fbWrite])
    gl.uniform1i(this.copyU.u_tex, 0)
    gl.uniform2f(this.copyU.u_res, w, h)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    this.fbWrite = read
  }

  render(params: Params, audio: AudioLevels, time: number) {
    const gl = this.gl
    const { w, h } = this.sizeCanvas()
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo)
    gl.viewport(0, 0, w, h)
    this.drawBuiltin(params, audio, time, w, h)
    this.runPost(audio, time, w, h)
  }

  renderIsf(
    shader: IsfShader,
    values: Record<string, IsfValue>,
    audio: AudioLevels,
    time: number,
  ) {
    const gl = this.gl
    const { w, h } = this.sizeCanvas()
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo)
    gl.viewport(0, 0, w, h)
    this.drawIsf(shader, values, audio, time, w, h)
    this.runPost(audio, time, w, h)
  }
}
