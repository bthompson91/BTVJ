import type { AudioLevels, Params } from './types'
import {
  homographyFromCorners,
  type MapSurface,
  type TestPattern,
} from './mapping'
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
import { fitRect, type CanvasState, type FitMode } from './canvas'
import { generatorMode, type GeneratorId, type GeneratorParams } from './generators'
import { DEFAULT_CAMERA, isCameraIdentity, type CameraState } from './gamepad'


// Raw WebGL2 fullscreen-quad GLSL visuals. No Three.js dependency.
//
// Signal path (v0.3 — A/B decks):
//   deck A: shader (built-in / ISF) | video clip | live camera
//     -> rendered into deck A's scene texture
//     -> deck A's pedalboard post pass (GLSL, GPU), ping-pong
//        feedback texture so the delay pedal can trail
//   deck B: same, into deck B's textures
//   -> mix pass: crossfade between the two post-processed decks
//     -> canvas
// Pedals therefore apply identically to shaders, clips and camera,
// and identically in the preview and the output window (both windows
// run the same renderer; the control window sends the deck state
// over in VisualState every frame).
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
// 5 chorus, 6 flanger, 7 phaser, 8 compressor, 9 vhs, 10 chroma,
// 11 blur, 12 pixelate, 13 posterize, 14 invert, 15 vignette,
// 16 scanlines, 17 huesat (see pedals.ts).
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

// Cheap deterministic hash for the VHS/noise effects.
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec4 applyPedal(int type, vec4 col, vec2 uv, float p0, float p1, float p2, float p3) {
  if (type == 1) {
    // distortion: tanh soft-clip, tone blends toward luminance,
    // level = output gain (p2). Knobs: drive / tone / level.
    vec3 d = tanh(col.rgb * p0);
    d = d / max(tanh(p0), 0.001);
    float l = dot(d, LUM);
    return vec4(mix(vec3(l), d, p1) * p2, col.a);
  }
  if (type == 2) {
    // overdrive: gentler clip, keeps some of the original.
    // Tone blends the clipped signal toward luminance, level is
    // output gain. Knobs: drive / tone / level.
    vec3 d = tanh(col.rgb * p0 * 0.6);
    float l = dot(d, LUM);
    vec3 t = mix(vec3(l), d, p1) * p2;
    return vec4(mix(col.rgb, t, 0.85), col.a);
  }
  if (type == 3) {
    // bitcrusher: quantised UV (sample-rate hold) + quantised colour.
    // Knobs: bits / hold / level.
    vec2 uvq = floor(uv * p1) / p1;
    vec4 c = texture(u_scene, uvq);
    float levels = pow(2.0, p0);
    c.rgb = floor(c.rgb * levels) / levels * p2;
    return c;
  }
  if (type == 4) {
    // delay: feedback trails from the previous post-processed frame.
    // Knobs: feedback / time / level (echo level).
    vec2 uv2 = uv + vec2(sin(u_time * 2.0 + p1 * 6.2831) * 0.01 * p1, 0.0);
    vec4 echo = texture(u_feedback, uv2);
    return mix(col, echo, p0 * 0.85 * p2);
  }
  if (type == 5) {
    // chorus: two detuned copies, LFO-modulated offsets.
    // Knobs: rate / depth / mix (mix 2/3 reproduces the old fixed blend).
    float o = p1 * 0.02 * sin(u_time * p0 * 6.2831);
    vec4 a = texture(u_scene, uv + vec2(o, 0.0));
    vec4 b = texture(u_scene, uv - vec2(o * 0.7, 0.0));
    return mix(col, (a + b) * 0.5, p2);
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
  // ---- v0.4 video FX pedals (9-17) ----
  if (type == 9) {
    // VHS tracking: per-row horizontal jitter + dropout bands + noise
    float row = floor(uv.y * u_res.y);
    float jit = (hash21(vec2(row, floor(u_time * 24.0))) - 0.5) * p0 * 0.03;
    vec4 c = texture(u_scene, uv + vec2(jit, 0.0));
    float d = hash21(vec2(row, floor(u_time * 8.0)));
    if (d < p1) {
      float n = hash21(uv * u_res + fract(u_time));
      c.rgb = vec3(n);
    }
    c.rgb += (hash21(uv * u_res + u_time) - 0.5) * p2 * 0.4;
    return c;
  }
  if (type == 10) {
    // chromatic aberration: red/blue pulled apart horizontally.
    // Knobs: amount / edge (shift grows toward the edges when 1,
    // uniform when 0) / green (green-channel shift).
    float edge = mix(1.0, distance(uv, vec2(0.5)) * 2.0, p1);
    float r = texture(u_scene, uv + vec2(p0 * edge, 0.0)).r;
    float g = texture(u_scene, uv + vec2(p2 * edge, 0.0)).g;
    float b = texture(u_scene, uv - vec2(p0 * edge, 0.0)).b;
    return vec4(r, g, b, col.a);
  }
  if (type == 11) {
    // blur: 9-tap box blur. Knobs: amount (radius) / bright
    // (post gain) / soft (blend toward a 3x-wider halo tap).
    vec2 step = vec2(p0) / u_res;
    vec3 acc = vec3(0.0);
    vec3 wide = vec3(0.0);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec2 o = vec2(float(x), float(y));
        acc += texture(u_scene, uv + o * step).rgb;
        wide += texture(u_scene, uv + o * step * 3.0).rgb;
      }
    }
    return vec4(mix(acc / 9.0, wide / 9.0, p2) * p1, col.a);
  }
  if (type == 12) {
    // pixelate: quantise UV into blocks (colour untouched).
    // Knobs: block size / aspect (block height ratio) / offset
    // (grid phase, in fractions of a block).
    vec2 grid = vec2(p0, p0 * u_res.y / u_res.x / p1);
    vec2 uvq = (floor(uv * grid + vec2(p2)) + 0.5) / grid;
    return texture(u_scene, uvq);
  }
  if (type == 13) {
    // posterize: quantise colour levels.
    // Knobs: levels / dither (hash noise before quantising) / gamma.
    vec3 c = pow(max(col.rgb, vec3(0.0)), vec3(p2));
    c += (hash21(uv * u_res + fract(u_time)) - 0.5) * p1 / max(p0, 1.0);
    return vec4(floor(clamp(c, 0.0, 1.0) * p0) / p0, col.a);
  }
  if (type == 14) {
    // invert. Knobs: amount / solarize (only pixels brighter
    // than this invert — 0 = everything, like before) / saturation.
    float l = dot(col.rgb, LUM);
    vec3 inv = mix(col.rgb, vec3(1.0) - col.rgb, step(p1, l));
    vec3 c = mix(col.rgb, inv, p0);
    float ll = dot(c, LUM);
    return vec4(mix(vec3(ll), c, p2), col.a);
  }
  if (type == 15) {
    // vignette: darkened corners.
    // Knobs: amount / size (where the falloff starts) / feather.
    float d = distance(uv, vec2(0.5));
    return vec4(col.rgb * (1.0 - p0 * smoothstep(p1, p1 + p2, d)), col.a);
  }
  if (type == 16) {
    // scanlines / CRT: barrel curve + scanlines + flicker
    vec2 cc = uv - 0.5;
    float r2 = dot(cc, cc);
    vec2 duv = uv + cc * r2 * p1 * 0.35;
    vec4 c = texture(u_scene, duv);
    float scan = 0.5 + 0.5 * sin(duv.y * u_res.y * 3.14159);
    c.rgb *= mix(1.0, 0.55 + 0.45 * scan, p0);
    c.rgb *= 1.0 - p2 * 0.08 * (0.5 + 0.5 * sin(u_time * 47.0));
    return c;
  }
  if (type == 17) {
    // hue / saturation: YIQ hue rotation, then saturation.
    // Knobs: hue / saturation / bright.
    vec3 yiq = mat3(0.299, 0.587, 0.114,
                    0.596, -0.274, -0.322,
                    0.211, -0.523, 0.312) * col.rgb;
    float ang = p0 * 3.14159;
    float ca = cos(ang);
    float sa = sin(ang);
    vec3 rot = vec3(yiq.x, yiq.y * ca - yiq.z * sa, yiq.y * sa + yiq.z * ca);
    vec3 c = mat3(1.0, 0.956, 0.619,
                  1.0, -0.272, -0.647,
                  1.0, -1.106, 1.703) * rot;
    float l = dot(c, LUM);
    return vec4(mix(vec3(l), c, p1) * p2, col.a);
  }
  if (type == 18) {
    // mask pedal (v0.5): rect / ellipse cut-out of the picture.
    // Knobs: shape (0 rect, 1 ellipse) / feather / size.
    // (Invert was dropped in v0.8.1 — it lives on mapping surfaces.)
    // Outside the mask goes to black.
    float m;
    if (p0 < 0.5) {
      vec2 d = abs(uv - 0.5) - vec2(p2 * 0.5, p2 * 0.5 * u_res.y / u_res.x);
      float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
      m = 1.0 - smoothstep(-p1, 0.0, dist);
    } else {
      vec2 d = (uv - 0.5) / vec2(p2 * 0.5, p2 * 0.5 * u_res.y / u_res.x);
      float dist = length(d) - 1.0;
      m = 1.0 - smoothstep(-p1 * 2.0, 0.0, dist);
    }
    return vec4(col.rgb * m, col.a);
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

// Video deck: draw the current frame of a clip / camera into the
// deck's scene texture (cover-fit, so it fills the frame).
const VIDEO_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D u_video;
uniform vec2 u_res;
uniform vec2 u_videoRes;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  // Cover-fit: scale the video so it fills the frame, cropping the rest.
  float frameAspect = u_res.x / u_res.y;
  float videoAspect = u_videoRes.x / max(u_videoRes.y, 1.0);
  vec2 scale = vec2(1.0);
  if (frameAspect > videoAspect) scale.y = videoAspect / frameAspect;
  else scale.x = frameAspect / videoAspect;
  vec2 vuv = (uv - 0.5) * scale + 0.5;
  outColor = texture(u_video, vuv);
}
`


// v0.7 FPS camera pass: the deck's scene texture, flown like a
// camera — strafe pan (u_pan), dolly zoom (u_zoom), yaw rotation
// (u_rot). Runs after the deck source is drawn and before the
// pedal chain, so the pedals see the moved image, and it works
// for every source kind (built-in / ISF / generator / clip /
// camera) because it transforms the rendered texture, not the
// shader. UVs are aspect-corrected so a pan feels the same in
// both directions; samples outside the frame read black.
const CAM_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D u_scene;
uniform vec2 u_res;
uniform vec2 u_pan;
uniform float u_zoom;
uniform float u_rot;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 aspect = vec2(u_res.x / u_res.y, 1.0);
  // Centre, aspect-correct, rotate (yaw), zoom (dolly), pan.
  vec2 p = (uv - 0.5) * aspect;
  float c = cos(u_rot);
  float s = sin(u_rot);
  p = mat2(c, -s, s, c) * p;
  p = p / u_zoom + u_pan * aspect;
  vec2 suv = p / aspect + 0.5;
  if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) {
    outColor = vec4(0.0, 0.0, 0.0, 1.0);
  } else {
    outColor = texture(u_scene, suv);
  }
}
`

