// Draws the app icon as a vector SVG: assets/icon.svg.
//
// The PNG icons are ray traced by the app itself (scripts/brand.mjs); this is a
// hand-built vector take on the same picture, for places that want a scalable
// logo. Back to front:
//   space (gradient, haze, stars) → glow → the disk's far side, bent up over
//   the shadow → the shadow and its photon ring → the disk's near side crossing
//   in front → the disk's second image curling under the shadow.
//
// The disk is drawn as rings of hot gas, each ring a thin stroked curve. A ring
// of radius r is seen nearly edge-on; gravity lifts its far half up over the
// shadow, most at the top and not at all at the sides:
//   x = cx + r·cos φ,   y = cy − lift(r)·sin(φ)^p
// p > 1 flattens the sides into the wide wings of the ray-traced icon.
//
// Run: node scripts/icon-svg.mjs
import { writeFileSync } from 'node:fs';

const S = 1024;
const CX = 512;
const CY = 530; // the disk's center line
const R = 156; // shadow radius

// Repeatable "random" numbers, so the file only changes when the code does.
let seed = 11;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const f = (n) => +n.toFixed(1);

/** A ring's curve: x = cx + rx·cos φ, y = cy + dir·h·|sin φ|^p, over φ in [0, π]. */
function ring({ rx, h, p, dir, cy = CY, over = 0 }) {
  const pts = [];
  const steps = 72;
  for (let i = 0; i <= steps; i++) {
    const phi = -over + ((Math.PI + 2 * over) * i) / steps;
    const s = Math.sin(phi);
    pts.push(`${f(CX + rx * Math.cos(phi))} ${f(cy + dir * h * Math.sign(s) * Math.abs(s) ** p)}`);
  }
  return `M${pts.join('L')}`;
}

/**
 * n rings from t = 0 (inner) to 1 (outer). shape(t) gives the ring; brightness
 * peaks near the inner edge and fades outward, with random flicker per ring.
 */
function band(n, shape, { width, opacity, peak = 0.25 }) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const t = Math.min(1, (i + rand()) / n);
    const fall = t < peak ? 0.2 + 0.8 * (t / peak) : 1 - 0.85 * ((t - peak) / (1 - peak)) ** 1.3;
    const o = opacity * fall * (0.35 + 0.65 * rand());
    const w = width * (0.45 + 1.3 * rand() * rand());
    out += `<path d="${shape(t)}" stroke-width="${f(w)}" opacity="${o.toFixed(2)}"/>`;
  }
  return out;
}

function stars(n) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const r = 0.8 + rand() * rand() * 2.6;
    out += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" opacity="${(0.25 + rand() * 0.7).toFixed(2)}"/>`;
  }
  return out;
}

const lerp = (a, b, t) => a + (b - a) * t;

// Far side, lifted into the arch: inner rings hug the shadow, outer ones spread wide.
const farSide = (t) =>
  ring({ rx: lerp(190, 470, t), h: lerp(182, 286, t), p: lerp(1.1, 2.5, t ** 1.4), dir: -1, over: 0.03 });
// Near side: barely tilted, a bright ribbon across the shadow.
const nearSide = (t) => ring({ rx: lerp(190, 470, t), h: lerp(8, 34, t), p: 1, dir: 1, over: 0.03 });
// Second image: the underside of the inner disk, bent around under the shadow.
const underSide = (t) => ring({ rx: lerp(140, 186, t), h: lerp(152, 200, t), p: 1, dir: 1, cy: CY + 4, over: 0 });

const arch = band(52, farSide, { width: 5, opacity: 1, peak: 0.2 });
const front = band(34, nearSide, { width: 4.4, opacity: 1, peak: 0.35 });
const under = band(24, underSide, { width: 5, opacity: 1, peak: 0.45 });

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">
  <title>Black Halo</title>
  <defs>
    <radialGradient id="space" cx="50%" cy="48%" r="75%">
      <stop offset="0" stop-color="#15172e"/>
      <stop offset="0.6" stop-color="#0a0b17"/>
      <stop offset="1" stop-color="#05060a"/>
    </radialGradient>
    <!-- Hot gas: deeper orange on the left, white-hot on the right where it moves toward us. -->
    <linearGradient id="gas" gradientUnits="userSpaceOnUse" x1="${CX - 470}" y1="0" x2="${CX + 470}" y2="0">
      <stop offset="0" stop-color="#ff8a35"/>
      <stop offset="0.25" stop-color="#ffb661"/>
      <stop offset="0.5" stop-color="#ffd08c"/>
      <stop offset="0.74" stop-color="#ffeccb"/>
      <stop offset="1" stop-color="#ffc277"/>
    </linearGradient>
    <radialGradient id="halo" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#ffb46a" stop-opacity="0.3"/>
      <stop offset="0.5" stop-color="#ff8a3a" stop-opacity="0.1"/>
      <stop offset="1" stop-color="#ff8a3a" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="hole" cx="50%" cy="50%" r="50%">
      <stop offset="0.9" stop-color="#000"/>
      <stop offset="1" stop-color="#000" stop-opacity="0"/>
    </radialGradient>
    <filter id="wide" x="-40%" y="-80%" width="180%" height="260%"><feGaussianBlur stdDeviation="46"/></filter>
    <filter id="glow" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="16"/></filter>
    <filter id="haze" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="70"/></filter>
    <filter id="soft" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="1.1"/></filter>
  </defs>

  <!-- Space -->
  <rect width="${S}" height="${S}" fill="url(#space)"/>
  <g filter="url(#haze)" opacity="0.55">
    <ellipse cx="250" cy="770" rx="340" ry="150" fill="#3b2c5e" transform="rotate(-24 250 770)"/>
    <ellipse cx="860" cy="330" rx="240" ry="120" fill="#2a2850" transform="rotate(-24 860 330)"/>
  </g>
  <g fill="#e9ecff">${stars(150)}</g>

  <!-- Glow: a soft wide halo, plus blurred copies of the brightest gas -->
  <ellipse cx="${CX}" cy="${CY - 30}" rx="540" ry="400" fill="url(#halo)"/>
  <g fill="none" stroke="url(#gas)" stroke-linejoin="round" filter="url(#wide)" opacity="0.5">
    <path d="${farSide(0.3)}" stroke-width="150"/>
    <path d="${underSide(0.5)}" stroke-width="60"/>
  </g>
  <g fill="none" stroke="url(#gas)" stroke-linejoin="round" filter="url(#glow)" opacity="0.85">
    <path d="${farSide(0.22)}" stroke-width="70"/>
    <path d="${nearSide(0.3)}" stroke-width="26"/>
    <path d="${underSide(0.5)}" stroke-width="30"/>
  </g>

  <!-- The disk's far side, bent up over the shadow -->
  <g fill="none" stroke="url(#gas)" stroke-linecap="round" stroke-linejoin="round" filter="url(#soft)">${arch}</g>

  <!-- The shadow, with a dark rim fading into the gas, and its thin photon ring -->
  <circle cx="${CX}" cy="${CY}" r="${R + 12}" fill="url(#hole)"/>
  <circle cx="${CX}" cy="${CY}" r="${R + 2}" fill="none" stroke="#ffe6c4" stroke-width="2" opacity="0.75"/>

  <!-- The second image under the shadow, then the disk's near side in front of everything -->
  <g fill="none" stroke="url(#gas)" stroke-linecap="round" stroke-linejoin="round" filter="url(#soft)">${under}${front}</g>
</svg>
`;

writeFileSync(new URL('../assets/icon.svg', import.meta.url), svg);
console.log(`assets/icon.svg: ${(svg.length / 1024).toFixed(0)} KB`);
