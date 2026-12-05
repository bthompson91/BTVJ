import type { AudioLevels, Params } from './types'

// Raw WebGL2 fullscreen-quad GLSL visual. No Three.js dependency —
// the whole visual is one fragment shader, which is the part a VJ
// actually wants to swap / extend with new shaders later.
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

export class VisualRenderer {
  private gl: WebGL2RenderingContext
  private prog: WebGLProgram
  private u: Record<string, WebGLUniformLocation | null> = {}

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false })
    if (!gl) throw new Error('WebGL2 not available')
    this.gl = gl

    const vs = this.compile(gl.VERTEX_SHADER, VERT)
    const fs = this.compile(gl.FRAGMENT_SHADER, FRAG)
    const prog = gl.createProgram()!
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('Shader link failed: ' + gl.getProgramInfoLog(prog))
    }
    this.prog = prog

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    )
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

    for (const name of [
      'u_time', 'u_speed', 'u_hue', 'u_scale', 'u_brightness', 'u_strobe',
      'u_bass', 'u_mid', 'u_treble', 'u_beat', 'u_res',
    ]) {
      this.u[name] = gl.getUniformLocation(prog, name)
    }
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(s))
    }
    return s
  }

  render(params: Params, audio: AudioLevels, time: number) {
    const gl = this.gl
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.floor(this.canvas.clientWidth * dpr)
    const h = Math.floor(this.canvas.clientHeight * dpr)
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    gl.viewport(0, 0, w, h)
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
}