// Generative sources (v0.6): one program, mode uniform. Sound-reactive
// where sensible — bass pumps scale, beat flashes, treble shifts hue.
const GEN_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform float u_time;
uniform float u_speed;
uniform float u_density;
uniform float u_hue;
uniform float u_bass;
uniform float u_mid;
uniform float u_treble;
uniform float u_beat;
uniform vec2 u_res;
uniform int u_mode;
vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float t = u_time * u_speed;
  float r = length(p);
  float a = atan(p.y, p.x);
  float hue = fract(u_hue + u_treble * 0.2);
  vec3 col = vec3(0.0);
  if (u_mode == 0) {
    // Lines: moving scanlines.
    float n = 6.0 * u_density;
    float v = 0.5 + 0.5 * sin((uv.y * n + t * 0.8) * 6.2831);
    col = hsv2rgb(vec3(hue, 0.8, v * (0.4 + u_bass * 0.6)));
  } else if (u_mode == 1) {
    // Line Landscape: animated noise lines.
    float lines = 24.0 * u_density;
    float y = uv.y + (noise(vec2(uv.x * 4.0, t * 0.3)) - 0.5) * 0.35;
    float v = smoothstep(0.02, 0.0, abs(fract(y * lines) - 0.5) - 0.42);
    col = hsv2rgb(vec3(fract(hue + uv.x * 0.3), 0.85, v * (0.5 + u_beat * 0.5)));
  } else if (u_mode == 2) {
    // Blobs: 4 blobs.
    float f = 0.0;
    for (int i = 0; i < 4; i++) {
      float fi = float(i);
      vec2 c = vec2(sin(t * 0.7 + fi * 1.7) * 0.35, cos(t * 0.5 + fi * 2.3) * 0.3);
      f += 0.02 / (length(p - c) + 0.02);
    }
    float v = smoothstep(0.8, 1.6, f);
    col = hsv2rgb(vec3(fract(hue + f * 0.05), 0.9, v));
  } else if (u_mode == 3) {
    // Spiral.
    float turns = 3.0 * u_density;
    float v = 0.5 + 0.5 * sin(a * turns + r * 18.0 - t * 2.0 + u_beat * 3.0);
    v *= 1.0 - smoothstep(0.1, 0.9, r);
    col = hsv2rgb(vec3(fract(hue + r * 0.4), 0.85, v));
  } else if (u_mode == 4) {
    // Checkerboard, scrolling on the beat.
    vec2 g = floor((uv + vec2(t * 0.05 * u_beat, 0.0)) * vec2(8.0 * u_density, 8.0 * u_density * u_res.y / u_res.x));
    float chk = mod(g.x + g.y, 2.0);
    col = mix(vec3(0.05), hsv2rgb(vec3(hue, 0.7, 0.9)), chk);
  } else if (u_mode == 5) {
    // Gradient wash.
    vec3 c1 = hsv2rgb(vec3(hue, 0.8, 0.9));
    vec3 c2 = hsv2rgb(vec3(fract(hue + 0.45), 0.8, 0.7));
    float m = 0.5 + 0.5 * sin(uv.x * 3.14159 + t * 0.4 + uv.y * 1.5);
    col = mix(c1, c2, m);
  } else if (u_mode == 6) {
    // Grid.
    vec2 g = abs(fract(uv * vec2(12.0 * u_density, 12.0 * u_density * u_res.y / u_res.x)) - 0.5);
    float line = step(0.46, max(g.x, g.y));
    col = hsv2rgb(vec3(hue, 0.6, 0.15 + line * 0.8));
  } else if (u_mode == 7) {
    // Rings pulsing out.
    float v = 0.5 + 0.5 * sin(r * 24.0 * u_density - t * 3.0 - u_beat * 4.0);
    v *= 1.0 - smoothstep(0.4, 1.0, r);
    col = hsv2rgb(vec3(fract(hue + r * 0.3), 0.85, v));
  } else if (u_mode == 8) {
    // Sine Wave ribbons.
    float v = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float y = 0.5 + 0.18 * sin(uv.x * 6.0 * u_density + t * 1.5 + fi * 2.1 + u_bass * 2.0);
      v += 0.35 * (1.0 - smoothstep(0.0, 0.03 + 0.02 * u_mid, abs(uv.y - y)));
    }
    col = hsv2rgb(vec3(fract(hue + uv.x * 0.2), 0.8, clamp(v, 0.0, 1.0)));
  } else if (u_mode == 9) {
    // Static: TV noise (flat per-frame hash — the light version;
    // TV Snow below is the heavy authentic one).
    float n = hash21(uv * u_res + fract(t * 60.0));
    col = vec3(n);
  } else if (u_mode == 10) {
    // Solid Colour.
    col = hsv2rgb(vec3(u_hue, 0.85, 0.9));
  } else if (u_mode == 11) {
    // TV Snow: the untuned-TV look — coarse grain + fine grain,
    // slow vertical roll, occasional horizontal tear band. Bass
    // pumps the brightness; density sets the grain size.
    float roll = fract(t * 0.045);
    float ry = fract(uv.y + roll * 0.12);
    float tearY = fract(t * 0.13 + 0.37);
    float tearAmp = hash21(vec2(floor(t * 6.0), 7.0)) - 0.5;
    float tearBand = smoothstep(0.03, 0.0, abs(ry - tearY));
    float tear = tearBand * tearAmp * 0.25;
    vec2 suv = vec2(fract(uv.x + tear), ry);
    float cell = 0.28 / max(u_density, 0.25);
    float coarse = hash21(floor(suv * u_res * cell) + fract(t * 24.0));
    float fine = hash21(suv * u_res + fract(t * 60.0));
    float n = clamp(coarse * 0.65 + fine * 0.55, 0.0, 1.0);
    n *= 0.72 + u_bass * 0.45;
    col = vec3(n);
  } else if (u_mode == 12) {
    // Colour Bars: the 7-bar broadcast test pattern — white,
    // yellow, cyan, green, magenta, red, blue, in that order —
    // with a pluge strip along the bottom (density sets the
    // strip height). Hue rotates the bars; the beat breathes
    // the brightness a touch. Static by design: it is a test card.
    vec3 bars[7];
    bars[0] = vec3(1.0, 1.0, 1.0);
    bars[1] = vec3(1.0, 1.0, 0.0);
    bars[2] = vec3(0.0, 1.0, 1.0);
    bars[3] = vec3(0.0, 1.0, 0.0);
    bars[4] = vec3(1.0, 0.0, 1.0);
    bars[5] = vec3(1.0, 0.0, 0.0);
    bars[6] = vec3(0.0, 0.0, 1.0);
    float stripH = clamp(0.14 * u_density, 0.0, 0.3);
    vec3 bar = bars[clamp(int(floor(uv.x * 7.0)), 0, 6)];
    if (uv.y > 1.0 - stripH) {
      // Pluge strip: black, dark grey, white, black quarters.
      float q = floor(uv.x * 4.0);
      bar = q < 1.0 ? vec3(0.0) : q < 2.0 ? vec3(0.08) : q < 3.0 ? vec3(1.0) : vec3(0.0);
    }
    // Hue rotation in YIQ (hue slider centred = no shift).
    vec3 yiq = mat3(0.299, 0.587, 0.114,
                    0.596, -0.274, -0.322,
                    0.211, -0.523, 0.312) * bar;
    float ang = (u_hue - 0.5) * 1.5708;
    float ca = cos(ang);
    float sa = sin(ang);
    vec3 rot = vec3(yiq.x, yiq.y * ca - yiq.z * sa, yiq.y * sa + yiq.z * ca);
    col = mat3(1.0, 0.956, 0.619,
               1.0, -0.272, -0.647,
               1.0, -1.106, 1.703) * rot;
    col *= 0.94 + u_beat * 0.06;
  } else {
    // Grid Test Pattern: alignment grid. Even divisions (density
    // sets the count), brighter major lines every 4th, centre
    // cross that flashes on the beat, centre ring, corner marks,
    // outer frame. Hue tints the lines.
    float divs = 16.0 * u_density;
    vec2 aspect = vec2(divs, divs * u_res.y / u_res.x);
    vec2 g = abs(fract(uv * aspect) - 0.5);
    float minor = step(0.47, max(g.x, g.y));
    vec2 g4 = abs(fract(uv * aspect * 0.25) - 0.5);
    float major = step(0.46, max(g4.x, g4.y));
    float cross = clamp(
      (1.0 - smoothstep(0.0, 0.004, abs(uv.x - 0.5))) +
      (1.0 - smoothstep(0.0, 0.004, abs(uv.y - 0.5))), 0.0, 1.0);
    float ring = 1.0 - smoothstep(0.0, 0.008,
      abs(length((uv - 0.5) * vec2(u_res.x / u_res.y, 1.0)) - 0.2));
    float dcorner = min(min(length(uv - vec2(0.06, 0.06)), length(uv - vec2(0.94, 0.06))),
      min(length(uv - vec2(0.06, 0.94)), length(uv - vec2(0.94, 0.94))));
    float cmark = 1.0 - smoothstep(0.008, 0.014, dcorner);
    float frame = step(0.985, max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0);
    float v = 0.08 + minor * 0.4 + major * 0.35 +
      cross * (0.45 + u_beat * 0.5) + ring * 0.5 + cmark * 0.7 + frame * 0.8;
    col = hsv2rgb(vec3(hue, 0.45, clamp(v, 0.0, 1.0)));
  }
  outColor = vec4(col, 1.0);
}
`

// Composite pass (v0.6): 4 layers, per-layer blend mode, opacity,
// solo/bypass and a per-layer transition (reveal/warp/pixelate).
// Layer 0 is the base; A/B crossfade is folded into layer
// opacities by the caller (A *= 1-xfade, B *= xfade).
const COMP_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D u_tex[4];
uniform int u_blend[4];
uniform float u_op[4];
uniform int u_transType[4];
uniform float u_transProg[4];
uniform float u_transP0[4];
uniform float u_transP1[4];
uniform vec2 u_res;
vec3 blendMode(vec3 base, vec3 src, int mode, float op) {
  if (mode == 1) return mix(base, base * src, op); // multiply
  if (mode == 2) return mix(base, 1.0 - (1.0 - base) * (1.0 - src), op); // screen
  if (mode == 3) return mix(base, max(base, src), op); // lighten
  if (mode == 4) return mix(base, min(base, src), op); // darken
  if (mode == 5) return mix(base, abs(base - src), op); // difference
  if (mode == 6) { // luma key: bright parts of the layer show
    float l = dot(src, vec3(0.2126, 0.7152, 0.0722));
    return mix(base, src, op * smoothstep(0.08, 0.5, l));
  }
  if (mode == 7) return mix(base, src, op); // alpha (normal over)
  if (mode == 8) return mix(base, base * 0.5 + src * 0.5, op); // 50Add
  return base + src * op; // 0 add (default)
}
// Transition transform for one layer: returns the sampling UV and
// writes the reveal alpha. Pure maths — no sampler here, so the
// caller can sample each texture with a constant index (some GL
// drivers reject sampler arrays indexed by a loop variable).
vec2 transUv(vec2 uv, int tt, float prog, float p0, float p1, out float tAlpha) {
  tAlpha = 1.0;
  vec2 tuv = uv;
  if (prog >= 1.0) return tuv;
  if (tt == 0) {
    tAlpha = prog; // fade
  } else if (tt == 1) {
    float edge = mix(prog, 1.0 - prog, step(0.5, p0));
    if (uv.x > edge) tAlpha = 0.0;
  } else if (tt == 2) {
    float slats = max(2.0, p0);
    if (fract(uv.y * slats) > prog) tAlpha = 0.0;
  } else if (tt == 3) {
    float d = p0 > 0.5
      ? max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0
      : length((uv - 0.5) * vec2(u_res.x / u_res.y, 1.0)) * 2.0;
    tAlpha = 1.0 - smoothstep(prog - p1, prog, d);
  } else if (tt == 4) {
    float k = (1.0 - prog) * p0 * 0.6;
    vec2 cc = uv - 0.5;
    tuv = uv + cc * dot(cc, cc) * k * 8.0;
  } else if (tt == 5) {
    float blocks = mix(p0, 256.0, prog);
    tuv = (floor(uv * blocks) + 0.5) / blocks;
  } else if (tt == 6) {
    vec2 off = p0 < 0.5 ? vec2(1.0 - prog, 0.0)
      : p0 < 1.5 ? vec2(prog - 1.0, 0.0)
      : p0 < 2.5 ? vec2(0.0, 1.0 - prog)
      : vec2(0.0, prog - 1.0);
    tuv = uv + off;
    if (tuv.x < 0.0 || tuv.x > 1.0 || tuv.y < 0.0 || tuv.y > 1.0) tAlpha = 0.0;
  } else if (tt == 7) {
    float diag = (uv.x + uv.y * p0) / (1.0 + p0);
    tAlpha = smoothstep(prog - 0.15, prog, diag);
  }
  return tuv;
}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  float a0, a1, a2, a3;
  vec2 t0 = transUv(uv, u_transType[0], u_transProg[0], u_transP0[0], u_transP1[0], a0);
  vec2 t1 = transUv(uv, u_transType[1], u_transProg[1], u_transP0[1], u_transP1[1], a1);
  vec2 t2 = transUv(uv, u_transType[2], u_transProg[2], u_transP0[2], u_transP1[2], a2);
  vec2 t3 = transUv(uv, u_transType[3], u_transProg[3], u_transP0[3], u_transP1[3], a3);
  // Constant-index sampling (see note above).
  vec3 cols[4];
  cols[0] = texture(u_tex[0], clamp(t0, 0.0, 1.0)).rgb;
  cols[1] = texture(u_tex[1], clamp(t1, 0.0, 1.0)).rgb;
  cols[2] = texture(u_tex[2], clamp(t2, 0.0, 1.0)).rgb;
  cols[3] = texture(u_tex[3], clamp(t3, 0.0, 1.0)).rgb;
  float alphas[4];
  alphas[0] = a0; alphas[1] = a1; alphas[2] = a2; alphas[3] = a3;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    float op = u_op[i];
    if (op <= 0.0) continue;
    float effOp = op * alphas[i];
    if (i == 0) acc = cols[i] * effOp;
    else acc = blendMode(acc, cols[i], u_blend[i], effOp);
  }
  outColor = vec4(acc, 1.0);
}
`

