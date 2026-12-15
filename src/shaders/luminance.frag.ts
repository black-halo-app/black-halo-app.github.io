// Downsamples the source image to a small "luminance grid" using max-pooling.
// Output per cell: rgb = color of the brightest sample, a = its luma (Rec.709).
// Coordinates are y-up (GL convention) everywhere; the source texture is stored
// top-down, so we flip v when sampling.
export const LUMINANCE_FS = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_image;
uniform vec2 u_srcSize;   // source image size in px
uniform vec2 u_dstSize;   // grid size in cells

out vec4 outColor;

const int TAPS = 4;       // TAPS x TAPS samples per cell

void main() {
  vec2 cell = floor(gl_FragCoord.xy);
  vec2 footprint = u_srcSize / u_dstSize;   // source px covered by one cell

  float best = -1.0;
  vec3 bestColor = vec3(0.0);
  for (int j = 0; j < TAPS; j++) {
    for (int i = 0; i < TAPS; i++) {
      vec2 p = (cell + (vec2(i, j) + 0.5) / float(TAPS)) * footprint;
      vec2 uv = p / u_srcSize;
      uv.y = 1.0 - uv.y;
      vec3 c = texture(u_image, uv).rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      if (l > best) { best = l; bestColor = c; }
    }
  }
  outColor = vec4(bestColor, best);
}`;
