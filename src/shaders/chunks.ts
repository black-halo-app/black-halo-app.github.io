// Reusable GLSL pieces shared by the photo shader, the live (camera) shader and
// the lensing lookup-table generator. Units: Schwarzschild radius Rs = 1.

export const MAX_HOLES = 8;
/** Half-width of the region (in Rs) where lensing is computed exactly. */
export const R_MAX = 14;

export const GLSL_CONSTANTS = /* glsl */ `
const float R_IN   = 3.0;   // innermost stable circular orbit
const float R_OUT  = 9.0;   // outer disk edge
const float R_MAX  = ${R_MAX.toFixed(1)};  // beyond this, weak-field lensing
const float Z_BG   = 5.0;   // distance of the background plane behind the hole
const float SHADOW = 2.598; // shadow radius, 3*sqrt(3)/2
`;

export const GLSL_NOISE = /* glsl */ `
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
`;

export const GLSL_COLOR = /* glsl */ `
// Blackbody color (Tanner Helland's fit), sRGB-ish 0..1.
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
`;

/**
 * What one hole does to one pixel: where the background is seen (offset),
 * whether the ray fell in, and up to 3 disk crossings in front-to-back order.
 * hit = (radius, cos(phi), sin(phi), full Doppler*gravity factor); radius 0 = no hit.
 */
export const GLSL_SAMPLE = /* glsl */ `
struct HoleSample {
  vec2 offset;
  float captured;
  vec4 hit[3];
};

// Weak-field lensing: deflection 2/b toward the center, projected onto the background plane.
vec2 weakOffset(vec2 q) {
  float b = max(length(q), 1e-4);
  return -q / b * (2.0 / b) * Z_BG;
}

HoleSample emptySample(vec2 q) {
  HoleSample s;
  s.offset = weakOffset(q);
  s.captured = 0.0;
  s.hit[0] = vec4(0.0);
  s.hit[1] = vec4(0.0);
  s.hit[2] = vec4(0.0);
  return s;
}
`;

/**
 * Exact ray tracing. The photon path obeys x'' = -1.5 h^2 x / |x|^5 with
 * h = |x × x'| conserved, which reproduces Schwarzschild null geodesics.
 * Needs: uniform u_tilt and #define STEPS.
 */
export const GLSL_TRACE = /* glsl */ `
uniform float u_tilt;   // disk tilt toward the camera, radians

HoleSample traceHole(vec2 q) {
  HoleSample s = emptySample(q);
  float b = length(q);
  if (b > R_MAX) return s;
  vec2 weak = s.offset;
  s.offset = vec2(0.0);

  vec3 n  = normalize(vec3(0.0, cos(u_tilt), -sin(u_tilt)));   // disk normal
  vec3 e1 = normalize(cross(n, vec3(0.0, 0.0, 1.0)));           // disk-plane basis
  vec3 e2 = cross(n, e1);

  vec3 pos = vec3(q, -R_MAX * 1.5);
  vec3 vel = vec3(0.0, 0.0, 1.0);
  float h2 = b * b;
  float side = dot(pos, n);
  int nHits = 0;

  for (int i = 0; i < STEPS; i++) {
    float r = length(pos);
    if (r < 1.0) { s.captured = 1.0; break; }
    if (r > R_MAX * 1.6 && dot(pos, vel) > 0.0) break;

    // Smaller steps near the hole, extra-fine around the photon sphere (r = 1.5).
    float ds = clamp(0.07 * r, 0.02, 1.0) * mix(0.35, 1.0, smoothstep(0.4, 1.6, abs(r - 1.5)));
    float dt = ds / length(vel);
    vec3 prev = pos;
    vel += -1.5 * h2 * pos / pow(r, 5.0) * dt;
    pos += vel * dt;

    float newSide = dot(pos, n);
    if (newSide * side < 0.0 && nHits < 3) {
      vec3 p = mix(prev, pos, side / (side - newSide));
      float rr = length(p);
      if (rr > R_IN && rr < R_OUT) {
        // Keplerian orbit speed and relativistic Doppler factor toward the camera.
        float v = min(sqrt(0.5 / max(rr - 1.0, 0.5)), 0.7);
        float gamma = 1.0 / sqrt(1.0 - v * v);
        vec3 vdir = normalize(cross(n, p));
        float doppler = 1.0 / (gamma * (1.0 - v * dot(vdir, -normalize(vel))));
        float g = doppler * sqrt(1.0 - 1.0 / rr);   // times gravitational redshift
        s.hit[nHits] = vec4(rr, normalize(vec2(dot(p, e1), dot(p, e2))), g);
        nHits++;
      }
    }
    side = newSide;
  }

  if (s.captured < 0.5) {
    // Intersect the outgoing ray with the background plane z = Z_BG.
    vec3 dir = normalize(vel);
    float t = (Z_BG - pos.z) / max(dir.z, 0.15);
    vec2 strong = pos.xy + dir.xy * t - q;
    float len = length(strong);
    if (len > R_MAX * 3.0) strong *= R_MAX * 3.0 / len;
    s.offset = mix(strong, weak, smoothstep(R_MAX * 0.7, R_MAX, b));
  }
  return s;
}
`;