// Fit-mode blit (v0.6): draw the canvas-size mix texture into the
// screen buffer at the fit rect (viewport set by the caller).
const BLIT_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D u_tex;
uniform vec4 u_view; // x, y, w, h of the drawn quad in buffer px
void main() {
  vec2 uv = (gl_FragCoord.xy - u_view.xy) / u_view.zw;
  // Flip Y: the mix texture is upright in GL, the viewport origin is
  // bottom-left, so the quad's top row is the texture's top row.
  outColor = texture(u_tex, vec2(uv.x, uv.y));
}
`

// Mix pass: crossfade between the two post-processed decks.
const MIX_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform float u_xfade;
uniform float u_opA;
uniform float u_opB;
uniform vec2 u_res;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec3 a = texture(u_a, uv).rgb * u_opA;
  vec3 b = texture(u_b, uv).rgb * u_opB;
  outColor = vec4(mix(a, b, u_xfade), 1.0);
}
`

// Mapping pass (v0.5): draw one surface's picture through a
// homography warp. The mix (or one deck) is sampled at the
// un-warped UV: dest = H * src, so src = inverse(H) * dest.
// Masks, CRT curl, edge blend, brightness/gamma and the test
// pattern all run in this pass, per surface. Outside the quad the
// fragment is discarded (the canvas is cleared black first).
const MAP_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D u_tex;
uniform sampler2D u_maskTex;
uniform vec2 u_res;
uniform mat3 u_homo;
uniform int u_maskSource;   // 0 shape, 1 luma, 2 deck mask texture
uniform int u_maskShape;    // 0 none, 1 rect, 2 ellipse, 3 polygon
uniform vec4 u_maskRect;    // x, y, w, h
uniform vec4 u_maskEllipse; // cx, cy, rx, ry
uniform vec2 u_maskPoly[8];
uniform int u_maskPolyCount;
uniform float u_maskFeather;
uniform float u_maskInvert;
uniform float u_maskThreshold;
uniform float u_maskSoft;
uniform float u_brightness;
uniform float u_gamma;
uniform int u_testPattern;  // 0 off, 1 grid, 2 checker, 3 crosshair
uniform float u_curl;
uniform vec4 u_blend;       // left, right, top, bottom widths
uniform vec4 u_inputRect;   // v0.6: which part of the canvas to sample
uniform int u_rotation;     // v0.6: input rotation 0 / 90 / 270
uniform vec2 u_canvasRes;   // v0.6: canvas size, for the 1px test border
uniform int u_fitMode;      // v0.6 Phase 2: 0 stretch, 1 fill, 2 fit
uniform float u_quadAspect; // output quad w/h in pixels (corner bbox)
uniform float u_inputAspect; // sampled input w/h in pixels (rotation-aware)

const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.000001), 0.0, 1.0);
  return length(pa - ba * h);
}

float polyMask(vec2 uv) {
  // Winding test + min distance to any edge (for the feather).
  bool inside = false;
  float mind = 10.0;
  for (int i = 0; i < 8; i++) {
    if (i >= u_maskPolyCount) break;
    vec2 a = u_maskPoly[i];
    vec2 b = u_maskPoly[(i + 1) % u_maskPolyCount];
    mind = min(mind, segDist(uv, a, b));
    if ((a.y > uv.y) != (b.y > uv.y)) {
      float xint = a.x + (uv.y - a.y) * (b.x - a.x) / (b.y - a.y);
      if (uv.x < xint) inside = !inside;
    }
  }
  float d = inside ? mind : -mind;
  return smoothstep(-u_maskFeather, 0.0, d);
}

float shapeMask(vec2 uv) {
  if (u_maskShape == 1) {
    vec2 d = abs(uv - vec2(u_maskRect.x + u_maskRect.z * 0.5, u_maskRect.y + u_maskRect.w * 0.5))
             - u_maskRect.zw * 0.5;
    float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
    return 1.0 - smoothstep(-u_maskFeather, 0.0, dist);
  }
  if (u_maskShape == 2) {
    vec2 d = (uv - u_maskEllipse.xy) / u_maskEllipse.zw;
    float dist = length(d) - 1.0;
    return 1.0 - smoothstep(-u_maskFeather * 2.0, 0.0, dist);
  }
  if (u_maskShape == 3) return polyMask(uv);
  return 1.0;
}

