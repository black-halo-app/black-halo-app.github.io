// Composites up to MAX_HOLES Schwarzschild black holes over a photo.
//
// Per hole, per pixel, we trace a light ray backwards from the camera through
// curved spacetime. Units: Schwarzschild radius Rs = 1. The camera looks along +z.
// The photon path obeys  x'' = -1.5 * h^2 * x / |x|^5  (h = |x × x'| is conserved),
// which reproduces null geodesics of the Schwarzschild metric exactly.
//
// Outcomes:   r < 1            -> captured (shadow)
//             crosses disk     -> accumulate emission (thin accretion disk)
//             escapes          -> sample the photo where the bent ray hits a
//                                 background plane behind the hole (lensing)
export const MAX_HOLES = 8;

export const BLACKHOLE_FS = /* glsl */ `#version 300 es
precision highp float;

#define MAX_HOLES ${MAX_HOLES}
#define STEPS 320

uniform sampler2D u_image;
uniform vec2 u_size;                 // canvas/image size in px
uniform int u_count;                 // number of active holes
uniform vec3 u_holes[MAX_HOLES];     // xy = center px (y-up), z = Rs in px
uniform vec3 u_tints[MAX_HOLES];     // light-source color, 0..1
uniform float u_tilt;                // disk tilt toward camera, radians
uniform float u_doppler;             // 0 = symmetric "Interstellar" disk, 1 = physical beaming
uniform float u_tintAmount;          // how much the light source color tints the disk
uniform float u_diskBrightness;
uniform float u_time;                // disk rotation phase

out vec4 outColor;

const float R_IN  = 3.0;   // innermost stable circular orbit
const float R_OUT = 9.0;   // outer disk edge
const float R_MAX = 14.0;  // beyond this, use the weak-field approximation
const float Z_BG  = 5.0;   // distance of the background plane behind the hole
const float SHADOW = 2.598;

// ---------------------------------------------------------------- noise ----
float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float vnoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
                 mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
                 mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return v;
}

// ------------------------------------------------------------ color -------
// Blackbody color (Tanner Helland's fit), returns sRGB-ish 0..1.
vec3 blackbody(float kelvin) {
  float t = clamp(kelvin, 1000.0, 40000.0) / 100.0;
  float r = t <= 66.0 ? 1.0 : 1.292936 * pow(t - 60.0, -0.1332047);
  float g = t <= 66.0 ? 0.3900816 * log(t) - 0.6318414
                      : 1.1298909 * pow(t - 60.0, -0.0755148);
  float b = t >= 66.0 ? 1.0 : (t <= 19.0 ? 0.0 : 0.5432068 * log(t - 10.0) - 1.1962541);
  return clamp(vec3(r, g, b), 0.0, 1.0);
}
vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
vec3 toSRGB(vec3 c)   { return pow(c, vec3(1.0 / 2.2)); }

// ---------------------------------------------------------- tracing -------
struct Hit {
  vec2 offset;    // where the background is sampled, relative to q (Rs units)
  float captured; // 1 if the ray fell into the hole
  vec3 disk;      // accumulated disk emission (linear, premultiplied)
  float alpha;    // accumulated disk opacity
};

// Shades one crossing of the disk plane at point p (|p| = r).
vec3 diskEmission(vec3 p, float r, vec3 n, vec3 rayDir, vec3 tint, out float opacity) {
  // Disk-plane basis to get an azimuth.
  vec3 e1 = normalize(cross(n, vec3(0.0, 0.0, 1.0)));
  vec3 e2 = cross(n, e1);
  float phi = atan(dot(p, e2), dot(p, e1));

  // Keplerian orbital speed (c = 1, M = 0.5), relativistic Doppler factor.
  float v = min(sqrt(0.5 / max(r - 1.0, 0.5)), 0.7);
  float gamma = 1.0 / sqrt(1.0 - v * v);
  vec3 vdir = normalize(cross(n, p));
  vec3 photonDir = -rayDir;                      // photon travels toward the camera
  float doppler = 1.0 / (gamma * (1.0 - v * dot(vdir, photonDir)));
  float gravity = sqrt(1.0 - 1.0 / r);           // gravitational redshift
  float g = mix(1.0, doppler * gravity, u_doppler);

  // Thin-disk temperature profile, normalized to ~1 at its peak.
  float tProfile = pow(r / R_IN, -0.75) * pow(max(1.0 - sqrt(R_IN / r), 0.0), 0.25) / 0.488;

  // Swirling streaks: noise stretched along the orbit, sheared into a spiral.
  float a = phi + 1.6 * log(r) - u_time / pow(r, 1.5);
  float streaks = fbm(vec3(cos(a) * 2.2, sin(a) * 2.2, r * 5.0));
  float density = smoothstep(0.15, 0.85, streaks);

  float kelvin = 4300.0 * tProfile * g;
  vec3 color = toLinear(blackbody(kelvin));
  color /= max(color.r, max(color.g, color.b));   // hue only; brightness comes from intensity
  vec3 tintLin = toLinear(tint) / max(max(tint.r, max(tint.g, tint.b)), 1e-3);
  color *= mix(vec3(1.0), tintLin, u_tintAmount);

  float intensity = pow(g, 4.0) * tProfile * tProfile * (0.35 + 1.4 * density) * u_diskBrightness;

  float edge = smoothstep(R_IN, R_IN + 0.35, r) * (1.0 - smoothstep(R_OUT - 3.5, R_OUT, r));
  opacity = clamp(edge * (0.55 + 0.45 * density), 0.0, 1.0);
  return color * intensity * edge;
}

Hit traceHole(vec2 q, vec3 tint) {
  Hit hit;
  hit.offset = vec2(0.0);
  hit.captured = 0.0;
  hit.disk = vec3(0.0);
  hit.alpha = 0.0;

  float b = length(q);
  // Weak-field lensing: deflection 2/b toward the center, projected onto the background plane.
  vec2 weak = -q / max(b, 1e-4) * (2.0 / max(b, 1e-4)) * Z_BG;
  if (b > R_MAX) { hit.offset = weak; return hit; }

  vec3 n = normalize(vec3(0.0, cos(u_tilt), -sin(u_tilt)));  // disk normal
  vec3 pos = vec3(q, -R_MAX * 1.5);
  vec3 vel = vec3(0.0, 0.0, 1.0);
  float h2 = b * b;                       // |pos x vel|^2, conserved
  float side = dot(pos, n);
  int crossings = 0;

  for (int i = 0; i < STEPS; i++) {
    float r = length(pos);
    if (r < 1.0) { hit.captured = 1.0; break; }
    if (r > R_MAX * 1.6 && dot(pos, vel) > 0.0) break;

    // Step length shrinks near the hole for accuracy.
    // Extra-fine steps around the photon sphere (r = 1.5) keep the photon ring smooth.
    float ds = clamp(0.07 * r, 0.02, 1.0) * mix(0.35, 1.0, smoothstep(0.4, 1.6, abs(r - 1.5)));
    float dt = ds / length(vel);
    vec3 prev = pos;
    vec3 acc = -1.5 * h2 * pos / pow(r, 5.0);
    vel += acc * dt;
    pos += vel * dt;

    float newSide = dot(pos, n);
    if (newSide * side < 0.0 && crossings < 4) {
      vec3 p = mix(prev, pos, side / (side - newSide));
      float rr = length(p);
      if (rr > R_IN && rr < R_OUT) {
        float op;
        vec3 em = diskEmission(p, rr, n, normalize(vel), tint, op);
        hit.disk += (1.0 - hit.alpha) * em * op;
        hit.alpha += (1.0 - hit.alpha) * op;
        crossings++;
        if (hit.alpha > 0.995) break;
      }
    }
    side = newSide;
  }

  if (hit.captured < 0.5) {
    // Intersect the outgoing ray (as a line) with the background plane z = Z_BG.
    // Rays that wrapped around and head sideways/back get a clamped, mirrored hit.
    vec3 dir = normalize(vel);
    float s = (Z_BG - pos.z) / max(dir.z, 0.15);
    vec2 strong = pos.xy + dir.xy * s - q;
    float len = length(strong);
    if (len > R_MAX * 3.0) strong *= R_MAX * 3.0 / len;
    // Blend into the analytic far field so there is no seam at R_MAX.
    hit.offset = mix(strong, weak, smoothstep(R_MAX * 0.7, R_MAX, b));
  }
  return hit;
}

void main() {
  vec2 px = gl_FragCoord.xy;
  vec2 totalOffset = vec2(0.0);
  float visible = 1.0;      // 0 inside any shadow
  float transmit = 1.0;     // light passing through all disks
  vec3 disk = vec3(0.0);

  for (int i = 0; i < MAX_HOLES; i++) {
    if (i >= u_count) break;
    vec3 hole = u_holes[i];
    Hit h = traceHole((px - hole.xy) / hole.z, u_tints[i]);
    totalOffset += h.offset * hole.z;
    visible *= 1.0 - h.captured;
    disk += transmit * h.disk;
    transmit *= 1.0 - h.alpha;
  }

  vec2 samplePx = px + totalOffset;
  vec2 uv = samplePx / u_size;
  uv.y = 1.0 - uv.y;
  vec3 bg = toLinear(texture(u_image, uv).rgb);

  // The light source itself now sits "behind" the hole: dim background samples
  // that land on it, so the lens doesn't smear the lamp into a bright ring.
  for (int i = 0; i < MAX_HOLES; i++) {
    if (i >= u_count) break;
    vec3 hole = u_holes[i];
    float d = length(samplePx - hole.xy) / hole.z;
    bg *= mix(0.08, 1.0, smoothstep(SHADOW * 0.55, SHADOW * 1.15, d));
  }

  // Disk is HDR: tone-map it on its own so the photo keeps its original look.
  // Map luminance (not each channel) so bright parts keep their hue instead of
  // washing out to white; only the very hottest spots roll off toward white.
  float L = dot(disk, vec3(0.2126, 0.7152, 0.0722));
  vec3 diskMapped = disk * ((1.0 - exp(-L)) / max(L, 1e-5));
  float peak = max(diskMapped.r, max(diskMapped.g, diskMapped.b));
  if (peak > 1.0) diskMapped = mix(diskMapped / peak, vec3(1.0), clamp((peak - 1.0) * 0.6, 0.0, 1.0));
  vec3 color = bg * visible * transmit + diskMapped;
  outColor = vec4(toSRGB(color), 1.0);
}`;
