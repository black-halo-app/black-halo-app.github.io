import {
  GLSL_COLOR, GLSL_CONSTANTS, GLSL_DISK, GLSL_NOISE, GLSL_SAMPLE, GLSL_TRACE, MAX_HOLES,
} from './chunks';

/** Camera-mode sampling: read precomputed geometry from the lensing lookup table. */
const GLSL_LUT_SAMPLE = /* glsl */ `
uniform sampler2D u_lut0;  // offset.xy, captured
uniform sampler2D u_lut1;  // disk hit 1
uniform sampler2D u_lut2;  // disk hit 2
uniform sampler2D u_lut3;  // disk hit 3

// Filtering blends hit texels with no-hit texels (all zeros). Like premultiplied
// alpha: (cos, sin) has length 1 on a hit, so its filtered length is the hit
// coverage w. Dividing r and g by w recovers their true values; shadeDisk then
// uses w (the length of hit.yz) as a soft, antialiased edge.
vec4 decodeHit(vec4 h) {
  float w = length(h.yz);
  if (w < 1e-3) return vec4(0.0);
  return vec4(h.x / w, h.yz, h.w / w);
}

HoleSample sampleHole(vec2 q) {
  HoleSample s = emptySample(q);
  if (max(abs(q.x), abs(q.y)) >= R_MAX) return s;
  vec2 uv = q / (2.0 * R_MAX) + 0.5;
  vec4 a = texture(u_lut0, uv);
  s.offset = a.xy;
  s.captured = a.z;
  s.hit[0] = decodeHit(texture(u_lut1, uv));
  s.hit[1] = decodeHit(texture(u_lut2, uv));
  s.hit[2] = decodeHit(texture(u_lut3, uv));
  return s;
}
`;

const GLSL_TRACE_SAMPLE = /* glsl */ `
${GLSL_TRACE}
HoleSample sampleHole(vec2 q) { return traceHole(q); }
`;

const GLSL_MAIN = /* glsl */ `
void main() {
  vec2 px = gl_FragCoord.xy + u_offset;   // full-image pixel (tiles add their origin)
  vec2 totalOffset = vec2(0.0);
  float visible = 1.0;   // 0 inside any shadow
  float transmit = 1.0;  // light passing through all disks in front
  vec3 disk = vec3(0.0);

  for (int i = 0; i < MAX_HOLES; i++) {
    if (i >= u_count) break;
    vec3 hole = u_holes[i];
    HoleSample s = sampleHole((px - hole.xy) / hole.z);
    totalOffset += s.offset * hole.z;
    visible *= 1.0 - s.captured;
    for (int k = 0; k < 3; k++) {
      vec4 d = shadeDisk(s.hit[k], u_tints[i]);
      disk += transmit * d.rgb * d.a;
      transmit *= 1.0 - d.a;
    }
  }

  vec2 samplePx = px + totalOffset;
  vec2 uv = samplePx / u_size;
  uv.y = 1.0 - uv.y;
  vec3 bg = toLinear(texture(u_image, uv).rgb);

  // The light source now sits "behind" the hole: dim samples that land on it,
  // so the lens doesn't smear the lamp into a bright ring.
  for (int i = 0; i < MAX_HOLES; i++) {
    if (i >= u_count) break;
    vec3 hole = u_holes[i];
    float d = length(samplePx - hole.xy) / hole.z;
    bg *= mix(0.08, 1.0, smoothstep(SHADOW * 0.55, SHADOW * 1.15, d));
  }

  vec3 color = bg * visible * transmit + toneMapDisk(disk);
  outColor = vec4(toSRGB(color), 1.0);
  // Raw HDR disk light for bloom (ignored when rendering straight to the canvas).
  outGlow = vec4(min(disk, vec3(32.0)), 1.0);
}
`;

/**
 * Builds the compositing shader.
 * - 'trace': exact per-pixel ray tracing (photo mode, or live fallback with fewer steps)
 * - 'lut':   reads the precomputed lensing lookup table (camera mode)
 */
export function compositeShader(kind: 'trace' | 'lut', steps = 320): string {
  return /* glsl */ `#version 300 es
precision highp float;

#define MAX_HOLES ${MAX_HOLES}
#define STEPS ${steps}

uniform sampler2D u_image;
uniform vec2 u_size;               // full image size in px
uniform vec2 u_offset;             // tile origin in px (0 unless exporting in tiles)
uniform int u_count;               // number of active holes
uniform vec3 u_holes[MAX_HOLES];   // xy = center px (y-up), z = Rs in px
uniform vec3 u_tints[MAX_HOLES];   // light-source color, 0..1
uniform float u_doppler;           // 0 = symmetric, 1 = physical beaming
uniform float u_tintAmount;
uniform float u_diskBrightness;
uniform float u_time;              // disk rotation phase

layout(location = 0) out vec4 outColor;  // final picture (sRGB)
layout(location = 1) out vec4 outGlow;   // linear HDR disk light, feeds bloom
${GLSL_CONSTANTS}
${GLSL_NOISE}
${GLSL_COLOR}
${GLSL_SAMPLE}
${GLSL_DISK}
${kind === 'trace' ? GLSL_TRACE_SAMPLE : GLSL_LUT_SAMPLE}
${GLSL_MAIN}`;
}