vec3 testPattern(vec2 uv, vec3 base) {
  if (u_testPattern == 1) {
    // Grid: lines every 0.1 UV, brighter every 0.5, corners marked.
    vec2 g = abs(fract(uv * 10.0) - 0.5);
    float line = step(0.46, max(g.x, g.y));
    vec2 g5 = abs(fract(uv * 2.0) - 0.5);
    float major = step(0.48, max(g5.x, g5.y));
    vec3 c = base * 0.15 + vec3(line * 0.5 + major * 0.5);
    float corner = step(0.92, max(abs(uv.x - 0.5), abs(uv.y - 0.5))) * 0.0;
    return c + vec3(corner);
  }
  if (u_testPattern == 2) {
    vec2 c = floor(uv * 10.0);
    float chk = mod(c.x + c.y, 2.0);
    return mix(vec3(0.08), vec3(0.9), chk);
  }
  // Crosshair: centre lines + rings, so you can see the centre move.
  float cx = 1.0 - smoothstep(0.0, 0.006, abs(uv.x - 0.5));
  float cy = 1.0 - smoothstep(0.0, 0.006, abs(uv.y - 0.5));
  float r = length(uv - 0.5);
  float ring = 1.0 - smoothstep(0.0, 0.01, abs(r - 0.25));
  float ring2 = 1.0 - smoothstep(0.0, 0.01, abs(r - 0.45));
  return base * 0.12 + vec3(max(max(cx, cy), max(ring, ring2)) * 0.85);
}

void main() {
  vec2 dest = gl_FragCoord.xy / u_res;
  vec3 s = inverse(u_homo) * vec3(dest, 1.0);
  vec2 uv = s.xy / s.z;
  if (s.z < 0.0001 || uv.x < -0.02 || uv.x > 1.02 || uv.y < -0.02 || uv.y > 1.02) discard;
  // v0.6 Phase 2 per-surface fit: how the input rect meets the quad.
  // Stretch (0) is the old behaviour — warp to the quad. Fill (1)
  // crops the input so it covers the quad with no distortion. Fit
  // (2) shows the whole input, letterboxed (outside = discard, and
  // the canvas was cleared black, so the bars stay black).
  if (u_fitMode == 1) {
    if (u_inputAspect > u_quadAspect) {
      uv.x = 0.5 + (uv.x - 0.5) * (u_quadAspect / u_inputAspect);
    } else {
      uv.y = 0.5 + (uv.y - 0.5) * (u_inputAspect / u_quadAspect);
    }
  } else if (u_fitMode == 2) {
    if (u_inputAspect > u_quadAspect) {
      uv.y = 0.5 + (uv.y - 0.5) * (u_inputAspect / u_quadAspect);
    } else {
      uv.x = 0.5 + (uv.x - 0.5) * (u_quadAspect / u_inputAspect);
    }
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
  }
  // v0.6 input rect + rotation: sample a sub-rectangle of the canvas.
  if (u_rotation == 90) uv = vec2(1.0 - uv.y, uv.x);
  else if (u_rotation == 270) uv = vec2(uv.y, 1.0 - uv.x);
  uv = u_inputRect.xy + uv * u_inputRect.zw;
  // CRT curl: barrel distortion on the source UV (curved-CRT style).
  if (u_curl > 0.001) {
    vec2 cc = uv - 0.5;
    uv = uv + cc * dot(cc, cc) * u_curl * 0.35;
  }
  vec3 col = texture(u_tex, uv).rgb;
  if (u_testPattern > 0) {
    col = testPattern(uv, col);
    // 1px border at canvas resolution, so a wall can be verified 1:1.
    float bx = min(uv.x, 1.0 - uv.x) * u_canvasRes.x;
    float by = min(uv.y, 1.0 - uv.y) * u_canvasRes.y;
    if (min(bx, by) < 1.5) col = vec3(1.0);
  }

  // Mask.
  float m = 1.0;
  if (u_maskSource == 0) {
    m = shapeMask(uv);
  } else if (u_maskSource == 1) {
    float l = dot(col, LUM);
    m = smoothstep(u_maskThreshold - u_maskSoft, u_maskThreshold + u_maskSoft, l);
  } else {
    vec3 mc = texture(u_maskTex, uv).rgb;
    float l = dot(mc, LUM);
    m = smoothstep(u_maskThreshold - u_maskSoft, u_maskThreshold + u_maskSoft, l);
  }
  if (u_maskInvert > 0.5) m = 1.0 - m;
  col *= m;

  // Edge blend: fade to black at the quad's source edges (overlap zone).
  float b = 1.0;
  b *= smoothstep(0.0, max(u_blend.x, 0.001), uv.x);
  b *= smoothstep(1.0, 1.0 - max(u_blend.y, 0.001), uv.x);
  b *= smoothstep(0.0, max(u_blend.z, 0.001), uv.y);
  b *= smoothstep(1.0, 1.0 - max(u_blend.w, 0.001), uv.y);
  col *= b;

  col *= u_brightness;
  col = pow(max(col, vec3(0.0)), vec3(1.0 / max(u_gamma, 0.01)));
  outColor = vec4(col, 1.0);
}
`

/** v0.8.1 — master controls pass: the Mixer knobs (hue,
 *  brightness, strobe) as a final pass over the whole composite
 *  mix, whatever source is on the layers. Speed is not a pixel
 *  op — it is a clock (see masterTime in App.tsx) that scales the
 *  time fed to every layer, so it is NOT applied here. Hue rotates
 *  chroma in YIQ (0.5 = no shift), brightness is a plain gain
 *  (1 = neutral), strobe is the same 6 Hz gate the kaleidoscope
 *  used to apply to itself (0 = off). Scale stays
 *  kaleidoscope-only and never reaches this pass. */
const MASTER_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform float u_time;
uniform float u_hue;        // 0..1, 0.5 = no shift
uniform float u_brightness; // 0..1.5, 1 = neutral
uniform float u_strobe;     // 0..1, 0 = off
vec3 rgb2yiq(vec3 c) {
  return vec3(
    0.299 * c.r + 0.587 * c.g + 0.114 * c.b,
    0.596 * c.r - 0.274 * c.g - 0.322 * c.b,
    0.211 * c.r - 0.523 * c.g + 0.312 * c.b);
}
vec3 yiq2rgb(vec3 c) {
  return vec3(
    c.x + 0.956 * c.y + 0.619 * c.z,
    c.x - 0.272 * c.y - 0.647 * c.z,
    c.x - 1.106 * c.y + 1.703 * c.z);
}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec3 col = texture(u_tex, uv).rgb;
  float ang = (u_hue - 0.5) * 6.2831853;
  vec3 yiq = rgb2yiq(col);
  float ca = cos(ang), sa = sin(ang);
  yiq.yz = mat2(ca, sa, -sa, ca) * yiq.yz;
  col = yiq2rgb(yiq);
  col *= u_brightness;
  col *= 1.0 - step(0.5, fract(u_time * 6.0)) * u_strobe;
  outColor = vec4(col, 1.0);
}
`

const MASTER_UNIFORMS = [
  'u_tex', 'u_res', 'u_time', 'u_hue', 'u_brightness', 'u_strobe',
]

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

/** One mapping surface, corners already warped for this frame
 *  (wobble + beat-warp applied by the caller via mapping.ts). */
export type MappedSurface = MapSurface & {
  corners: [ { x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number } ]
}

const MAP_UNIFORMS = [
  'u_tex', 'u_maskTex', 'u_res', 'u_homo',
  'u_maskSource', 'u_maskShape', 'u_maskRect', 'u_maskEllipse',
  'u_maskPoly', 'u_maskPolyCount', 'u_maskFeather', 'u_maskInvert',
  'u_maskThreshold', 'u_maskSoft', 'u_brightness', 'u_gamma',
  'u_testPattern', 'u_curl', 'u_blend',
  'u_inputRect', 'u_rotation', 'u_canvasRes',
  'u_fitMode', 'u_quadAspect', 'u_inputAspect',
]

const TEST_PATTERN_ID: Record<TestPattern, number> = {
  off: 0,
  grid: 1,
  checker: 2,
  crosshair: 3,
}

export type LayerComposite = {
  opacity: number
  /** Blend mode id (0 Add … 8 50Add, see COMP_FRAG). */
  blend: number
  solo: boolean
  bypassed: boolean
  /** Transition GLSL mode + progress 0..1 (1 = fully in). */
  transType: number
  transProgress: number
  transP0: number
  transP1: number
}

export function defaultLayerComposite(opacity = 1): LayerComposite {
  return {
    opacity, blend: 0, solo: false, bypassed: false,
    transType: 0, transProgress: 1, transP0: 0.5, transP1: 0.5,
  }
}

export type DeckRenderInput = {
  kind: 'shader' | 'clip' | 'camera' | 'generator'
  shaderId: string
  /** Generator id + params (kind 'generator' only). */
  generatorId?: GeneratorId
  genParams?: GeneratorParams
  /** Per-layer render-res reduction (0.5 / 0.75 / 1.0). */
  renderScale?: number
  /** Parsed ISF shader for this deck, or null for the built-in shader. */
  shader?: IsfShader | null
  values: Record<string, IsfValue>
  params: Params
  audio: AudioLevels
  time: number
  /** Live video element for clip/camera decks (null for shader decks). */
  video: HTMLVideoElement | null
  pedals: PedalInstance[]
  /** v0.7 FPS camera for this deck. Identity (default) skips the
   *  camera pass entirely. */
  camera?: CameraState
}

type IsfProgram = {
  prog: WebGLProgram
  u: Record<string, WebGLUniformLocation | null>
}