/**
 * Turns one disk hit into color + opacity. Runs every frame (cheap), so the
 * disk can rotate and react to sliders without re-tracing.
 * Needs uniforms: u_doppler, u_tintAmount, u_diskBrightness, u_time.
 */
export const GLSL_DISK = /* glsl */ `
vec4 shadeDisk(vec4 hit, vec3 tint) {
  float r = hit.x;
  if (r <= R_IN) return vec4(0.0);
  float phi = atan(hit.z, hit.y);
  float g = mix(1.0, hit.w, u_doppler);

  // Thin-disk temperature profile, normalized to ~1 at its peak.
  float tProfile = pow(r / R_IN, -0.75) * pow(max(1.0 - sqrt(R_IN / r), 0.0), 0.25) / 0.488;

  // Swirling streaks: noise stretched along the orbit and sheared into a spiral;
  // inner parts rotate faster (Kepler: angular speed ~ r^-1.5).
  float a = phi + 1.6 * log(r) - u_time / pow(r, 1.5);
  float density = smoothstep(0.15, 0.85, fbm(vec3(cos(a) * 2.2, sin(a) * 2.2, r * 5.0)));

  vec3 color = toLinear(blackbody(4300.0 * tProfile * g));
  color /= max(color.r, max(color.g, color.b));
  vec3 tintLin = toLinear(tint) / max(max(tint.r, max(tint.g, tint.b)), 1e-3);
  color *= mix(vec3(1.0), tintLin, u_tintAmount);

  float intensity = pow(g, 4.0) * tProfile * tProfile * (0.35 + 1.4 * density) * u_diskBrightness;
  float edge = smoothstep(R_IN, R_IN + 0.35, r) * (1.0 - smoothstep(R_OUT - 3.5, R_OUT, r));
  // Hit coverage: 1 for traced hits; fractional at LUT-filtered disk edges.
  float cover = min(length(hit.yz), 1.0);
  float opacity = clamp(edge * cover * (0.55 + 0.45 * density), 0.0, 1.0);
  return vec4(color * intensity * edge, opacity);
}

// HDR disk -> display: compress luminance so hues survive; overflow blooms to white.
vec3 toneMapDisk(vec3 disk) {
  float L = dot(disk, vec3(0.2126, 0.7152, 0.0722));
  vec3 c = disk * ((1.0 - exp(-L)) / max(L, 1e-5));
  float peak = max(c.r, max(c.g, c.b));
  if (peak > 1.0) c = mix(c / peak, vec3(1.0), clamp((peak - 1.0) * 0.6, 0.0, 1.0));
  return c;
}
`;
