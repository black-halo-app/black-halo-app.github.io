// Post-processing: dual-filter (Kawase) bloom and the final composite.

/** Downsample by 2: center x4 + 4 diagonal neighbours at half-texel offsets. */
export const BLOOM_DOWN_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_srcTexel;   // 1 / source size
uniform vec2 u_dstSize;
out vec4 outColor;

void main() {
  vec2 uv = gl_FragCoord.xy / u_dstSize;
  vec2 o = u_srcTexel;     // the bilinear tap at half-texel already averages 2x2
  vec3 s = texture(u_src, uv).rgb * 4.0;
  s += texture(u_src, uv + vec2(-o.x, -o.y)).rgb;
  s += texture(u_src, uv + vec2( o.x, -o.y)).rgb;
  s += texture(u_src, uv + vec2(-o.x,  o.y)).rgb;
  s += texture(u_src, uv + vec2( o.x,  o.y)).rgb;
  outColor = vec4(s / 8.0, 1.0);
}`;

/** Upsample by 2 with an 8-tap tent filter, then add this level's own downsample. */
export const BLOOM_UP_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_src;   // smaller (blurrier) level
uniform sampler2D u_base;  // this level's downsample
uniform vec2 u_srcTexel;
uniform vec2 u_dstSize;
out vec4 outColor;

void main() {
  vec2 uv = gl_FragCoord.xy / u_dstSize;
  vec2 o = u_srcTexel;
  vec3 s = texture(u_src, uv + vec2(-2.0 * o.x, 0.0)).rgb
         + texture(u_src, uv + vec2( 2.0 * o.x, 0.0)).rgb
         + texture(u_src, uv + vec2(0.0, -2.0 * o.y)).rgb
         + texture(u_src, uv + vec2(0.0,  2.0 * o.y)).rgb
         + 2.0 * texture(u_src, uv + vec2(-o.x, -o.y)).rgb
         + 2.0 * texture(u_src, uv + vec2( o.x, -o.y)).rgb
         + 2.0 * texture(u_src, uv + vec2(-o.x,  o.y)).rgb
         + 2.0 * texture(u_src, uv + vec2( o.x,  o.y)).rgb;
  outColor = vec4(s / 12.0 + texture(u_base, uv).rgb, 1.0);
}`;

/**
 * Final picture: scene + bloom, with a soft shoulder above white so glow blooms
 * out instead of clipping. Works for the whole frame or one export tile.
 */
export const FINAL_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_scene;      // sRGB scene (whole frame or one tile)
uniform sampler2D u_bloom;      // linear bloom for the whole frame
uniform vec2 u_sceneTexSize;    // size of the u_scene texture
uniform vec2 u_offset;          // tile origin in full-image px
uniform vec2 u_fullSize;        // full image size in px
uniform float u_glow;           // bloom strength
out vec4 outColor;

float softClip(float x) {
  const float t = 0.8;          // linear below t, smooth roll-off toward 1 above
  return x < t ? x : t + (1.0 - t) * (1.0 - exp(-(x - t) / (1.0 - t)));
}

void main() {
  vec3 scene = texture(u_scene, gl_FragCoord.xy / u_sceneTexSize).rgb;
  vec3 bloom = texture(u_bloom, (gl_FragCoord.xy + u_offset) / u_fullSize).rgb;
  vec3 lin = pow(scene, vec3(2.2)) + bloom * u_glow;
  lin = vec3(softClip(lin.r), softClip(lin.g), softClip(lin.b));
  outColor = vec4(pow(lin, vec3(1.0 / 2.2)), 1.0);
}`;