export class VisualRenderer {
  private gl: WebGL2RenderingContext
  private builtinProg: WebGLProgram
  private builtinU: Record<string, WebGLUniformLocation | null> = {}
  private postProg: WebGLProgram
  private postU: Record<string, WebGLUniformLocation | null> = {}
  private videoProg: WebGLProgram
  private videoU: Record<string, WebGLUniformLocation | null> = {}
  private mixProg: WebGLProgram
  private mixU: Record<string, WebGLUniformLocation | null> = {}
  private genProg: WebGLProgram
  private genU: Record<string, WebGLUniformLocation | null> = {}
  private compProg: WebGLProgram
  private compU: Record<string, WebGLUniformLocation | null> = {}
  private blitProg: WebGLProgram
  private blitU: Record<string, WebGLUniformLocation | null> = {}
  private masterProg: WebGLProgram
  private masterU: Record<string, WebGLUniformLocation | null> = {}
  /** v0.6: explicit render-size override = the canvas size. When
   *  set, the mix is rendered at canvas size, not at UI size. */
  private renderOverride: { w: number; h: number } | null = null
  private fitMode: FitMode = 'fit'
  private canvasState: CanvasState | null = null
  private mapProg: WebGLProgram
  private mapU: Record<string, WebGLUniformLocation | null> = {}
  // v0.5 mapping: the mix rendered into its own texture, so each
  // surface can draw it warped.
  private mixTex: WebGLTexture | null = null
  private mixFbo: WebGLFramebuffer | null = null
  /** v0.6 Phase 2 — master chain: the mix texture AFTER the master
   *  pedals (or the raw mix when the master chain is empty). This
   *  is what presentFit / presentMapped actually draw. Set by
   *  runComposite (raw mix) and applyMasterPedals (mastered mix). */
  private mixOutTex: WebGLTexture | null = null
  /** v0.8 Satellite Screens: small downscale target for tile
   *  readback (one tile at a time, at send size). */
  private satTex: WebGLTexture | null = null
  private satFbo: WebGLFramebuffer | null = null
  private satW = 0
  private satH = 0
  private masterTex: (WebGLTexture | null)[] = [null, null]
  private masterFbo: (WebGLFramebuffer | null)[] = [null, null]
  private masterW = 0
  private masterH = 0
  private masterWrite = 0
  /** v0.8.1 — master controls pass (hue / brightness / strobe
   *  over the whole mix): single texture + FBO at canvas size. */
  private masterCtlTex: WebGLTexture | null = null
  private masterCtlFbo: WebGLFramebuffer | null = null
  private masterCtlW = 0
  private masterCtlH = 0
  private isfCache = new Map<string, IsfProgram>()
  private lastTime = 0
  private frameIndex = 0
  private pedals: PedalInstance[] = []

