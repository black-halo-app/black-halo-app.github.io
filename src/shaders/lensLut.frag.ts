import { GLSL_CONSTANTS, GLSL_SAMPLE, GLSL_TRACE } from './chunks';

// Traces one ray per texel over q in [-R_MAX, R_MAX]^2 and stores the raw
// geometry in 4 render targets. Re-run only when the disk tilt changes.
export const LENS_LUT_FS = /* glsl */ `#version 300 es
precision highp float;

#define STEPS 400

uniform float u_lutSize;

layout(location = 0) out vec4 outLens;   // offset.xy, captured
layout(location = 1) out vec4 outHit1;
layout(location = 2) out vec4 outHit2;
layout(location = 3) out vec4 outHit3;
${GLSL_CONSTANTS}
${GLSL_SAMPLE}
${GLSL_TRACE}

void main() {
  vec2 q = (gl_FragCoord.xy / u_lutSize * 2.0 - 1.0) * R_MAX;
  HoleSample s = traceHole(q);
  outLens = vec4(s.offset, s.captured, 1.0);
  outHit1 = s.hit[0];
  outHit2 = s.hit[1];
  outHit3 = s.hit[2];
}`;