  // Per-layer targets: scene (layer output) + ping-pong feedback.
  // v0.6: 4 layers (A, B, C, D). Each layer renders at its own
  // size (canvas size x that layer's renderScale).
  private targetW = 0
  private targetH = 0
  private slotW = [0, 0, 0, 0]
  private slotH = [0, 0, 0, 0]
  private sceneTex: (WebGLTexture | null)[] = [null, null, null, null]
  private sceneFbo: (WebGLFramebuffer | null)[] = [null, null, null, null]
  private fbTex: (WebGLTexture | null)[][] = [[null, null], [null, null], [null, null], [null, null]]
  private fbFbo: (WebGLFramebuffer | null)[][] = [[null, null], [null, null], [null, null], [null, null]]
  private fbWrite = [0, 0, 0, 0]
  private videoTex: (WebGLTexture | null)[] = [null, null, null, null]
  /** v0.7 camera pass: one texture + FBO per slot, holding the
   *  camera-flown scene before the pedal chain reads it. */
  private camProg: WebGLProgram | null = null
  private camU: Record<string, WebGLUniformLocation | null> = {}
  private camTex: (WebGLTexture | null)[] = [null, null, null, null]
  private camFbo: (WebGLFramebuffer | null)[] = [null, null, null, null]

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false })
    if (!gl) throw new Error('WebGL2 not available')
    this.gl = gl

    this.builtinProg = this.link(VERT, FRAG)
    this.postProg = this.link(VERT, POST_FRAG)
    this.videoProg = this.link(VERT, VIDEO_FRAG)
    this.mixProg = this.link(VERT, MIX_FRAG)
    this.genProg = this.link(VERT, GEN_FRAG)
    this.compProg = this.link(VERT, COMP_FRAG)
    this.blitProg = this.link(VERT, BLIT_FRAG)
    this.mapProg = this.link(VERT, MAP_FRAG)
    this.masterProg = this.link(VERT, MASTER_FRAG)
    for (const name of BUILTIN_UNIFORMS) {
      this.builtinU[name] = gl.getUniformLocation(this.builtinProg, name)
    }
    for (const name of MASTER_UNIFORMS) {
      this.masterU[name] = gl.getUniformLocation(this.masterProg, name)
    }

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

  /** Pedal chain for the legacy single-deck render path. */
  setPedals(chain: PedalInstance[]) {
    this.pedals = chain.slice(0, 8)
  }

  /** Compatibility no-op: deck renders pick their program per draw,
   *  so there is no global "current shader" to reset any more. */
  setBuiltin() {
    /* no-op — kept so v0.2 callers still compile */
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

  /** Compile + cache an ISF shader's program by id. Throws on failure. */
  private isfProgram(shader: IsfShader): IsfProgram {
    const cached = this.isfCache.get(shader.id)
    if (cached) return cached
    const prog = this.link(VERT, shader.adapted)
    const names = [
      'TIME', 'TIMEDELTA', 'RENDERSIZE', 'DATE', 'FRAMEINDEX', 'PASSINDEX',
      'u_bass', 'u_mid', 'u_treble', 'u_beat', 'u_level',
      ...shader.inputs.map((i) => i.name),
    ]
    const u: Record<string, WebGLUniformLocation | null> = {}
    for (const name of names) u[name] = this.gl.getUniformLocation(prog, name)
    const entry = { prog, u }
    this.isfCache.set(shader.id, entry)
    return entry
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

  /** v0.6: the mix texture is at the (canvas) render size. */
  private ensureMix(w: number, h: number) {
    if (w === this.targetW && h === this.targetH && this.mixFbo) return
    const gl = this.gl
    if (this.mixTex) gl.deleteTexture(this.mixTex)
    if (this.mixFbo) gl.deleteFramebuffer(this.mixFbo)
    this.targetW = w
    this.targetH = h
    this.mixTex = this.makeTexture(w, h)
    this.mixFbo = this.makeFbo(this.mixTex)
  }

  /** v0.8: the satellite downscale target, at tile send size. */
  private ensureSat(w: number, h: number) {
    if (w === this.satW && h === this.satH && this.satFbo) return
    const gl = this.gl
    if (this.satTex) gl.deleteTexture(this.satTex)
    if (this.satFbo) gl.deleteFramebuffer(this.satFbo)
    this.satW = w
    this.satH = h
    this.satTex = this.makeTexture(w, h)
    this.satFbo = this.makeFbo(this.satTex)
  }

  /** Per-layer targets at that layer's own (possibly reduced) size. */
  private ensureSlot(slot: number, w: number, h: number) {
    if (w === this.slotW[slot] && h === this.slotH[slot] && this.sceneFbo[slot]) return
    const gl = this.gl
    const texs = [this.sceneTex[slot], this.camTex[slot], ...this.fbTex[slot]]
    const fbos = [this.sceneFbo[slot], this.camFbo[slot], ...this.fbFbo[slot]]
    for (const tex of texs) if (tex) gl.deleteTexture(tex)
    for (const fbo of fbos) if (fbo) gl.deleteFramebuffer(fbo)
    this.slotW[slot] = w
    this.slotH[slot] = h
    this.sceneTex[slot] = this.makeTexture(w, h)
    this.sceneFbo[slot] = this.makeFbo(this.sceneTex[slot]!)
    this.camTex[slot] = this.makeTexture(w, h)
    this.camFbo[slot] = this.makeFbo(this.camTex[slot]!)
    this.fbTex[slot] = [this.makeTexture(w, h), this.makeTexture(w, h)]
    this.fbFbo[slot] = [this.makeFbo(this.fbTex[slot][0]!), this.makeFbo(this.fbTex[slot][1]!)]
    for (const fbo of this.fbFbo[slot]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.videoTex[slot] = null
  }

  /** Backwards-compatible name: ensures the mix texture only. */
  private ensureTargets(w: number, h: number) {
    this.ensureMix(w, h)
  }

  /** v0.6: explicit render size (the canvas). The control UI stays
   *  1920x1080-first; only the GL render size changes. */
  setRenderSize(w: number | null, h: number | null) {
    this.renderOverride =
      w !== null && h !== null && w > 0 && h > 0 ? { w, h } : null
  }

  setFitMode(mode: FitMode) {
    this.fitMode = mode
  }

  setCanvasState(c: CanvasState) {
    this.canvasState = c
    this.setRenderSize(c.width, c.height)
    this.setFitMode(c.fitMode)
  }

  /** Current render size (canvas size when overridden). */
  getRenderSize(): { w: number; h: number } {
    return this.sizeCanvas()
  }

  private sizeCanvas(): { w: number; h: number } {
    // Render size: the canvas size when overridden. The canvas
    // element itself is NOT resized — its backing store is the
    // screen size (screenSize), and only the offscreen mix/layer
    // textures are canvas-size. That is what makes the fit-mode
    // present (letterbox/crop/stretch) meaningful.
    if (this.renderOverride) {
      const { w, h } = this.renderOverride
      this.ensureMix(w, h)
      return { w, h }
    }
    const { w, h } = this.screenSize()
    this.ensureMix(w, h)
    return { w, h }
  }

  /** Screen buffer size: the canvas element's display size x DPR.
   *  Resizes the backing store when it changes. */
  private screenSize(): { w: number; h: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.max(2, Math.floor(this.canvas.clientWidth * dpr))
    const h = Math.max(2, Math.floor(this.canvas.clientHeight * dpr))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    return { w, h }
  }

  /** Index of the deck's just-written post texture (for the mix pass). */
  private freshIndex(slot: number): number {
    return 1 - this.fbWrite[slot]
  }

  private drawBuiltin(params: Params, audio: AudioLevels, time: number, w: number, h: number) {
    const gl = this.gl
    gl.useProgram(this.builtinProg)
    const u = this.builtinU
    gl.uniform1f(u.u_time, time)
    // v0.8.1 — the Mixer knobs are master controls now, not
    // kaleidoscope parameters: speed is the master clock (the
    // time passed in here is already speed-scaled), and hue /
    // brightness / strobe are applied once to the whole composite
    // by applyMasterControls. Passing the knob values here too
    // would apply them twice to this layer. Only scale stays
    // kaleidoscope-only. The shader's own sound-reactive terms
    // (bass zoom, treble hue wobble, beat brightness pulse) are
    // untouched — that is the kaleidoscope's character, not the
    // master knobs.
    gl.uniform1f(u.u_speed, 1)
    gl.uniform1f(u.u_hue, 0.5)
    gl.uniform1f(u.u_scale, params.scale)
    gl.uniform1f(u.u_brightness, 1)
    gl.uniform1f(u.u_strobe, 0)
    gl.uniform1f(u.u_bass, audio.bass)
    gl.uniform1f(u.u_mid, audio.mid)
    gl.uniform1f(u.u_treble, audio.treble)
    gl.uniform1f(u.u_beat, audio.beat)
    gl.uniform2f(u.u_res, w, h)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  private drawGenerator(
    id: GeneratorId,
    genParams: GeneratorParams,
    audio: AudioLevels,
    time: number,
    w: number,
    h: number,
  ) {
    const gl = this.gl
    gl.useProgram(this.genProg)
    if (!this.genU.u_mode) {
      for (const name of ['u_time', 'u_speed', 'u_density', 'u_hue', 'u_bass', 'u_mid', 'u_treble', 'u_beat', 'u_res', 'u_mode']) {
        this.genU[name] = gl.getUniformLocation(this.genProg, name)
      }
    }
    const u = this.genU
    gl.uniform1f(u.u_time, time)
    gl.uniform1f(u.u_speed, genParams.speed)
    gl.uniform1f(u.u_density, genParams.density)
    gl.uniform1f(u.u_hue, genParams.hue)
    gl.uniform1f(u.u_bass, audio.bass)
    gl.uniform1f(u.u_mid, audio.mid)
    gl.uniform1f(u.u_treble, audio.treble)
    gl.uniform1f(u.u_beat, audio.beat)
    gl.uniform2f(u.u_res, w, h)
    gl.uniform1i(u.u_mode, generatorMode(id))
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
    // Throws on compile failure; caller falls back to built-in.
    const { prog, u } = this.isfProgram(shader)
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

    gl.useProgram(prog)
    gl.uniform1f(u.TIME, time)
    gl.uniform1f(u.TIMEDELTA, timeDelta)
    gl.uniform2f(u.RENDERSIZE, w, h)
    gl.uniform4f(u.DATE, date[0], date[1], date[2], date[3])
    gl.uniform1f(u.FRAMEINDEX, this.frameIndex)
    gl.uniform1f(u.PASSINDEX, 0)
    gl.uniform1f(u.u_bass, audio.bass)
    gl.uniform1f(u.u_mid, audio.mid)
    gl.uniform1f(u.u_treble, audio.treble)
    gl.uniform1f(u.u_beat, audio.beat)
    gl.uniform1f(u.u_level, audio.level)

    for (const input of shader.inputs) {
      const loc = u[input.name]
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

  /** Draw the current video frame into the deck's scene texture.
   *  No usable frame yet (camera still starting, clip loading) —
   *  the scene stays black instead of erroring. */
  private drawVideo(slot: number, video: HTMLVideoElement, w: number, h: number) {
    const gl = this.gl
    if (video.readyState < 2 || video.videoWidth === 0) {
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      return
    }
    let tex = this.videoTex[slot]
    if (!tex) {
      tex = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      this.videoTex[slot] = tex
    }
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)
    } catch {
      return // video frame not uploadable this frame — keep the last one
    }
    gl.useProgram(this.videoProg)
    if (!this.videoU.u_video) {
      this.videoU.u_video = gl.getUniformLocation(this.videoProg, 'u_video')
      this.videoU.u_res = gl.getUniformLocation(this.videoProg, 'u_res')
      this.videoU.u_videoRes = gl.getUniformLocation(this.videoProg, 'u_videoRes')
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.uniform1i(this.videoU.u_video, 0)
    gl.uniform2f(this.videoU.u_res, w, h)
    gl.uniform2f(this.videoU.u_videoRes, video.videoWidth, video.videoHeight)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  /** v0.7 camera pass: scene texture -> camera-flown texture.
   *  Identity cameras never reach this (renderDeck skips the
   *  pass), so a deck with no pad patched in costs nothing. */
  private runCamera(slot: number, cam: CameraState, w: number, h: number) {
    const gl = this.gl
    if (!this.camProg) {
      this.camProg = this.link(VERT, CAM_FRAG)
      for (const name of ['u_scene', 'u_res', 'u_pan', 'u_zoom', 'u_rot']) {
        this.camU[name] = gl.getUniformLocation(this.camProg, name)
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.camFbo[slot])
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.camProg)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex[slot])
    gl.uniform1i(this.camU.u_scene, 0)
    gl.uniform2f(this.camU.u_res, w, h)
    gl.uniform2f(this.camU.u_pan, cam.x, cam.y)
    gl.uniform1f(this.camU.u_zoom, Math.max(0.05, cam.zoom))
    gl.uniform1f(this.camU.u_rot, cam.rot)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  /** Pedalboard post pass for one deck: scene texture -> pedals ->
   *  that deck's feedback texture. `source` overrides the scene
   *  texture (the camera pass output) when given. */
  private runPost(slot: number, pedals: PedalInstance[], audio: AudioLevels, time: number, w: number, h: number, source?: WebGLTexture | null) {
    const read = this.fbWrite[slot] === 0 ? 1 : 0
    this.runPostPass(
      source ?? this.sceneTex[slot],
      this.fbTex[slot][read],
      this.fbFbo[slot][this.fbWrite[slot]],
      pedals, audio, time, w, h,
    )
    this.fbWrite[slot] = read
  }

  /** The pedal post pass itself, over explicit textures: read the
   *  scene, run the chain, write the framebuffer. Shared by the
   *  per-deck pass above and the master pass below. */
  private runPostPass(
    sceneTex: WebGLTexture | null,
    feedbackTex: WebGLTexture | null,
    writeFbo: WebGLFramebuffer | null,
    pedals: PedalInstance[],
    audio: AudioLevels,
    time: number,
    w: number,
    h: number,
  ) {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, writeFbo)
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
    gl.bindTexture(gl.TEXTURE_2D, sceneTex)
    gl.uniform1i(this.postU.u_scene, 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, feedbackTex)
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
    pedals.slice(0, 8).forEach((pedal, i) => {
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
  }

  /** v0.6 Phase 2 — master pedal chain: run the master pedals over
   *  the composited mix texture (after COMP_FRAG, before present).
   *  Call after renderCompositeToTexture and before presentFit /
   *  presentMapped, every frame. Empty chain = a no-op (the raw
   *  mix is presented). The feedback input is the previous
   *  mastered frame, so feedback pedals work at master
   *  scope too. */
  applyMasterPedals(pedals: PedalInstance[], audio: AudioLevels, time: number) {
    const { w, h } = this.sizeCanvas()
    if (!this.mixTex || !this.mixFbo) {
      this.mixOutTex = this.mixTex
      return
    }
    if (!pedals || pedals.length === 0) {
      this.mixOutTex = this.mixTex
      return
    }
    if (w !== this.masterW || h !== this.masterH || !this.masterFbo[0]) {
      const gl = this.gl
      for (let i = 0; i < 2; i++) {
        if (this.masterTex[i]) gl.deleteTexture(this.masterTex[i])
        if (this.masterFbo[i]) gl.deleteFramebuffer(this.masterFbo[i])
      }
      this.masterW = w
      this.masterH = h
      this.masterTex = [this.makeTexture(w, h), this.makeTexture(w, h)]
      this.masterFbo = [this.makeFbo(this.masterTex[0]!), this.makeFbo(this.masterTex[1]!)]
      for (const fbo of this.masterFbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
        gl.clearColor(0, 0, 0, 1)
        gl.clear(gl.COLOR_BUFFER_BIT)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    }
    const write = this.masterWrite
    const read = 1 - write
    this.runPostPass(
      this.mixTex,
      this.masterTex[read],
      this.masterFbo[write],
      pedals, audio, time, w, h,
    )
    this.mixOutTex = this.masterTex[write]
    this.masterWrite = read
  }

  /** v0.8.1 — master controls pass: hue / brightness / strobe
   *  from the raw Mixer knobs, over the whole composite mix
   *  (after the master pedal chain, before present). The result
   *  becomes mixOutTex, so presentFit / presentMapped and the
   *  satellite tiles (readMixTile) all see the mastered mix.
   *  `params` must be the raw knob values, NOT the audio-reactive
   *  `eff` set: eff folds the audio level into brightness
   *  (0.55x with no audio), which was designed for the
   *  kaleidoscope shader — as a master it would dim every clip
   *  and generator whenever the room goes quiet. Speed is not
   *  handled here (it is the master clock in App.tsx).
   *  All knobs neutral (hue 0.5, brightness 1, strobe 0) = a
   *  no-op: the pass is skipped so the mix is pixel-identical
   *  to before. */
  applyMasterControls(params: Params, time: number) {
    const src = this.mixOutTex ?? this.mixTex
    if (!src) return
    const { w, h } = this.sizeCanvas()
    if (
      Math.abs(params.hue - 0.5) < 0.001 &&
      Math.abs(params.brightness - 1) < 0.001 &&
      Math.abs(params.strobe) < 0.001
    ) {
      this.mixOutTex = src
      return
    }
    const gl = this.gl
    if (w !== this.masterCtlW || h !== this.masterCtlH || !this.masterCtlFbo) {
      if (this.masterCtlTex) gl.deleteTexture(this.masterCtlTex)
      if (this.masterCtlFbo) gl.deleteFramebuffer(this.masterCtlFbo)
      this.masterCtlW = w
      this.masterCtlH = h
      this.masterCtlTex = this.makeTexture(w, h)
      this.masterCtlFbo = this.makeFbo(this.masterCtlTex)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.masterCtlFbo)
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.masterProg)
    const u = this.masterU
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, src)
    gl.uniform1i(u.u_tex, 0)
    gl.uniform2f(u.u_res, w, h)
    gl.uniform1f(u.u_time, time)
    gl.uniform1f(u.u_hue, params.hue)
    gl.uniform1f(u.u_brightness, params.brightness)
    gl.uniform1f(u.u_strobe, params.strobe)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    this.mixOutTex = this.masterCtlTex
  }

  /** Eyedropper (v0.6 Phase 2): read one pixel of the just-drawn
   *  screen buffer. Call in the same JS task as the present, or
   *  the buffer may already be cleared. nx/ny are 0..1 from the
   *  top-left. Returns [r, g, b] 0..255, or null. */
  readScreenPixel(nx: number, ny: number): [number, number, number] | null {
    const gl = this.gl
    const { w, h } = this.screenSize()
    const px = new Uint8Array(4)
    const x = Math.min(w - 1, Math.max(0, Math.floor(nx * w)))
    const y = Math.min(h - 1, Math.max(0, Math.floor((1 - ny) * h)))
    try {
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    } catch {
      return null
    }
    return [px[0], px[1], px[2]]
  }

  /**
   * Render one deck (shader, clip or camera) into its slot textures.
   * Throws on ISF compile failure — the caller falls back to the
   * built-in shader for that deck.
   */
  renderDeck(slot: number, input: DeckRenderInput) {
    const gl = this.gl
    const { w, h } = this.sizeCanvas()
    // Per-layer render-res reduction: this layer renders small and
    // is composited up to canvas size (render small, composite big).
    const scale = input.renderScale && input.renderScale > 0 && input.renderScale <= 1 ? input.renderScale : 1
    const sw = Math.max(2, Math.round(w * scale))
    const sh = Math.max(2, Math.round(h * scale))
    this.ensureSlot(slot, sw, sh)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo[slot])
    gl.viewport(0, 0, sw, sh)
    if (input.kind === 'shader') {
      if (input.shader) this.drawIsf(input.shader, input.values, input.audio, input.time, sw, sh)
      else this.drawBuiltin(input.params, input.audio, input.time, sw, sh)
    } else if (input.kind === 'generator') {
      this.drawGenerator(input.generatorId ?? 'lines', input.genParams ?? { speed: 1, density: 1, hue: 0.5 }, input.audio, input.time, sw, sh)
    } else if (input.video) {
      this.drawVideo(slot, input.video, sw, sh)
    } else {
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
    // v0.7 FPS camera: fly the just-drawn scene before the pedals
    // see it. Identity camera = no pass, no cost.
    const cam = input.camera ?? DEFAULT_CAMERA
    if (isCameraIdentity(cam)) {
      this.runPost(slot, input.pedals, input.audio, input.time, sw, sh)
    } else {
      this.runCamera(slot, cam, sw, sh)
      this.runPost(slot, input.pedals, input.audio, input.time, sw, sh, this.camTex[slot])
    }
  }

  /** v0.6 composite pass: 4 layers with blend modes, solo /
   *  bypass and per-layer transitions, into the given framebuffer
   *  (null = screen, but callers normally composite into the mix
   *  texture and then presentFit / presentMapped). Crossfade is
   *  folded into layer opacities here: A *= 1-xfade, B *= xfade. */
  private runComposite(
    fbo: WebGLFramebuffer | null,
    xfade: number,
    layers: LayerComposite[],
  ) {
    const gl = this.gl
    const { w, h } = this.sizeCanvas()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.compProg)
    if (!this.compU.u_tex) {
      for (const name of ['u_tex', 'u_blend', 'u_op', 'u_transType', 'u_transProg', 'u_transP0', 'u_transP1', 'u_res']) {
        const query = ['u_tex', 'u_blend', 'u_op', 'u_transType', 'u_transProg', 'u_transP0', 'u_transP1'].includes(name) ? `${name}[0]` : name
        this.compU[name] = gl.getUniformLocation(this.compProg, query)
      }
    }
    const anySolo = layers.some((l) => l.solo)
    const op = new Float32Array(4)
    const blend = new Int32Array(4)
    const transType = new Int32Array(4)
    const transProg = new Float32Array(4)
    const transP0 = new Float32Array(4)
    const transP1 = new Float32Array(4)
    for (let i = 0; i < 4; i++) {
      const l = layers[i] ?? defaultLayerComposite(0)
      let o = l.opacity
      if (i === 0) o *= 1 - xfade
      if (i === 1) o *= xfade
      if (l.bypassed) o = 0
      if (anySolo && !l.solo) o = 0
      op[i] = o
      blend[i] = l.blend
      transType[i] = l.transType
      transProg[i] = l.transProgress
      transP0[i] = l.transP0
      transP1[i] = l.transP1
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, this.fbTex[i][this.freshIndex(i)])
      gl.uniform1i(gl.getUniformLocation(this.compProg, `u_tex[${i}]`), i)
    }
    gl.uniform1iv(this.compU.u_blend, blend)
    gl.uniform1fv(this.compU.u_op, op)
    gl.uniform1iv(this.compU.u_transType, transType)
    gl.uniform1fv(this.compU.u_transProg, transProg)
    gl.uniform1fv(this.compU.u_transP0, transP0)
    gl.uniform1fv(this.compU.u_transP1, transP1)
    gl.uniform2f(this.compU.u_res, w, h)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    // The raw mix is the present source until the master chain
    // runs (applyMasterPedals, same frame) and swaps it.
    if (fbo === this.mixFbo) this.mixOutTex = this.mixTex
  }

  /** Legacy 2-deck mix wrapper (thumbnails / v0.2 callers). */
  private runMix(
    fbo: WebGLFramebuffer | null,
    xfade: number,
    opacityA: number,
    opacityB: number,
  ) {
    this.runComposite(fbo, xfade, [
      defaultLayerComposite(opacityA),
      defaultLayerComposite(opacityB),
      defaultLayerComposite(0),
      defaultLayerComposite(0),
    ])
  }

  /**
   * v0.6 fit-mode present: draw the canvas-size mix texture to the
   * screen buffer at the fit rect (letterbox / crop / stretch /
   * 1:1 top-left). The screen is cleared black first, so 'fit'
   * shows black bars, never a stretch.
   */
  presentFit(fitMode?: FitMode) {
    const gl = this.gl
    const mode = fitMode ?? this.fitMode
    const { w: cw, h: ch } = this.sizeCanvas()
    const { w: sw, h: sh } = this.screenSize()
    const rect = fitRect(cw, ch, sw, sh, mode)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, sw, sh)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    const mix = this.mixOutTex ?? this.mixTex
    if (!mix) return
    // Viewport = the fit rect (GL origin is bottom-left).
    const vx = Math.round(rect.x)
    const vy = Math.round(sh - (rect.y + rect.h))
    const vw = Math.max(1, Math.round(rect.w))
    const vh = Math.max(1, Math.round(rect.h))
    gl.viewport(vx, vy, vw, vh)
    gl.useProgram(this.blitProg)
    if (!this.blitU.u_tex) {
      this.blitU.u_tex = gl.getUniformLocation(this.blitProg, 'u_tex')
      this.blitU.u_view = gl.getUniformLocation(this.blitProg, 'u_view')
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, mix)
    gl.uniform1i(this.blitU.u_tex, 0)
    gl.uniform4f(this.blitU.u_view, 0, 0, vw, vh)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    gl.viewport(0, 0, sw, sh)
  }

  /**
   * v0.8 Satellite Screens: copy a rect of the canvas-size mix
   * (the mastered composite — same picture as the output) into a
   * 2D canvas at send size, as RGBA pixels. The tile rect is in
   * canvas pixels, top-left origin, like a mapping surface's
   * inputRect.
   *
   * Reads the mix TEXTURE, not the screen-sized canvas element:
   * the element's backing store is the display size and collapses
   * to 2x2 whenever the performance view is hidden (Settings,
   * FX Lab), which would send satellites a 2x2 black tile. The
   * mix texture stays canvas-size whatever view is showing.
   *
   * The tile is blitted down to send size on the GPU first (one
   * draw into the small satellite FBO), so the readPixels is
   * small — a full-res tile read would be megabytes per tile per
   * round. Returns false when there is no mix yet (first frame).
   * The caller encodes the 2D canvas to JPEG; the GL state left
   * behind is a bound-null FBO, and every other draw sets its
   * own framebuffer + viewport first.
   */
  readMixTile(
    src: { x: number; y: number; w: number; h: number },
    dest: CanvasRenderingContext2D,
    dw: number,
    dh: number,
  ): boolean {
    const gl = this.gl
    const mix = this.mixOutTex ?? this.mixTex
    if (!mix || dw < 1 || dh < 1) return false
    const { w: cw, h: ch } = this.sizeCanvas()
    const tx = Math.max(0, Math.min(cw - 1, Math.floor(src.x)))
    const ty = Math.max(0, Math.min(ch - 1, Math.floor(src.y)))
    const tw = Math.max(1, Math.min(cw - tx, Math.floor(src.w)))
    const th = Math.max(1, Math.min(ch - ty, Math.floor(src.h)))
    this.ensureSat(dw, dh)
    // The blit shader samples uv = (frag - view.xy) / view.zw
    // over a zero-offset viewport, so view maps the FBO's pixels
    // onto the tile's UV sub-rect of the full mix texture. GL
    // origin is bottom-left; the tile rect is top-origin, hence
    // the (ch - ty - th) term on Y.
    const sx = dw / tw
    const sy = dh / th
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.satFbo)
    gl.viewport(0, 0, dw, dh)
    gl.useProgram(this.blitProg)
    if (!this.blitU.u_tex) {
      this.blitU.u_tex = gl.getUniformLocation(this.blitProg, 'u_tex')
      this.blitU.u_view = gl.getUniformLocation(this.blitProg, 'u_view')
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, mix)
    gl.uniform1i(this.blitU.u_tex, 0)
    gl.uniform4f(this.blitU.u_view, -tx * sx, -(ch - ty - th) * sy, cw * sx, ch * sy)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    const px = new Uint8Array(dw * dh * 4)
    try {
      gl.readPixels(0, 0, dw, dh, gl.RGBA, gl.UNSIGNED_BYTE, px)
    } catch {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      return false
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    // readPixels is bottom-up; ImageData is top-down — flip rows.
    const img = dest.createImageData(dw, dh)
    const rowBytes = dw * 4
    for (let y = 0; y < dh; y++) {
      img.data.set(px.subarray((dh - 1 - y) * rowBytes, (dh - y) * rowBytes), y * rowBytes)
    }
    dest.putImageData(img, 0, 0)
    return true
  }

  /**
   * Composite the rendered layers to the screen, with the fit mode.
   * xfade 0 = layer A only, 1 = layer B only. Layer opacities scale
   * each side before the mix. Full 4-layer form: presentComposite.
   */
  presentMix(xfade: number, opacityA: number, opacityB: number) {
    this.runComposite(this.mixFbo, xfade, [
      defaultLayerComposite(opacityA),
      defaultLayerComposite(opacityB),
      defaultLayerComposite(0),
      defaultLayerComposite(0),
    ])
    this.presentFit()
  }

  /** v0.6: composite 4 layers (blend / solo / bypass / transition)
   *  to the screen, with the fit mode. */
  presentComposite(xfade: number, layers: LayerComposite[]) {
    this.runComposite(this.mixFbo, xfade, layers)
    this.presentFit()
  }

  /** v0.5: mix the two decks into the mapping texture instead of
   *  the screen, so presentMapped can draw it warped per surface. */
  renderMixToTexture(xfade: number, opacityA: number, opacityB: number) {
    if (!this.mixFbo) return
    this.runMix(this.mixFbo, xfade, opacityA, opacityB)
  }

  /** v0.6: composite all 4 layers into the mapping texture. */
  renderCompositeToTexture(xfade: number, layers: LayerComposite[]) {
    if (!this.mixFbo) return
    this.runComposite(this.mixFbo, xfade, layers)
  }

  /**
   * v0.5 mapping present: draw each enabled surface's picture
   * through its homography warp, with mask / curl / blend /
   * brightness / gamma / test pattern. Surfaces draw in order, so
   * a later surface can overlap an earlier one (projector blend
   * zones). The canvas is cleared black first; fragments outside
   * a surface's quad are discarded.
   */
  presentMapped(
    surfaces: MappedSurface[],
    testPattern: TestPattern,
  ) {
    const gl = this.gl
    const { w, h } = this.screenSize()
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, w, h)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.useProgram(this.mapProg)
    if (!this.mapU.u_tex) {
      for (const name of MAP_UNIFORMS) {
        const query = name === 'u_maskPoly' ? 'u_maskPoly[0]' : name
        this.mapU[name] = gl.getUniformLocation(this.mapProg, query)
      }
    }
    const u = this.mapU
    gl.uniform2f(u.u_res, w, h)
    gl.uniform1i(u.u_testPattern, TEST_PATTERN_ID[testPattern])
    for (const s of surfaces) {
      // Source texture: the mix (mastered, when a master chain is
      // on), or one deck's post-processed frame.
      const srcTex =
        s.source === 'deckA'
          ? this.fbTex[0][this.freshIndex(0)]
          : s.source === 'deckB'
            ? this.fbTex[1][this.freshIndex(1)]
            : s.source === 'deckC'
              ? this.fbTex[2][this.freshIndex(2)]
              : s.source === 'deckD'
                ? this.fbTex[3][this.freshIndex(3)]
                : (this.mixOutTex ?? this.mixTex)
      if (!srcTex) continue
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, srcTex)
      gl.uniform1i(u.u_tex, 0)
      // Mask source texture (deck masks only; shape/luma use u_tex).
      const maskTex =
        s.mask.source === 'deckA'
          ? this.fbTex[0][this.freshIndex(0)]
          : s.mask.source === 'deckB'
            ? this.fbTex[1][this.freshIndex(1)]
            : srcTex
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, maskTex)
      gl.uniform1i(u.u_maskTex, 1)
      // v0.8.1: homographyFromCorners returns ROW-major (h0..h8 in
      // reading order), but uniformMatrix3fv with transpose=false
      // expects COLUMN-major — WebGL forbids transpose=true. Passing
      // the row-major array straight in uploaded H transposed, so the
      // warp was the transpose of the intended one: for a flat quad
      // H is near-symmetric and nobody noticed, but a dragged
      // trapezoid warped the image somewhere else entirely — the
      // picture's corners never landed on the handles. Transpose here
      // so the shader's H is the intended one and the image pins to
      // the handles.
      const homo = homographyFromCorners(s.corners)
      const homoColMajor = [
        homo[0], homo[3], homo[6],
        homo[1], homo[4], homo[7],
        homo[2], homo[5], homo[8],
      ]
      gl.uniformMatrix3fv(u.u_homo, false, new Float32Array(homoColMajor))
      const maskSourceId =
        s.mask.source === 'shape' ? 0 : s.mask.source === 'luma' ? 1 : 2
      gl.uniform1i(u.u_maskSource, maskSourceId)
      const shapeId =
        s.mask.shape === 'rect' ? 1 : s.mask.shape === 'ellipse' ? 2 : s.mask.shape === 'polygon' ? 3 : 0
      gl.uniform1i(u.u_maskShape, shapeId)
      gl.uniform4f(
        u.u_maskRect,
        s.mask.rect.x, s.mask.rect.y, s.mask.rect.w, s.mask.rect.h,
      )
      gl.uniform4f(
        u.u_maskEllipse,
        s.mask.ellipse.cx, s.mask.ellipse.cy, s.mask.ellipse.rx, s.mask.ellipse.ry,
      )
      const poly = new Float32Array(16)
      s.mask.points.slice(0, 8).forEach((p, i) => {
        poly[i * 2] = p.x
        poly[i * 2 + 1] = p.y
      })
      gl.uniform2fv(u.u_maskPoly, poly)
      gl.uniform1i(u.u_maskPolyCount, Math.min(8, s.mask.points.length))
      gl.uniform1f(u.u_maskFeather, s.mask.feather)
      gl.uniform1f(u.u_maskInvert, s.mask.invert ? 1 : 0)
      gl.uniform1f(u.u_maskThreshold, s.mask.threshold)
      gl.uniform1f(u.u_maskSoft, Math.max(0.001, s.mask.softness))
      gl.uniform1f(u.u_brightness, s.brightness)
      gl.uniform1f(u.u_gamma, s.gamma)
      gl.uniform1f(u.u_curl, s.curl)
      gl.uniform4f(
        u.u_blend,
        s.blend.left, s.blend.right, s.blend.top, s.blend.bottom,
      )
      gl.uniform4f(u.u_inputRect, s.inputRect.x, s.inputRect.y, s.inputRect.w, s.inputRect.h)
      gl.uniform1i(u.u_rotation, s.rotation)
      gl.uniform2f(u.u_canvasRes, this.targetW, this.targetH)
      // v0.6 Phase 2 per-surface fit: quad aspect from the corner
      // bbox in screen pixels; input aspect from the sampled rect
      // in canvas pixels (rotation swaps the input's axes).
      const xs = s.corners.map((c) => c.x)
      const ys = s.corners.map((c) => c.y)
      const quadW = Math.max(0.001, Math.max(...xs) - Math.min(...xs)) * w
      const quadH = Math.max(0.001, Math.max(...ys) - Math.min(...ys)) * h
      const inW = s.rotation === 0 ? s.inputRect.w : s.inputRect.h
      const inH = s.rotation === 0 ? s.inputRect.h : s.inputRect.w
      const inputAspect = Math.max(0.001, (inW * Math.max(1, this.targetW)) / Math.max(1, inH * Math.max(1, this.targetH)))
      gl.uniform1i(u.u_fitMode, s.fit === 'fill' ? 1 : s.fit === 'fit' ? 2 : 0)
      gl.uniform1f(u.u_quadAspect, quadW / quadH)
      gl.uniform1f(u.u_inputAspect, inputAspect)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
  }

  /** Legacy single-deck render (built-in shader) — kept for the deck
   *  thumbnail canvases and v0.2 callers. */
  render(params: Params, audio: AudioLevels, time: number) {
    this.renderDeck(0, {
      kind: 'shader', shaderId: 'builtin', shader: null,
      values: {}, params, audio, time, video: null, pedals: this.pedals,
    })
    this.presentMix(0, 1, 0)
  }

  /** Legacy single-deck ISF render — kept for the deck thumbnails. */
  renderIsf(
    shader: IsfShader,
    values: Record<string, IsfValue>,
    audio: AudioLevels,
    time: number,
  ) {
    this.renderDeck(0, {
      kind: 'shader', shaderId: shader.id, shader,
      values, params: {
        speed: 1, hue: 0.5, scale: 1, brightness: 1, strobe: 0,
      }, audio, time, video: null, pedals: this.pedals,
    })
    this.presentMix(0, 1, 0)
  }
}
